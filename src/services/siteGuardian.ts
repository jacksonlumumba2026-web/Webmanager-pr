import crypto from 'node:crypto';
import vm from 'node:vm';
import { and, desc, eq, ne } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  deployments,
  websiteBackups,
  websiteFiles,
  websiteSecurityScans,
  websites,
} from '../db/schema.ts';
import { logActivity } from './audit.ts';
import { isDataUrlPayload, isKnownBinaryExtension, normalizeWebsitePath } from './fileValidation.ts';
import { createNotification } from './notifications.ts';
import { isSensitiveSecretFilePath, scanTextForSecrets } from './secretProtection.ts';
import { isDangerousExecutableFilename, recordSecurityEvent } from './security.ts';
import { syncWebsiteChangesToSource } from './sourceSync.ts';
import { checkWebsiteHealth, normalizeMonitorTarget } from './uptimeMonitor.ts';
import { assertPublicFetchUrl } from './urlImporter.ts';

export interface VerifiedSnapshotFile {
  path: string;
  name: string;
  mimeType: string;
  content: string;
  sizeBytes: number;
}

export type GuardianCategory =
  | 'malware'
  | 'breakage'
  | 'secret'
  | 'headers'
  | 'ssl'
  | 'exposure'
  | 'defacement';

export type GuardianSeverity = 'critical' | 'high' | 'medium' | 'low';

export interface GuardianFinding {
  id: string;
  category: GuardianCategory;
  severity: GuardianSeverity;
  filePath: string | null;
  title: string;
  description: string;
  blocked: boolean;
}

export interface GuardianScanResult {
  scanId: string | null;
  allowed: boolean;
  status: 'passed' | 'warning' | 'blocked' | 'rolled_back' | 'restored' | 'quarantined';
  score: number;
  malwareCount: number;
  breakageCount: number;
  headerScore: number;
  autoRolledBack: boolean;
  autoRestored?: boolean;
  summary: string;
  findings: GuardianFinding[];
}

interface ScannableFile {
  id?: string;
  path: string;
  name: string;
  content: string;
  isDirectory?: boolean;
}

let guardianCycleRunning = false;
const liveHealCooldowns = new Map<string, number>();

const MAX_SCAN_FILE_CHARS = 300_000;

const OBFUSCATED_EXEC_RULES: Array<{
  id: string;
  regex: RegExp;
  severity: GuardianSeverity;
  title: string;
  description: string;
}> = [
  {
    id: 'eval_encoded',
    regex: /\b(?:eval|Function)\s*\(\s*(?:atob|unescape|decodeURIComponent)\s*\(/i,
    severity: 'critical',
    title: 'Obfuscated dynamic code execution detected',
    description:
      'Found eval/Function executing decoded Base64 or escaped script payload, a common indicator of injected malware.',
  },
  {
    id: 'js_packer',
    regex: /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[dr]\s*\)/i,
    severity: 'critical',
    title: 'Packed/obfuscated JavaScript dropper detected',
    description: 'Detected packed self-extracting JavaScript payload commonly used to conceal malicious scripts.',
  },
  {
    id: 'hex_escape_blob',
    regex: /(?:\\x[0-9a-f]{2}){12,}|(?:\\u00[0-9a-f]{2}){12,}/i,
    severity: 'high',
    title: 'Heavy hex-encoded string obfuscation detected',
    description: 'Detected long consecutive hex escape sequences typically used to hide malicious payloads.',
  },
  {
    id: 'crypto_miner',
    regex: /\b(?:CoinHive\.Anonymous|coinhive\.min\.js|cryptonight\.wasm|webminerpool|minero\.cc|authedmine)\b/i,
    severity: 'critical',
    title: 'Unauthorized browser crypto-miner detected',
    description: 'Detected known browser crypto-mining library or mining pool reference.',
  },
  {
    id: 'cookie_exfiltration',
    regex:
      /(?:navigator\.sendBeacon|fetch)\s*\(\s*['"]https?:\/\/[^'"]+['"][^)]*(?:document\.cookie|localStorage)/i,
    severity: 'critical',
    title: 'Potential session/cookie exfiltration script detected',
    description: 'Detected outbound network transmission referencing browser cookies or localStorage.',
  },
  {
    id: 'hidden_external_iframe',
    regex:
      /<iframe[^>]+(?:width\s*=\s*["']?0\b|height\s*=\s*["']?0\b|display\s*:\s*none|visibility\s*:\s*hidden)[^>]+src\s*=\s*["']https?:\/\/[^>]+>/i,
    severity: 'high',
    title: 'Hidden external iframe injection detected',
    description: 'Detected a zero-size or hidden iframe pointing to an external URL.',
  },
  {
    id: 'unsafe_uri_scheme',
    regex: /(?:href|src|action)\s*=\s*["']\s*(?:javascript|vbscript|data:text\/html)\s*:/i,
    severity: 'high',
    title: 'Dangerous executable URI scheme in markup',
    description: 'Detected javascript:, vbscript:, or data:text/html URI in link, image, script, or form attribute.',
  },
];

function computeScore(findings: GuardianFinding[], headerScore = 100): number {
  let score = 100;
  for (const f of findings) {
    if (f.severity === 'critical') score -= 35;
    else if (f.severity === 'high') score -= 20;
    else if (f.severity === 'medium') score -= 8;
    else score -= 3;
  }
  if (headerScore < 100) {
    const headerPenalty = Math.round(((100 - headerScore) / 100) * 15);
    score -= headerPenalty;
  }
  return Math.max(0, Math.min(100, score));
}

export function scanSingleFileForMalware(
  filePath: string,
  content: string
): { blocked: boolean; findings: GuardianFinding[] } {
  const findings: GuardianFinding[] = [];
  const normalizedPath = filePath.trim() || 'unknown';
  const fileName = normalizedPath.split('/').pop() || normalizedPath;
  const lower = normalizedPath.toLowerCase();

  if (isDangerousExecutableFilename(fileName)) {
    findings.push({
      id: `exec:${normalizedPath}`,
      category: 'malware',
      severity: 'critical',
      filePath: normalizedPath,
      title: 'Blocked dangerous executable file',
      description: `Executable file "${fileName}" is not allowed in web workspaces.`,
      blocked: true,
    });
    return { blocked: true, findings };
  }

  if (!content || isDataUrlPayload(content) || isKnownBinaryExtension(fileName)) {
    return { blocked: false, findings };
  }

  const snippet = content.length > MAX_SCAN_FILE_CHARS ? content.slice(0, MAX_SCAN_FILE_CHARS) : content;

  // 1. SVG active script / event handler injection check
  if (lower.endsWith('.svg')) {
    if (/<script\b/i.test(snippet) || /\bon(?:load|error|mouseover|click)\s*=/i.test(snippet)) {
      findings.push({
        id: `svg_xss:${normalizedPath}`,
        category: 'malware',
        severity: 'critical',
        filePath: normalizedPath,
        title: 'Active script detected inside SVG image',
        description: `SVG asset "${normalizedPath}" contains <script> or inline event handlers and was blocked.`,
        blocked: true,
      });
    }
  }

  // 2. Signature checks on HTML / JS / TS / CSS / SVG
  const isCodeOrMarkup = /\.(html?|js|mjs|cjs|ts|tsx|jsx|css|svg|xml|txt)$/i.test(lower);
  if (isCodeOrMarkup) {
    for (const rule of OBFUSCATED_EXEC_RULES) {
      if (rule.regex.test(snippet)) {
        findings.push({
          id: `${rule.id}:${normalizedPath}`,
          category: 'malware',
          severity: rule.severity,
          filePath: normalizedPath,
          title: rule.title,
          description: rule.description,
          blocked: rule.severity === 'critical' || rule.severity === 'high',
        });
      }
    }

    // 3. Insecure plain-HTTP form action targeting passwords
    if (
      (lower.endsWith('.html') || lower.endsWith('.htm')) &&
      /<form[^>]+action\s*=\s*["']http:\/\//i.test(snippet) &&
      /type\s*=\s*["']password["']/i.test(snippet)
    ) {
      findings.push({
        id: `insecure_pw_form:${normalizedPath}`,
        category: 'malware',
        severity: 'high',
        filePath: normalizedPath,
        title: 'Password form submits over unencrypted HTTP',
        description: `Form in "${normalizedPath}" submits sensitive fields to an unencrypted http:// target.`,
        blocked: true,
      });
    }
  }

  const blocked = findings.some((f) => f.blocked);
  return { blocked, findings };
}

function resolveRelativeAssetPath(htmlPath: string, refRaw: string): string | null {
  const cleaned = refRaw.split('#')[0].split('?')[0].trim();
  if (!cleaned) return null;
  if (
    /^(https?:|data:|blob:|mailto:|tel:|javascript:|#|\/\/)/i.test(cleaned) ||
    cleaned.includes('{{') ||
    cleaned.includes('${') ||
    cleaned.startsWith('/api/') ||
    cleaned.startsWith('/s/') ||
    cleaned.startsWith('/sites/')
  ) {
    return null;
  }

  const baseParts = cleaned.startsWith('/') ? [] : htmlPath.split('/').slice(0, -1);
  for (const seg of cleaned.replace(/^\/+/, '').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      baseParts.pop();
    } else {
      baseParts.push(seg);
    }
  }
  const joined = baseParts.join('/');
  return normalizeWebsitePath(joined);
}

export function checkWebsiteFilesForBreakage(params: {
  files: ScannableFile[];
  hostingProvider: string;
  hideSecrets: boolean;
}): GuardianFinding[] {
  const findings: GuardianFinding[] = [];
  const { files, hostingProvider, hideSecrets } = params;
  const nonDir = files.filter((f) => !f.isDirectory);
  const publishable = hideSecrets
    ? nonDir.filter((f) => !isSensitiveSecretFilePath(f.path))
    : nonDir;

  if (publishable.length === 0) {
    findings.push({
      id: 'no_files',
      category: 'breakage',
      severity: 'critical',
      filePath: null,
      title: 'No publishable files found',
      description: 'Add at least an index.html entry page before publishing to avoid serving an empty 404 site.',
      blocked: true,
    });
    return findings;
  }

  const filePathSet = new Set(publishable.map((f) => f.path.toLowerCase()));
  const indexHtml = publishable.find((f) => f.path.toLowerCase() === 'index.html');
  const anyHtml = indexHtml || publishable.find((f) => /\.(html?)$/i.test(f.path));

  if ((hostingProvider === 'managed_hosting' || hostingProvider === 'custom_domain') && !indexHtml) {
    findings.push({
      id: 'missing_index_html',
      category: 'breakage',
      severity: anyHtml ? 'medium' : 'critical',
      filePath: 'index.html',
      title: 'Missing root index.html entry file',
      description: anyHtml
        ? `No root index.html found; visitors to "/" may see a missing page unless "${anyHtml.path}" is copied to index.html.`
        : 'No HTML files found in workspace. Hosted site will fail to load.',
      blocked: !anyHtml,
    });
  }

  if (indexHtml && (!indexHtml.content || indexHtml.content.trim().length < 15)) {
    findings.push({
      id: 'empty_index_html',
      category: 'breakage',
      severity: 'critical',
      filePath: indexHtml.path,
      title: 'Root index.html is empty or truncated',
      description: 'index.html contains almost no markup and would render a blank page for visitors.',
      blocked: true,
    });
  }

  for (const file of publishable) {
    if (isDataUrlPayload(file.content) || isKnownBinaryExtension(file.name)) continue;
    const lower = file.path.toLowerCase();

    // Uncompiled TSX/JSX/TS reference on static hosting
    if (
      (lower.endsWith('.html') || lower.endsWith('.htm')) &&
      (hostingProvider === 'managed_hosting' || hostingProvider === 'custom_domain')
    ) {
      const unbuiltMatch = file.content.match(
        /<script[^>]+type\s*=\s*["']module["'][^>]+src\s*=\s*["']([^"']+\.(?:tsx?|jsx))(?:\?[^"']*)?["']/i
      );
      if (unbuiltMatch) {
        findings.push({
          id: `uncompiled_entry:${file.path}`,
          category: 'breakage',
          severity: 'high',
          filePath: file.path,
          title: 'Uncompiled TypeScript/JSX entry detected',
          description: `"${file.path}" references "${unbuiltMatch[1]}", which browsers cannot run directly on static hosting. Upload built dist/ assets first.`,
          blocked: true,
        });
      }

      // Check local CSS/JS references inside HTML
      const refRegex = /<(?:script|link|img)[^>]+(?:src|href)\s*=\s*["']([^"']+)["'][^>]*>/gi;
      let match: RegExpExecArray | null;
      const checkedRefs = new Set<string>();
      while ((match = refRegex.exec(file.content)) !== null) {
        const tag = match[0].toLowerCase();
        const rawRef = match[1];
        const resolved = resolveRelativeAssetPath(file.path, rawRef);
        if (!resolved || checkedRefs.has(resolved)) continue;
        checkedRefs.add(resolved);

        if (
          !filePathSet.has(resolved.toLowerCase()) &&
          !filePathSet.has(`${resolved.toLowerCase()}/index.html`)
        ) {
          const isCriticalAsset = tag.startsWith('<script') || (tag.startsWith('<link') && tag.includes('stylesheet'));
          findings.push({
            id: `missing_ref:${file.path}:${resolved}`,
            category: 'breakage',
            severity: isCriticalAsset ? 'high' : 'medium',
            filePath: file.path,
            title: isCriticalAsset ? `Broken script or stylesheet reference: ${resolved}` : `Missing asset reference: ${resolved}`,
            description: `"${file.path}" references "${rawRef}", which does not exist in the workspace.`,
            blocked: isCriticalAsset,
          });
        }
      }
    }

    // Validate JSON syntax
    if (lower.endsWith('.json') && file.content.trim().length > 0 && file.content.length < MAX_SCAN_FILE_CHARS) {
      try {
        JSON.parse(file.content);
      } catch (err) {
        findings.push({
          id: `invalid_json:${file.path}`,
          category: 'breakage',
          severity: 'high',
          filePath: file.path,
          title: 'Malformed JSON file',
          description: `"${file.path}" contains invalid JSON (${err instanceof Error ? err.message : 'syntax error'}).`,
          blocked: true,
        });
      }
    }

    // Validate non-module JS syntax safely without executing code
    if (
      (lower.endsWith('.js') || lower.endsWith('.cjs')) &&
      file.content.trim().length > 0 &&
      file.content.length < MAX_SCAN_FILE_CHARS &&
      !/^\s*(?:import|export)\b/m.test(file.content)
    ) {
      try {
        new vm.Script(file.content, { filename: file.path });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'JavaScript syntax error';
        if (!msg.includes('Cannot use import statement') && !msg.includes('Unexpected token \'export\'')) {
          findings.push({
            id: `invalid_js:${file.path}`,
            category: 'breakage',
            severity: 'high',
            filePath: file.path,
            title: 'JavaScript syntax error',
            description: `"${file.path}" failed syntax validation: ${msg}`,
            blocked: true,
          });
        }
      }
    }

    // Inline exposed secrets warning
    if (hideSecrets && !lower.endsWith('.md')) {
      const secretFindings = scanTextForSecrets(file.content, file.path);
      if (secretFindings.length > 0) {
        findings.push({
          id: `secret_leak:${file.path}`,
          category: 'secret',
          severity: 'medium',
          filePath: file.path,
          title: `Detected ${secretFindings.length} exposed credential(s) in code`,
          description: `Secret Protection will mask ${secretFindings.length} key(s) in "${file.path}", or you can move them to Site Secrets.`,
          blocked: false,
        });
      }
    }
  }

  return findings;
}

export async function runPrePublishGuardianCheck(params: {
  website: typeof websites.$inferSelect;
  files: ScannableFile[];
  hostingProvider: string;
  actorProfileId?: string | null;
  ipAddress?: string | null;
}): Promise<GuardianScanResult> {
  const { website, files, hostingProvider, actorProfileId, ipAddress } = params;

  if (website.isQuarantined) {
    const reason = website.quarantineReason || 'Website is currently quarantined by security controls.';
    const finding: GuardianFinding = {
      id: 'site_quarantined',
      category: 'malware',
      severity: 'critical',
      filePath: null,
      title: 'Website quarantined',
      description: reason,
      blocked: true,
    };
    const [scan] = await db
      .insert(websiteSecurityScans)
      .values({
        organizationId: website.organizationId,
        websiteId: website.id,
        triggerType: 'pre_publish',
        status: 'quarantined',
        score: 0,
        malwareCount: 1,
        breakageCount: 0,
        headerScore: 100,
        findingsJson: [finding],
        summary: `Publish blocked: ${reason}`,
      })
      .returning();

    return {
      scanId: scan.id,
      allowed: false,
      status: 'quarantined',
      score: 0,
      malwareCount: 1,
      breakageCount: 0,
      headerScore: 100,
      autoRolledBack: false,
      summary: scan.summary,
      findings: [finding],
    };
  }

  const allFindings: GuardianFinding[] = [];
  for (const file of files) {
    if (file.isDirectory) continue;
    const mal = scanSingleFileForMalware(file.path, file.content);
    allFindings.push(...mal.findings);
  }

  const breakageFindings = checkWebsiteFilesForBreakage({
    files,
    hostingProvider,
    hideSecrets: website.hideSecrets !== false,
  });
  allFindings.push(...breakageFindings);

  const malwareCount = allFindings.filter((f) => f.category === 'malware').length;
  const breakageCount = allFindings.filter((f) => f.category === 'breakage').length;
  const hasBlocker = allFindings.some((f) => f.blocked);
  const blockedByGuardian = website.guardianEnabled !== false && hasBlocker;
  const score = computeScore(allFindings, 100);
  const status: GuardianScanResult['status'] = blockedByGuardian
    ? 'blocked'
    : allFindings.length > 0
      ? 'warning'
      : 'passed';

  const summary = blockedByGuardian
    ? `Pre-publish check blocked deployment (${malwareCount} security, ${breakageCount} site-breaking issue(s)).`
    : allFindings.length > 0
      ? `Pre-publish check passed with ${allFindings.length} warning(s) (Score ${score}/100).`
      : 'Pre-publish check passed cleanly (Score 100/100).';

  const [scan] = await db
    .insert(websiteSecurityScans)
    .values({
      organizationId: website.organizationId,
      websiteId: website.id,
      triggerType: 'pre_publish',
      status,
      score,
      malwareCount,
      breakageCount,
      headerScore: 100,
      findingsJson: allFindings,
      summary,
    })
    .returning();

  await db
    .update(websites)
    .set({
      securityScore: score,
      lastGuardianScanAt: new Date(),
      lastGuardianSummary: summary,
      updatedAt: new Date(),
    })
    .where(eq(websites.id, website.id));

  if (blockedByGuardian && malwareCount > 0) {
    await recordSecurityEvent({
      organizationId: website.organizationId,
      actorProfileId: actorProfileId ?? null,
      ipAddress: ipAddress ?? null,
      method: 'POST',
      path: `/api/websites/${website.id}/publish`,
      feature: 'deployments',
      eventType: 'malware.publish_blocked',
      severity: 'critical',
      actionTaken: 'blocked',
      reason: summary,
      details: { websiteId: website.id, websiteName: website.name, malwareCount },
    });
  }

  return {
    scanId: scan.id,
    allowed: !blockedByGuardian,
    status,
    score,
    malwareCount,
    breakageCount,
    headerScore: 100,
    autoRolledBack: false,
    summary,
    findings: allFindings,
  };
}

function normalizeSnapshotFiles(
  files: Array<{ path: string; name?: string; mimeType?: string; content: string; sizeBytes?: number }>
): VerifiedSnapshotFile[] {
  return [...files]
    .map((f) => ({
      path: f.path,
      name: f.name || f.path.split('/').pop() || f.path,
      mimeType: f.mimeType || 'text/plain',
      content: typeof f.content === 'string' ? f.content : '',
      sizeBytes:
        typeof f.sizeBytes === 'number'
          ? f.sizeBytes
          : Buffer.byteLength(typeof f.content === 'string' ? f.content : '', 'utf8'),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

export function computeBaselineHash(snapshot: VerifiedSnapshotFile[]): string {
  const normalized = normalizeSnapshotFiles(snapshot).map((f) => ({
    path: f.path,
    content: f.content,
  }));
  return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

function isSnapshotClean(
  snapshot: VerifiedSnapshotFile[],
  hostingProvider: string
): { clean: boolean; reason?: string } {
  if (!Array.isArray(snapshot) || snapshot.length === 0) {
    return { clean: false, reason: 'Snapshot contains no files.' };
  }
  for (const file of snapshot) {
    const mal = scanSingleFileForMalware(file.path, file.content);
    if (mal.blocked) {
      return {
        clean: false,
        reason: mal.findings[0]?.title || `Snapshot file "${file.path}" flagged by security scan.`,
      };
    }
  }
  const breakage = checkWebsiteFilesForBreakage({
    files: snapshot,
    hostingProvider,
    hideSecrets: false,
  });
  const blocker = breakage.find((b) => b.blocked);
  if (blocker) {
    return { clean: false, reason: `${blocker.title}: ${blocker.description}` };
  }
  return { clean: true };
}

export async function captureVerifiedSiteBaseline(
  websiteId: string,
  overrideFiles?: VerifiedSnapshotFile[]
): Promise<{
  saved: boolean;
  fileCount: number;
  baselineHash: string | null;
  reason?: string;
}> {
  const [site] = await db.select().from(websites).where(eq(websites.id, websiteId)).limit(1);
  if (!site) {
    return { saved: false, fileCount: 0, baselineHash: null, reason: 'Website not found.' };
  }

  let candidate: VerifiedSnapshotFile[];
  if (overrideFiles) {
    candidate = normalizeSnapshotFiles(overrideFiles);
  } else {
    const dbFiles = await db
      .select()
      .from(websiteFiles)
      .where(and(eq(websiteFiles.websiteId, websiteId), eq(websiteFiles.isDirectory, false)));
    const hideSecretsEnabled = site.hideSecrets !== false;
    const filtered = hideSecretsEnabled
      ? dbFiles.filter((f) => !isSensitiveSecretFilePath(f.path))
      : dbFiles;
    candidate = normalizeSnapshotFiles(
      filtered.map((f) => ({
        path: f.path,
        name: f.name,
        mimeType: f.mimeType,
        content: f.isPublished && f.publishedContent !== null ? f.publishedContent : f.content,
        sizeBytes: f.sizeBytes,
      }))
    );
  }

  const check = isSnapshotClean(candidate, site.hostingProvider || 'managed_hosting');
  if (!check.clean) {
    return {
      saved: false,
      fileCount: candidate.length,
      baselineHash: null,
      reason: check.reason || 'Current files did not pass security and breakage verification.',
    };
  }

  const baselineHash = computeBaselineHash(candidate);
  const indexFile = candidate.find((f) => f.path.toLowerCase() === 'index.html');
  const indexFingerprint = indexFile
    ? crypto.createHash('sha256').update(indexFile.content).digest('hex')
    : site.lastContentFingerprint;
  const now = new Date();

  await db
    .update(websites)
    .set({
      verifiedBaselineJson: candidate,
      verifiedBaselineHash: baselineHash,
      verifiedBaselineAt: now,
      lastContentFingerprint: indexFingerprint,
      updatedAt: now,
    })
    .where(eq(websites.id, websiteId));

  return {
    saved: true,
    fileCount: candidate.length,
    baselineHash,
  };
}

async function findCleanNormalSnapshot(
  site: typeof websites.$inferSelect,
  excludeDeploymentId?: string | null
): Promise<{
  source: 'verified_baseline' | 'deployment_snapshot' | 'offsite_backup';
  sourceId: string | null;
  snapshot: VerifiedSnapshotFile[];
} | null> {
  const provider = site.hostingProvider || 'managed_hosting';

  // 1. Cryptographically verified normal baseline locked on the website
  if (Array.isArray(site.verifiedBaselineJson) && site.verifiedBaselineJson.length > 0) {
    const normalized = normalizeSnapshotFiles(site.verifiedBaselineJson);
    const hashMatches =
      !site.verifiedBaselineHash || computeBaselineHash(normalized) === site.verifiedBaselineHash;
    if (hashMatches && isSnapshotClean(normalized, provider).clean) {
      return {
        source: 'verified_baseline',
        sourceId: site.id,
        snapshot: normalized,
      };
    }
  }

  // 2. Latest clean published deployment snapshot
  const deploymentConditions = [eq(deployments.websiteId, site.id), eq(deployments.status, 'published')];
  if (excludeDeploymentId) {
    deploymentConditions.push(ne(deployments.id, excludeDeploymentId));
  }
  const previousDeployments = await db
    .select()
    .from(deployments)
    .where(and(...deploymentConditions))
    .orderBy(desc(deployments.createdAt))
    .limit(8);

  for (const dep of previousDeployments) {
    if (!Array.isArray(dep.snapshotFilesJson) || dep.snapshotFilesJson.length === 0) continue;
    const normalized = normalizeSnapshotFiles(dep.snapshotFilesJson);
    if (isSnapshotClean(normalized, provider).clean) {
      return {
        source: 'deployment_snapshot',
        sourceId: dep.id,
        snapshot: normalized,
      };
    }
  }

  // 3. Latest checksum-verified offsite backup from backup vault
  const verifiedBackups = await db
    .select()
    .from(websiteBackups)
    .where(and(eq(websiteBackups.websiteId, site.id), eq(websiteBackups.status, 'verified')))
    .orderBy(desc(websiteBackups.createdAt))
    .limit(5);

  for (const backup of verifiedBackups) {
    if (!Array.isArray(backup.snapshotJson) || backup.snapshotJson.length === 0) continue;
    if (backup.checksumSha256) {
      const rawHash = crypto
        .createHash('sha256')
        .update(JSON.stringify(backup.snapshotJson))
        .digest('hex');
      const canonicalOrder = backup.snapshotJson.map((f) => ({
        path: f.path,
        name: f.name,
        mimeType: f.mimeType,
        content: f.content,
        sizeBytes: f.sizeBytes,
      }));
      const canonicalHash = crypto
        .createHash('sha256')
        .update(JSON.stringify(canonicalOrder))
        .digest('hex');
      if (rawHash !== backup.checksumSha256 && canonicalHash !== backup.checksumSha256) {
        continue;
      }
    }
    const normalized = normalizeSnapshotFiles(backup.snapshotJson);
    if (isSnapshotClean(normalized, provider).clean) {
      return {
        source: 'offsite_backup',
        sourceId: backup.id,
        snapshot: normalized,
      };
    }
  }

  return null;
}

export async function restoreWebsiteToNormalState(params: {
  websiteId: string;
  reason: string;
  triggerType?: 'auto_heal' | 'manual_restore' | 'post_publish_verify';
  actorProfileId?: string | null;
  currentDeploymentId?: string | null;
  liftQuarantine?: boolean;
}): Promise<{
  restored: boolean;
  source: string | null;
  restoredFilesCount: number;
  removedFilesCount: number;
  reason: string;
  sourceSyncStatus?: string;
}> {
  const {
    websiteId,
    reason,
    triggerType = 'auto_heal',
    actorProfileId = null,
    currentDeploymentId = null,
    liftQuarantine = true,
  } = params;

  const [site] = await db.select().from(websites).where(eq(websites.id, websiteId)).limit(1);
  if (!site) {
    return {
      restored: false,
      source: null,
      restoredFilesCount: 0,
      removedFilesCount: 0,
      reason: 'Website not found.',
    };
  }

  const recovery = await findCleanNormalSnapshot(site, currentDeploymentId);
  if (!recovery) {
    return {
      restored: false,
      source: null,
      restoredFilesCount: 0,
      removedFilesCount: 0,
      reason: 'No verified clean baseline, published snapshot, or offsite backup is available yet.',
    };
  }

  const now = new Date();
  const cleanSnapshot = recovery.snapshot;
  const cleanPathSet = new Set(cleanSnapshot.map((f) => f.path));

  const existingFiles = await db
    .select()
    .from(websiteFiles)
    .where(and(eq(websiteFiles.websiteId, websiteId), eq(websiteFiles.isDirectory, false)));

  const hideSecretsEnabled = site.hideSecrets !== false;
  const deleteTargets: Array<{ path: string }> = [];
  for (const existing of existingFiles) {
    if (cleanPathSet.has(existing.path)) continue;
    if (hideSecretsEnabled && isSensitiveSecretFilePath(existing.path)) {
      const mal = scanSingleFileForMalware(existing.path, existing.content);
      if (!mal.blocked) continue;
    }
    await db.delete(websiteFiles).where(eq(websiteFiles.id, existing.id));
    deleteTargets.push({ path: existing.path });
  }

  for (const snapFile of cleanSnapshot) {
    await db
      .insert(websiteFiles)
      .values({
        websiteId,
        path: snapFile.path,
        name: snapFile.name,
        isDirectory: false,
        mimeType: snapFile.mimeType,
        content: snapFile.content,
        publishedContent: snapFile.content,
        sizeBytes: snapFile.sizeBytes,
        isPublished: true,
        updatedByProfileId: actorProfileId,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [websiteFiles.websiteId, websiteFiles.path],
        set: {
          content: snapFile.content,
          publishedContent: snapFile.content,
          mimeType: snapFile.mimeType,
          sizeBytes: snapFile.sizeBytes,
          isPublished: true,
          updatedByProfileId: actorProfileId,
          updatedAt: now,
        },
      });
  }

  const baselineHash = computeBaselineHash(cleanSnapshot);
  const indexFile = cleanSnapshot.find((f) => f.path.toLowerCase() === 'index.html');
  const indexFingerprint = indexFile
    ? crypto.createHash('sha256').update(indexFile.content).digest('hex')
    : site.lastContentFingerprint;

  const sourceLabel =
    recovery.source === 'verified_baseline'
      ? 'verified normal baseline'
      : recovery.source === 'deployment_snapshot'
        ? 'last clean deployment snapshot'
        : 'verified offsite backup vault';

  const restoreSummary = `Restored "${site.name}" to normal state (${cleanSnapshot.length} file(s) from ${sourceLabel}; removed ${deleteTargets.length} unauthorized/extra file(s)). Reason: ${reason}`;

  if (currentDeploymentId) {
    await db
      .update(deployments)
      .set({
        status: 'failed',
        errorMessage: `Auto-restored by Site Guardian: ${reason}`,
        logOutput: `Site Guardian Verification Failed: ${reason}\n${restoreSummary}\n`,
        completedAt: now,
      })
      .where(eq(deployments.id, currentDeploymentId));
  }

  const commitTag = `${triggerType === 'post_publish_verify' ? 'rollback' : 'heal'}-${baselineHash.slice(0, 7)}`;
  const [recoveryDeployment] = await db
    .insert(deployments)
    .values({
      websiteId,
      triggeredByProfileId: actorProfileId,
      provider: site.hostingProvider || 'managed_hosting',
      status: 'published',
      commitSha: commitTag,
      liveUrl: site.liveUrl,
      logOutput: `${restoreSummary}\nRestored baseline hash: ${baselineHash}\n`,
      snapshotFilesJson: cleanSnapshot,
      completedAt: now,
    })
    .returning();

  await db
    .update(websites)
    .set({
      status: 'active',
      deploymentStatus: 'published',
      isQuarantined: liftQuarantine ? false : site.isQuarantined,
      quarantineReason: liftQuarantine ? null : site.quarantineReason,
      securityScore: 100,
      lastPublishedAt: now,
      lastRestoredAt: now,
      lastGuardianScanAt: now,
      lastGuardianSummary: restoreSummary,
      lastContentFingerprint: indexFingerprint,
      verifiedBaselineJson: site.verifiedBaselineJson ?? cleanSnapshot,
      verifiedBaselineHash: site.verifiedBaselineHash ?? baselineHash,
      verifiedBaselineAt: site.verifiedBaselineAt ?? now,
      updatedAt: now,
    })
    .where(eq(websites.id, websiteId));

  const scanStatus: GuardianScanResult['status'] =
    triggerType === 'post_publish_verify' ? 'rolled_back' : 'restored';

  await db.insert(websiteSecurityScans).values({
    organizationId: site.organizationId,
    websiteId: site.id,
    triggerType,
    status: scanStatus,
    score: 100,
    malwareCount: 0,
    breakageCount: 0,
    headerScore: 100,
    autoRolledBack: triggerType === 'post_publish_verify',
    autoRestored: true,
    findingsJson: [
      {
        id: `restored_${baselineHash.slice(0, 8)}`,
        category: 'defacement',
        severity: 'high',
        filePath: null,
        title: 'Site restored to verified normal state',
        description: restoreSummary,
        blocked: false,
      },
    ],
    summary: restoreSummary,
  });

  // Push clean restored files back to connected GitHub repository if linked
  const sourceSync = await syncWebsiteChangesToSource({
    organizationId: site.organizationId,
    websiteId: site.id,
    actorProfileId,
    commitMessage: `Site Guardian restore to verified normal state (${commitTag})`,
    upserts: cleanSnapshot.map((f) => ({ path: f.path, name: f.name, content: f.content })),
    deletes: deleteTargets.map((d) => ({ pathOrPrefix: d.path, isDirectoryPrefix: false })),
  }).catch(() => ({ status: 'error' as const, message: 'Source sync failed' }));

  await logActivity({
    organizationId: site.organizationId,
    actorProfileId,
    websiteId: site.id,
    action:
      triggerType === 'manual_restore'
        ? 'guardian.manual_restored'
        : triggerType === 'post_publish_verify'
          ? 'guardian.auto_rollback'
          : 'guardian.auto_restored',
    entityType: 'deployment',
    entityId: recoveryDeployment?.id || site.id,
    details: {
      source: recovery.source,
      sourceId: recovery.sourceId,
      restoredFilesCount: cleanSnapshot.length,
      removedFilesCount: deleteTargets.length,
      sourceSyncStatus: sourceSync.status,
      reason,
    },
  }).catch(() => {});

  await recordSecurityEvent({
    organizationId: site.organizationId,
    actorProfileId,
    method: 'POST',
    path: `/api/websites/${site.id}/guardian/restore`,
    feature: 'security',
    eventType:
      triggerType === 'manual_restore' ? 'guardian.manual_restore' : 'guardian.auto_restore',
    severity: 'high',
    actionTaken: 'logged',
    reason: restoreSummary,
    details: {
      websiteId: site.id,
      websiteName: site.name,
      source: recovery.source,
      restoredFilesCount: cleanSnapshot.length,
      removedFilesCount: deleteTargets.length,
    },
  }).catch(() => {});

  await createNotification({
    organizationId: site.organizationId,
    type: 'uptime',
    severity: 'warning',
    title: `Site Guardian restored ${site.name} to normal state`,
    message: restoreSummary,
    linkPath: `/websites/${site.id}`,
  }).catch(() => {});

  return {
    restored: true,
    source: recovery.source,
    restoredFilesCount: cleanSnapshot.length,
    removedFilesCount: deleteTargets.length,
    reason: restoreSummary,
    sourceSyncStatus: sourceSync.status,
  };
}

export async function healHostedSiteBeforeServe(
  websiteId: string,
  problemReason: string
): Promise<boolean> {
  const lastAttempt = liveHealCooldowns.get(websiteId) || 0;
  if (Date.now() - lastAttempt < 30_000) {
    return false;
  }
  liveHealCooldowns.set(websiteId, Date.now());

  const [site] = await db.select().from(websites).where(eq(websites.id, websiteId)).limit(1);
  if (!site || site.guardianEnabled === false || site.autoRestoreEnabled === false) {
    return false;
  }

  const res = await restoreWebsiteToNormalState({
    websiteId,
    reason: `Automatic self-healing triggered during live visitor request: ${problemReason}`,
    triggerType: 'auto_heal',
    liftQuarantine: true,
  });
  return res.restored;
}

export async function verifyPublishedSiteAndAutoRollback(params: {
  websiteId: string;
  currentDeploymentId: string;
  hostedUrl: string;
  isInternalManagedHost: boolean;
}): Promise<{
  verified: boolean;
  rolledBack: boolean;
  reason: string;
}> {
  const { websiteId, currentDeploymentId, hostedUrl, isInternalManagedHost } = params;
  const [site] = await db.select().from(websites).where(eq(websites.id, websiteId)).limit(1);
  if (!site || site.guardianEnabled === false) {
    return { verified: true, rolledBack: false, reason: 'Guardian disabled or site missing.' };
  }

  let verifyFailedReason: string | null = null;
  let fingerprint: string | null = null;

  if (isInternalManagedHost) {
    const publishedRows = await db
      .select({
        path: websiteFiles.path,
        name: websiteFiles.name,
        mimeType: websiteFiles.mimeType,
        sizeBytes: websiteFiles.sizeBytes,
        publishedContent: websiteFiles.publishedContent,
      })
      .from(websiteFiles)
      .where(
        and(
          eq(websiteFiles.websiteId, websiteId),
          eq(websiteFiles.isDirectory, false),
          eq(websiteFiles.isPublished, true)
        )
      );

    const indexRow = publishedRows.find((r) => r.path.toLowerCase() === 'index.html');
    if (!indexRow || !indexRow.publishedContent || indexRow.publishedContent.trim().length < 15) {
      verifyFailedReason = 'Published snapshot missing valid index.html.';
    } else {
      const mal = scanSingleFileForMalware('index.html', indexRow.publishedContent);
      if (mal.blocked) {
        verifyFailedReason = 'Published snapshot triggered live malware check.';
      } else {
        fingerprint = crypto.createHash('sha256').update(indexRow.publishedContent).digest('hex');
      }
    }
  } else {
    try {
      const parsed = await assertPublicFetchUrl(hostedUrl);
      const res = await fetch(parsed.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(8_000),
        headers: { 'User-Agent': 'WebManagerPro-SiteGuardian/1.0' },
      });
      if (res.status >= 500) {
        await res.body?.cancel();
        verifyFailedReason = `Live URL returned server error HTTP ${res.status}.`;
      } else if (res.status >= 200 && res.status < 300) {
        const bodyText = await res.text();
        if (bodyText.trim().length < 15) {
          verifyFailedReason = 'Live URL returned an empty response body.';
        } else {
          const mal = scanSingleFileForMalware('live/index.html', bodyText);
          if (mal.blocked) {
            verifyFailedReason = 'Live response contained suspicious injected script patterns.';
          } else {
            fingerprint = crypto.createHash('sha256').update(bodyText.slice(0, 100_000)).digest('hex');
          }
        }
      } else {
        await res.body?.cancel();
      }
    } catch (err) {
      verifyFailedReason = `Live reachability check failed: ${err instanceof Error ? err.message : 'network error'}`;
    }
  }

  if (!verifyFailedReason) {
    await captureVerifiedSiteBaseline(websiteId).catch(() => {});
    if (fingerprint) {
      await db
        .update(websites)
        .set({ lastContentFingerprint: fingerprint, updatedAt: new Date() })
        .where(eq(websites.id, websiteId));
    }
    return { verified: true, rolledBack: false, reason: 'Post-publish health check passed.' };
  }

  const restoreRes = await restoreWebsiteToNormalState({
    websiteId,
    reason: verifyFailedReason,
    triggerType: 'post_publish_verify',
    currentDeploymentId,
    liftQuarantine: true,
  });

  if (!restoreRes.restored) {
    await db
      .insert(websiteSecurityScans)
      .values({
        organizationId: site.organizationId,
        websiteId: site.id,
        triggerType: 'post_publish_verify',
        status: 'warning',
        score: Math.max(25, site.securityScore - 30),
        malwareCount: 0,
        breakageCount: 1,
        headerScore: 100,
        autoRolledBack: false,
        autoRestored: false,
        findingsJson: [
          {
            id: 'post_publish_fail',
            category: 'breakage',
            severity: 'high',
            filePath: null,
            title: 'Post-publish verification failed',
            description: `${verifyFailedReason} ${restoreRes.reason}`,
            blocked: false,
          },
        ],
        summary: `Post-publish alert: ${verifyFailedReason}`,
      })
      .catch(() => {});

    return { verified: false, rolledBack: false, reason: verifyFailedReason };
  }

  return { verified: false, rolledBack: true, reason: restoreRes.reason };
}

function evaluateSecurityHeaders(headers: Headers, isHttps: boolean): {
  headerScore: number;
  findings: GuardianFinding[];
} {
  const findings: GuardianFinding[] = [];
  let score = 100;

  if (!headers.get('x-content-type-options')) {
    score -= 15;
    findings.push({
      id: 'hdr_nosniff',
      category: 'headers',
      severity: 'low',
      filePath: null,
      title: 'Missing X-Content-Type-Options header',
      description: 'Add X-Content-Type-Options: nosniff so browsers strictly honor declared MIME types.',
      blocked: false,
    });
  }
  const hasFrameGuard =
    Boolean(headers.get('x-frame-options')) ||
    (headers.get('content-security-policy') || '').toLowerCase().includes('frame-ancestors');
  if (!hasFrameGuard) {
    score -= 20;
    findings.push({
      id: 'hdr_frame',
      category: 'headers',
      severity: 'medium',
      filePath: null,
      title: 'Missing clickjacking protection header',
      description: 'Live response lacks X-Frame-Options or CSP frame-ancestors protection.',
      blocked: false,
    });
  }
  if (!headers.get('referrer-policy')) {
    score -= 10;
  }
  if (isHttps && !headers.get('strict-transport-security')) {
    score -= 20;
    findings.push({
      id: 'hdr_hsts',
      category: 'headers',
      severity: 'low',
      filePath: null,
      title: 'Missing Strict-Transport-Security (HSTS) header',
      description: 'Enable HSTS so browsers always connect to this domain over HTTPS.',
      blocked: false,
    });
  }

  return { headerScore: Math.max(0, score), findings };
}

export async function auditLiveWebsiteSecurity(
  websiteId: string,
  triggerType: 'manual' | 'scheduled_audit' = 'manual'
): Promise<GuardianScanResult> {
  const [site] = await db.select().from(websites).where(eq(websites.id, websiteId)).limit(1);
  if (!site) {
    throw new Error('Website not found');
  }

  const files = await db
    .select({
      id: websiteFiles.id,
      path: websiteFiles.path,
      name: websiteFiles.name,
      mimeType: websiteFiles.mimeType,
      sizeBytes: websiteFiles.sizeBytes,
      content: websiteFiles.content,
      isPublished: websiteFiles.isPublished,
      publishedContent: websiteFiles.publishedContent,
      isDirectory: websiteFiles.isDirectory,
    })
    .from(websiteFiles)
    .where(eq(websiteFiles.websiteId, websiteId));

  const findings: GuardianFinding[] = [];
  for (const file of files) {
    if (file.isDirectory) continue;
    findings.push(...scanSingleFileForMalware(file.path, file.content).findings);
  }

  findings.push(
    ...checkWebsiteFilesForBreakage({
      files,
      hostingProvider: site.hostingProvider || 'managed_hosting',
      hideSecrets: site.hideSecrets !== false,
    })
  );

  // Check published snapshot integrity against verified baseline (detects stolen/tampered/wiped live snapshots)
  const nonDir = files.filter((f) => !f.isDirectory);
  const hideSecretsEnabled = site.hideSecrets !== false;
  const publishedRows = nonDir.filter((f) => f.isPublished && f.publishedContent !== null);
  let publishedTamperedOrBroken = false;

  if (publishedRows.length > 0) {
    const publishedAsSnapshot = normalizeSnapshotFiles(
      publishedRows
        .filter((f) => !(hideSecretsEnabled && isSensitiveSecretFilePath(f.path)))
        .map((f) => ({
          path: f.path,
          name: f.name,
          mimeType: f.mimeType,
          content: f.publishedContent || '',
          sizeBytes: Buffer.byteLength(f.publishedContent || '', 'utf8'),
        }))
    );

    const pubClean = isSnapshotClean(publishedAsSnapshot, site.hostingProvider || 'managed_hosting');
    if (!pubClean.clean) {
      publishedTamperedOrBroken = true;
      findings.push({
        id: 'published_broken_or_infected',
        category: 'defacement',
        severity: 'critical',
        filePath: null,
        title: 'Published site snapshot is corrupted or compromised',
        description: pubClean.reason || 'Published files failed integrity verification.',
        blocked: true,
      });
    } else if (
      site.verifiedBaselineHash &&
      computeBaselineHash(publishedAsSnapshot) !== site.verifiedBaselineHash
    ) {
      publishedTamperedOrBroken = true;
      findings.push({
        id: 'baseline_mismatch',
        category: 'defacement',
        severity: 'critical',
        filePath: null,
        title: 'Unauthorized alteration from verified normal baseline',
        description:
          'Published website files differ from the cryptographically verified baseline without an authorized publish.',
        blocked: true,
      });
    }
  } else if (site.lastPublishedAt && site.verifiedBaselineJson && site.verifiedBaselineJson.length > 0) {
    publishedTamperedOrBroken = true;
    findings.push({
      id: 'published_wiped',
      category: 'breakage',
      severity: 'critical',
      filePath: 'index.html',
      title: 'Published website files were wiped or unpublished',
      description: 'Live published files are missing despite an active verified baseline.',
      blocked: true,
    });
  }

  let headerScore = 100;
  let newFingerprint: string | null = site.lastContentFingerprint;
  let liveDefacementOrDown = false;

  const targetUrl = normalizeMonitorTarget(site.liveUrl, site.domain);
  if (targetUrl) {
    let canProbePublic = false;
    try {
      await assertPublicFetchUrl(targetUrl);
      canProbePublic = true;
    } catch {
      canProbePublic = false;
    }

    if (canProbePublic) {
      try {
        const health = await checkWebsiteHealth(targetUrl);
        if (!health.isUp) {
          liveDefacementOrDown = true;
          findings.push({
            id: 'live_down',
            category: 'breakage',
            severity: 'high',
            filePath: null,
            title: 'Live site unreachable or returning error status',
            description: health.errorMessage || `Live target ${targetUrl} failed reachability check.`,
            blocked: false,
          });
        }
        if (health.sslValid === false) {
          findings.push({
            id: 'ssl_invalid',
            category: 'ssl',
            severity: 'high',
            filePath: null,
            title: 'Invalid or expired SSL certificate',
            description: `TLS handshake failed or certificate is invalid on ${targetUrl}.`,
            blocked: false,
          });
        } else if (typeof health.sslDaysRemaining === 'number' && health.sslDaysRemaining < 14) {
          findings.push({
            id: 'ssl_expiring',
            category: 'ssl',
            severity: 'medium',
            filePath: null,
            title: `SSL certificate expiring in ${health.sslDaysRemaining} day(s)`,
            description: 'Renew your TLS certificate soon to prevent browser security warnings.',
            blocked: false,
          });
        }

        const parsedTarget = await assertPublicFetchUrl(targetUrl);
        const liveRes = await fetch(parsedTarget.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(8_000),
          headers: { 'User-Agent': 'WebManagerPro-SiteGuardian/1.0' },
        });
        const hdrCheck = evaluateSecurityHeaders(liveRes.headers, parsedTarget.protocol === 'https:');
        headerScore = hdrCheck.headerScore;
        findings.push(...hdrCheck.findings);

        if (liveRes.status >= 200 && liveRes.status < 300) {
          const liveHtml = await liveRes.text();
          const liveMalware = scanSingleFileForMalware('live/index.html', liveHtml).findings;
          findings.push(...liveMalware);
          newFingerprint = crypto.createHash('sha256').update(liveHtml.slice(0, 100_000)).digest('hex');

          if (
            site.lastContentFingerprint &&
            newFingerprint !== site.lastContentFingerprint &&
            liveMalware.length > 0
          ) {
            findings.push({
              id: 'live_defacement',
              category: 'defacement',
              severity: 'critical',
              filePath: 'live/index.html',
              title: 'Unexpected live page defacement / malware injection',
              description: 'Live page fingerprint changed unexpectedly alongside malicious script indicators.',
              blocked: true,
            });
            liveDefacementOrDown = true;
          }
        } else {
          await liveRes.body?.cancel();
        }

        // Probe common exposed sensitive paths (.env / .git/HEAD) on live site
        const origin = parsedTarget.origin;
        for (const probePath of ['/.env', '/.git/HEAD']) {
          try {
            const probeUrl = await assertPublicFetchUrl(`${origin}${probePath}`);
            const probeRes = await fetch(probeUrl.toString(), {
              method: 'GET',
              redirect: 'manual',
              signal: AbortSignal.timeout(4_000),
              headers: { 'User-Agent': 'WebManagerPro-SiteGuardian/1.0' },
            });
            if (probeRes.status === 200) {
              const snippet = (await probeRes.text()).slice(0, 500);
              const looksRealEnv =
                probePath === '/.env' && /^[A-Z0-9_]{3,}\s*=.+/m.test(snippet) && !/<html/i.test(snippet);
              const looksRealGit = probePath === '/.git/HEAD' && snippet.startsWith('ref: refs/');
              if (looksRealEnv || looksRealGit) {
                findings.push({
                  id: `exposed_${probePath.replace(/[^a-z]/gi, '')}`,
                  category: 'exposure',
                  severity: 'critical',
                  filePath: probePath,
                  title: `Sensitive file publicly exposed at ${probePath}`,
                  description: `${origin}${probePath} returned HTTP 200 with readable configuration contents.`,
                  blocked: true,
                });
              }
            } else {
              await probeRes.body?.cancel();
            }
          } catch {
            // ignore unreachable probe
          }
        }
      } catch {
        // ignore transient network probe failures
      }
    }
  }

  const malwareCount = findings.filter((f) => f.category === 'malware' || f.category === 'defacement').length;
  const breakageCount = findings.filter((f) => f.category === 'breakage').length;
  const hasCriticalWorkspaceBreakage = findings.some(
    (f) =>
      f.blocked &&
      f.category === 'breakage' &&
      (f.id === 'no_files' ||
        f.id === 'missing_index_html' ||
        f.id === 'empty_index_html' ||
        f.id.startsWith('invalid_'))
  );

  // Automatic Self-Healing: if broken, stolen/tampered, or infected -> restore verified normal state!
  const shouldAutoHeal =
    site.guardianEnabled !== false &&
    site.autoRestoreEnabled !== false &&
    (malwareCount > 0 ||
      publishedTamperedOrBroken ||
      liveDefacementOrDown ||
      (Boolean(site.verifiedBaselineJson) && hasCriticalWorkspaceBreakage));

  if (shouldAutoHeal) {
    const recoveryCandidate = await findCleanNormalSnapshot(site);
    if (recoveryCandidate) {
      const currentComparable = normalizeSnapshotFiles(
        nonDir
          .filter((f) => !(hideSecretsEnabled && isSensitiveSecretFilePath(f.path)))
          .map((f) => ({
            path: f.path,
            name: f.name,
            mimeType: f.mimeType,
            content: f.content,
            sizeBytes: f.sizeBytes,
          }))
      );
      const currentPublishedComparable = normalizeSnapshotFiles(
        publishedRows
          .filter((f) => !(hideSecretsEnabled && isSensitiveSecretFilePath(f.path)))
          .map((f) => ({
            path: f.path,
            name: f.name,
            mimeType: f.mimeType,
            content: f.publishedContent || '',
            sizeBytes: Buffer.byteLength(f.publishedContent || '', 'utf8'),
          }))
      );
      const targetHash = computeBaselineHash(recoveryCandidate.snapshot);
      const needsFileOrPublishRestore =
        computeBaselineHash(currentComparable) !== targetHash ||
        computeBaselineHash(currentPublishedComparable) !== targetHash;

      if (needsFileOrPublishRestore || publishedTamperedOrBroken || malwareCount > 0 || site.isQuarantined) {
        const primaryIssue = findings.find((f) => f.blocked)?.title || findings[0]?.title || 'tampering or breakage detected';
        const isManaged = (site.hostingProvider || 'managed_hosting') === 'managed_hosting';
        const restoreOutcome = await restoreWebsiteToNormalState({
          websiteId: site.id,
          reason: primaryIssue,
          triggerType: 'auto_heal',
          liftQuarantine: isManaged || !liveDefacementOrDown,
        });

        if (restoreOutcome.restored) {
          return {
            scanId: null,
            allowed: true,
            status: 'restored',
            score: 100,
            malwareCount: 0,
            breakageCount: 0,
            headerScore,
            autoRolledBack: false,
            autoRestored: true,
            summary: restoreOutcome.reason,
            findings: [],
          };
        }
      }
    }
  }

  const score = computeScore(findings, headerScore);
  const now = new Date();
  const autoQuarantined = (liveDefacementOrDown || malwareCount > 0) && site.guardianEnabled !== false;

  if (autoQuarantined && !site.isQuarantined) {
    await db
      .update(websites)
      .set({
        isQuarantined: true,
        quarantineReason: 'Automatically quarantined due to detected malware / page tampering (no verified baseline available for auto-restore).',
        securityScore: score,
        lastGuardianScanAt: now,
        lastGuardianSummary: 'Quarantined after malware/tampering detection.',
        lastContentFingerprint: newFingerprint,
        updatedAt: now,
      })
      .where(eq(websites.id, site.id));
  }

  const status: GuardianScanResult['status'] =
    site.isQuarantined || autoQuarantined
      ? 'quarantined'
      : findings.some((f) => f.severity === 'critical' || f.severity === 'high')
        ? 'warning'
        : 'passed';

  const summary = autoQuarantined
    ? `Auto-quarantined ${site.name} due to live malware/tampering (Score ${score}/100).`
    : findings.length === 0
      ? `All security and breakage checks passed (Score ${score}/100).`
      : `Found ${malwareCount} security, ${breakageCount} breakage, and ${findings.length - malwareCount - breakageCount} header/SSL notice(s) (Score ${score}/100).`;

  const [scan] = await db
    .insert(websiteSecurityScans)
    .values({
      organizationId: site.organizationId,
      websiteId: site.id,
      triggerType,
      status,
      score,
      malwareCount,
      breakageCount,
      headerScore,
      autoRolledBack: false,
      autoRestored: false,
      findingsJson: findings,
      summary,
    })
    .returning();

  if (!autoQuarantined) {
    await db
      .update(websites)
      .set({
        securityScore: score,
        lastGuardianScanAt: now,
        lastGuardianSummary: summary,
        lastContentFingerprint: newFingerprint,
        updatedAt: now,
      })
      .where(eq(websites.id, site.id));
  }

  if (malwareCount === 0 && breakageCount === 0 && !site.verifiedBaselineJson) {
    await captureVerifiedSiteBaseline(site.id).catch(() => {});
  }

  if (autoQuarantined || malwareCount > 0) {
    await recordSecurityEvent({
      organizationId: site.organizationId,
      method: 'GET',
      path: targetUrl || `/sites/${site.id}`,
      feature: 'security',
      eventType: autoQuarantined ? 'guardian.auto_quarantined' : 'guardian.malware_detected',
      severity: 'critical',
      actionTaken: autoQuarantined ? 'blocked' : 'logged',
      reason: summary,
      details: { websiteId: site.id, websiteName: site.name, score },
    });
  }

  return {
    scanId: scan.id,
    allowed: !site.isQuarantined && !autoQuarantined,
    status,
    score,
    malwareCount,
    breakageCount,
    headerScore,
    autoRolledBack: false,
    autoRestored: false,
    summary,
    findings,
  };
}

export async function runScheduledSiteGuardianCycle(): Promise<{
  scanned: number;
  quarantined: number;
  restored: number;
}> {
  if (guardianCycleRunning) {
    return { scanned: 0, quarantined: 0, restored: 0 };
  }
  guardianCycleRunning = true;
  let scanned = 0;
  let quarantined = 0;
  let restored = 0;
  try {
    const candidates = await db
      .select({
        id: websites.id,
        lastGuardianScanAt: websites.lastGuardianScanAt,
      })
      .from(websites)
      .where(and(eq(websites.guardianEnabled, true), ne(websites.status, 'archived')))
      .limit(20);

    const cooldownCutoff = Date.now() - 25 * 60 * 1000;
    for (const site of candidates) {
      if (site.lastGuardianScanAt && site.lastGuardianScanAt.getTime() > cooldownCutoff) {
        continue;
      }
      try {
        const res = await auditLiveWebsiteSecurity(site.id, 'scheduled_audit');
        scanned += 1;
        if (res.status === 'quarantined') quarantined += 1;
        if (res.autoRestored) restored += 1;
      } catch (err) {
        console.error(`Scheduled Site Guardian audit failed for ${site.id}:`, err);
      }
    }
    return { scanned, quarantined, restored };
  } finally {
    guardianCycleRunning = false;
  }
}
