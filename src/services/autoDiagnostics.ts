import crypto from 'node:crypto';
import { GoogleGenAI, Type } from '@google/genai';
import { and, eq, inArray, isNotNull, lt } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  changeRequests,
  clients,
  deployments,
  domains,
  organizations,
  paymentTransactions,
  securityBlocks,
  servers,
  websiteBackups,
  websiteFiles,
  websiteMaintenanceRecords,
  websiteSecrets,
  websites,
} from '../db/schema.ts';
import { encryptSecret } from '../lib/crypto.ts';
import { logActivity } from './audit.ts';
import {
  getStarterWebsiteFiles,
  inferMimeType,
  isAllowedWebFile,
  isDataUrlPayload,
  isKnownBinaryExtension,
  MAX_FILE_SIZE_BYTES,
  normalizeWebsitePath,
} from './fileValidation.ts';
import { sendTransactionalEmail } from './email.ts';
import { createNotification } from './notifications.ts';
import { verifyPaymentTransaction } from './payments.ts';
import {
  isSensitiveSecretFilePath,
  maskSecretValue,
  redactSecretsInText,
  scanTextForSecrets,
} from './secretProtection.ts';
import { syncWebsiteChangesToSource } from './sourceSync.ts';

export type DiagnosticSeverity = 'critical' | 'high' | 'warning' | 'info';

export type DiagnosticCategory =
  | 'secret_leak'
  | 'html_bug'
  | 'mixed_content'
  | 'broken_asset'
  | 'js_bug'
  | 'empty_site'
  | 'deployment_stuck'
  | 'backup_stuck'
  | 'payment_reconcile'
  | 'security_block'
  | 'server_health'
  | 'uptime_ssl';

export interface DiagnosticFinding {
  id: string;
  category: DiagnosticCategory;
  severity: DiagnosticSeverity;
  entityType: 'website' | 'deployment' | 'backup' | 'payment' | 'security_block' | 'server' | 'domain';
  entityId: string;
  entityName: string;
  filePath?: string | null;
  title: string;
  description: string;
  autoFixable: boolean;
  fixed: boolean;
  fixSummary?: string | null;
}

export interface DiagnosticRunSummary {
  organizationId: string;
  autoFixRequested: boolean;
  aiPatchingAvailable: boolean;
  scannedAt: string;
  websitesScanned: number;
  filesScanned: number;
  issuesFound: number;
  issuesFixed: number;
  backupsCreated: number;
  findings: DiagnosticFinding[];
}

export interface AutoFixChangeRequestResult {
  requestId: string;
  websiteId: string;
  websiteName: string;
  status: 'resolved' | 'in_review';
  appliedChanges: boolean;
  aiUsed: boolean;
  aiConfigured: boolean;
  deterministicFixesApplied: number;
  filesModified: string[];
  backupId: string | null;
  summary: string;
}

const GEMINI_MODEL = 'gemini-4-hydrogen';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

export function isAiPatchingConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

const MAX_TEXT_DIAGNOSTIC_BYTES = 250_000;

interface LoadedWebsiteFiles {
  totalFilesCount: number;
  allFilePathsLower: Map<string, string>;
  allPaths: string[];
  textFiles: Array<typeof websiteFiles.$inferSelect>;
}

async function loadWebsiteDiagnosticFiles(websiteId: string): Promise<LoadedWebsiteFiles> {
  const metaRows = await db
    .select({
      id: websiteFiles.id,
      path: websiteFiles.path,
      sizeBytes: websiteFiles.sizeBytes,
    })
    .from(websiteFiles)
    .where(and(eq(websiteFiles.websiteId, websiteId), eq(websiteFiles.isDirectory, false)));

  const allFilePathsLower = new Map<string, string>();
  const allPaths: string[] = [];
  const textCandidateIds: string[] = [];

  for (const row of metaRows) {
    allFilePathsLower.set(row.path.toLowerCase(), row.path);
    allPaths.push(row.path);
    if (!isKnownBinaryExtension(row.path) && row.sizeBytes <= MAX_TEXT_DIAGNOSTIC_BYTES) {
      textCandidateIds.push(row.id);
    }
  }

  if (textCandidateIds.length === 0) {
    return {
      totalFilesCount: metaRows.length,
      allFilePathsLower,
      allPaths,
      textFiles: [],
    };
  }

  // Only select content (skip duplicate publishedContent blob unless needed during update) to keep Cloud SQL roundtrips fast
  const textRows = await db
    .select({
      id: websiteFiles.id,
      websiteId: websiteFiles.websiteId,
      path: websiteFiles.path,
      name: websiteFiles.name,
      isDirectory: websiteFiles.isDirectory,
      mimeType: websiteFiles.mimeType,
      content: websiteFiles.content,
      sizeBytes: websiteFiles.sizeBytes,
      isPublished: websiteFiles.isPublished,
      updatedByProfileId: websiteFiles.updatedByProfileId,
      createdAt: websiteFiles.createdAt,
      updatedAt: websiteFiles.updatedAt,
    })
    .from(websiteFiles)
    .where(inArray(websiteFiles.id, textCandidateIds));

  const textFiles: Array<typeof websiteFiles.$inferSelect> = textRows
    .filter((f) => !isDataUrlPayload(f.content))
    .map((f) => ({
      ...f,
      publishedContent: null,
    }));

  return {
    totalFilesCount: metaRows.length,
    allFilePathsLower,
    allPaths,
    textFiles,
  };
}

export async function createPreFixBackupSnapshot(params: {
  organizationId: string;
  websiteId: string;
  actorProfileId?: string | null;
  label?: string;
  preloadedFiles?: Array<typeof websiteFiles.$inferSelect>;
}): Promise<string | null> {
  try {
    let files = params.preloadedFiles;
    if (!files) {
      const loaded = await loadWebsiteDiagnosticFiles(params.websiteId);
      files = loaded.textFiles;
    }

    if (files.length === 0) return null;

    const snapshot = files
      .filter((f) => !isDataUrlPayload(f.content) && Buffer.byteLength(f.content || '', 'utf8') <= MAX_TEXT_DIAGNOSTIC_BYTES)
      .map((f) => ({
        path: f.path,
        name: f.name,
        mimeType: f.mimeType,
        content: f.content,
        sizeBytes: Buffer.byteLength(f.content || '', 'utf8'),
      }));

    if (snapshot.length === 0) return null;

    const serialized = JSON.stringify(snapshot);
    const totalBytes = snapshot.reduce((sum, item) => sum + item.sizeBytes, 0);
    const checksum = crypto.createHash('sha256').update(serialized).digest('hex');
    const now = new Date();
    const stamp = now.toISOString().replace(/[:.]/g, '-');

    const [backup] = await db
      .insert(websiteBackups)
      .values({
        organizationId: params.organizationId,
        websiteId: params.websiteId,
        backupType: 'manual',
        status: 'verified',
        storageProvider: 'auto_heal_snapshot',
        storageLocation: `auto-heal://${params.websiteId}/${params.label || 'pre-fix'}-${stamp}`,
        sizeBytes: totalBytes,
        checksumSha256: checksum,
        filesCount: snapshot.length,
        snapshotJson: snapshot,
        retentionDays: 30,
        verifiedAt: now,
        createdByProfileId: params.actorProfileId ?? null,
      })
      .returning({ id: websiteBackups.id });

    return backup?.id || null;
  } catch (err) {
    console.warn('Pre-fix backup snapshot skipped:', err);
    return null;
  }
}

async function quarantineSecret(params: {
  organizationId: string;
  websiteId: string;
  keyName: string;
  rawValue: string;
  category: 'env' | 'api_key' | 'database' | 'certificate' | 'other';
  sourcePath: string;
  actorProfileId?: string | null;
}) {
  const safeKey = params.keyName
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '_')
    .slice(0, 120);
  if (!safeKey || !params.rawValue) return;

  const existing = await db
    .select({ id: websiteSecrets.id })
    .from(websiteSecrets)
    .where(and(eq(websiteSecrets.websiteId, params.websiteId), eq(websiteSecrets.keyName, safeKey)))
    .limit(1);

  if (existing.length > 0) return;

  await db.insert(websiteSecrets).values({
    organizationId: params.organizationId,
    websiteId: params.websiteId,
    keyName: safeKey,
    category: params.category,
    encryptedValue: encryptSecret(params.rawValue),
    maskedPreview: maskSecretValue(params.rawValue),
    description: `Automatically quarantined by Auto-Heal from ${params.sourcePath}`,
    sourcePath: params.sourcePath,
    createdByProfileId: params.actorProfileId ?? null,
  });
}

function inspectAndRepairHtml(
  html: string,
  siteName: string,
  allFilePathsLower: Map<string, string>,
  allFilePathsSet: Set<string>
): {
  issues: Array<{
    category: DiagnosticCategory;
    severity: DiagnosticSeverity;
    title: string;
    description: string;
    autoFixable: boolean;
  }>;
  repairedHtml: string;
  repairsApplied: string[];
} {
  const issues: Array<{
    category: DiagnosticCategory;
    severity: DiagnosticSeverity;
    title: string;
    description: string;
    autoFixable: boolean;
  }> = [];
  const repairsApplied: string[] = [];
  let next = html;

  const trimmedLower = html.trimStart().toLowerCase();
  const isFullHtmlDoc =
    trimmedLower.includes('<html') ||
    trimmedLower.includes('<head') ||
    trimmedLower.includes('<body') ||
    trimmedLower.startsWith('<!doctype');

  if (isFullHtmlDoc) {
    if (!/^<!doctype\s+html/i.test(next.trimStart())) {
      issues.push({
        category: 'html_bug',
        severity: 'warning',
        title: 'Missing HTML5 DOCTYPE',
        description: 'Document lacks <!doctype html>, which can trigger browser quirks mode.',
        autoFixable: true,
      });
      next = `<!doctype html>\n${next.trimStart()}`;
      repairsApplied.push('Added <!doctype html>');
    }

    const hasCharset = /<meta\b[^>]*charset\s*=/i.test(next);
    const hasViewport = /<meta\b[^>]*name\s*=\s*["']viewport["']/i.test(next);
    const hasTitle = /<title\b[^>]*>[\s\S]*?<\/title>/i.test(next);

    const headAdditions: string[] = [];
    if (!hasCharset) {
      issues.push({
        category: 'html_bug',
        severity: 'warning',
        title: 'Missing UTF-8 charset meta tag',
        description: 'Missing <meta charset="UTF-8" /> can corrupt special characters.',
        autoFixable: true,
      });
      headAdditions.push('    <meta charset="UTF-8" />');
      repairsApplied.push('Added UTF-8 charset meta tag');
    }

    if (!hasViewport) {
      issues.push({
        category: 'html_bug',
        severity: 'warning',
        title: 'Missing responsive viewport meta tag',
        description: 'Mobile browsers may render desktop-scaled layout without a viewport tag.',
        autoFixable: true,
      });
      headAdditions.push('    <meta name="viewport" content="width=device-width, initial-scale=1.0" />');
      repairsApplied.push('Added mobile responsive viewport meta tag');
    }

    if (!hasTitle) {
      issues.push({
        category: 'html_bug',
        severity: 'info',
        title: 'Missing page <title> tag',
        description: 'Search engines and browser tabs rely on a non-empty <title> element.',
        autoFixable: true,
      });
      headAdditions.push(`    <title>${escapeHtml(siteName || 'Website')}</title>`);
      repairsApplied.push('Added missing <title> tag');
    }

    if (headAdditions.length > 0) {
      if (/<head\b[^>]*>/i.test(next)) {
        next = next.replace(/<head\b([^>]*)>/i, (m) => `${m}\n${headAdditions.join('\n')}`);
      } else if (/<html\b[^>]*>/i.test(next)) {
        next = next.replace(/<html\b([^>]*)>/i, (m) => `${m}\n  <head>\n${headAdditions.join('\n')}\n  </head>`);
      } else if (/<body\b[^>]*>/i.test(next)) {
        next = next.replace(/<body\b([^>]*)>/i, (m) => `<head>\n${headAdditions.join('\n')}\n</head>\n${m}`);
      }
    }
  }

  // Mixed content HTTP external links (skip localhost, 127.0.0.1, w3.org XML namespaces)
  const mixedRegex = /\b(src|href)\s*=\s*(["'])(http:\/\/(?!(?:localhost|127\.0\.0\.1|0\.0\.0\.0|www\.w3\.org)\b)[^"']+)\2/gi;
  const mixedMatches = [...next.matchAll(mixedRegex)];
  if (mixedMatches.length > 0) {
    issues.push({
      category: 'mixed_content',
      severity: 'high',
      title: `Insecure HTTP asset/link reference (${mixedMatches.length})`,
      description: 'External http:// references trigger browser mixed-content warnings or blocks on HTTPS sites.',
      autoFixable: true,
    });
    next = next.replace(mixedRegex, (_full, attr, quote, url) => {
      const upgraded = String(url).replace(/^http:\/\//i, 'https://');
      return `${attr}=${quote}${upgraded}${quote}`;
    });
    repairsApplied.push(`Upgraded ${mixedMatches.length} http:// reference(s) to https://`);
  }

  // Relative asset verification & case-sensitivity repair
  const assetRegex = /\b(src|href)\s*=\s*(["'])([^"']+)\2/gi;
  let assetCaseRepairs = 0;
  const missingAssets: string[] = [];
  next = next.replace(assetRegex, (full, attr, quote, rawTarget) => {
    const target = String(rawTarget).trim();
    if (
      !target ||
      target.startsWith('#') ||
      target.startsWith('/') ||
      target.startsWith('//') ||
      /^(https?:|mailto:|tel:|data:|javascript:|sms:)/i.test(target)
    ) {
      return full;
    }

    const withoutQuery = target.split(/[?#]/)[0];
    const cleanRel = withoutQuery.replace(/^\.\//, '');
    if (!cleanRel) return full;

    // Exact match exists?
    if (allFilePathsSet.has(cleanRel)) return full;

    // Case-insensitive match exists? Auto-repair path!
    const ciMatch = allFilePathsLower.get(cleanRel.toLowerCase());
    if (ciMatch) {
      assetCaseRepairs++;
      const suffix = target.slice(withoutQuery.length);
      const prefix = target.startsWith('./') ? './' : '';
      return `${attr}=${quote}${prefix}${ciMatch}${suffix}${quote}`;
    }

    // Ignore anchors to routes like "about" without extension if not an asset tag
    if (attr.toLowerCase() === 'src' || /\.[a-z0-9]{1,8}$/i.test(cleanRel)) {
      missingAssets.push(cleanRel);
    }
    return full;
  });

  if (assetCaseRepairs > 0) {
    issues.push({
      category: 'broken_asset',
      severity: 'warning',
      title: `Case-mismatched asset reference (${assetCaseRepairs})`,
      description: 'Asset reference casing did not match stored filename (breaks on Linux servers).',
      autoFixable: true,
    });
    repairsApplied.push(`Normalized ${assetCaseRepairs} case-mismatched asset path(s)`);
  }

  if (missingAssets.length > 0) {
    const uniqueMissing = Array.from(new Set(missingAssets)).slice(0, 5);
    issues.push({
      category: 'broken_asset',
      severity: 'warning',
      title: `Broken local asset reference (${uniqueMissing.length})`,
      description: `Referenced local file(s) not found in repository: ${uniqueMissing.join(', ')}`,
      autoFixable: false,
    });
  }

  return { issues, repairedHtml: next, repairsApplied };
}

export async function scanAndFixWebsite(params: {
  website: typeof websites.$inferSelect;
  autoFix: boolean;
  actorProfileId?: string | null;
  loadedFiles?: LoadedWebsiteFiles;
  skipBackupCreation?: boolean;
  deferSourceSync?: boolean;
}): Promise<{
  filesScanned: number;
  findings: DiagnosticFinding[];
  backupCreated: boolean;
  fixesAppliedCount: number;
  modifiedPaths: string[];
}> {
  const { website, autoFix, actorProfileId } = params;
  const loaded = params.loadedFiles || (await loadWebsiteDiagnosticFiles(website.id));
  const files = loaded.textFiles;

  const findings: DiagnosticFinding[] = [];
  const modifiedPaths: string[] = [];
  let backupCreated = false;
  let fixesAppliedCount = 0;
  let backupIdAttempted = Boolean(params.skipBackupCreation);

  const ensurePreFixSnapshot = async () => {
    if (backupIdAttempted) return;
    backupIdAttempted = true;
    const backupId = await createPreFixBackupSnapshot({
      organizationId: website.organizationId,
      websiteId: website.id,
      actorProfileId,
      label: 'auto-heal',
      preloadedFiles: files,
    });
    if (backupId) backupCreated = true;
  };

  // 1. Empty repository check
  if (loaded.totalFilesCount === 0) {
    const finding: DiagnosticFinding = {
      id: `empty:${website.id}`,
      category: 'empty_site',
      severity: 'warning',
      entityType: 'website',
      entityId: website.id,
      entityName: website.name,
      filePath: 'index.html',
      title: 'Website repository has no source files',
      description: 'Website contains 0 files and cannot serve a hosted snapshot.',
      autoFixable: true,
      fixed: false,
    };

    if (autoFix) {
      const starter = getStarterWebsiteFiles(website.name, website.domain);
      const shouldPublish = website.status === 'active';
      for (const s of starter) {
        await db.insert(websiteFiles).values({
          websiteId: website.id,
          path: s.path,
          name: s.name,
          isDirectory: false,
          mimeType: s.mimeType,
          content: s.content,
          sizeBytes: Buffer.byteLength(s.content, 'utf8'),
          isPublished: shouldPublish,
          publishedContent: shouldPublish ? s.content : null,
          updatedByProfileId: actorProfileId ?? null,
        });
      }
      await db.insert(websiteMaintenanceRecords).values({
        organizationId: website.organizationId,
        websiteId: website.id,
        title: 'Auto-Heal initialized starter website files',
        category: 'update',
        notes: `Seeded ${starter.length} starter files because repository was empty.`,
        durationMinutes: 1,
        performedByProfileId: actorProfileId ?? null,
      });
      finding.fixed = true;
      finding.fixSummary = `Seeded ${starter.length} starter files${shouldPublish ? ' and published' : ''}.`;
      fixesAppliedCount++;
      modifiedPaths.push(...starter.map((s) => s.path));
      if (!params.deferSourceSync) {
        await syncWebsiteChangesToSource({
          organizationId: website.organizationId,
          websiteId: website.id,
          actorProfileId,
          commitMessage: `Auto-Heal initialized starter files for ${website.name} via WebManager Pro`,
          upserts: starter.map((s) => ({ path: s.path, name: s.name, content: s.content })),
        });
      }
    }
    findings.push(finding);
    return { filesScanned: 0, findings, backupCreated, fixesAppliedCount, modifiedPaths };
  }

  const allFilePathsLower = loaded.allFilePathsLower;
  const allFilePathsSet = new Set<string>(loaded.allPaths);

  for (const file of files) {
    if (isKnownBinaryExtension(file.path) || isDataUrlPayload(file.content)) {
      continue;
    }

    let workingContent = file.content || '';
    let workingPublished = file.publishedContent;
    let fileChanged = false;
    const fileFixNotes: string[] = [];

    // Check 2: Secret leakage in draft or published content
    const draftSecretFindings = scanTextForSecrets(workingContent, file.path);
    const pubSecretFindings = workingPublished ? scanTextForSecrets(workingPublished, file.path) : [];
    const sensitivePath = isSensitiveSecretFilePath(file.path);

    if (draftSecretFindings.length > 0 || pubSecretFindings.length > 0 || sensitivePath) {
      const totalLeaks = Math.max(draftSecretFindings.length, pubSecretFindings.length, sensitivePath ? 1 : 0);
      const finding: DiagnosticFinding = {
        id: `secret:${website.id}:${file.path}`,
        category: 'secret_leak',
        severity: 'critical',
        entityType: 'website',
        entityId: website.id,
        entityName: website.name,
        filePath: file.path,
        title: `Exposed secret(s) detected in ${file.path}`,
        description: `${totalLeaks} potential credential or sensitive configuration file exposed in source.`,
        autoFixable: true,
        fixed: false,
      };

      if (autoFix) {
        await ensurePreFixSnapshot();
        for (const sf of [...draftSecretFindings, ...pubSecretFindings]) {
          if (sf.keyName && sf.matchedText) {
            await quarantineSecret({
              organizationId: website.organizationId,
              websiteId: website.id,
              keyName: sf.keyName,
              rawValue: sf.matchedText,
              category: sf.category,
              sourcePath: file.path,
              actorProfileId,
            });
          }
        }
        const redactedDraft = redactSecretsInText(workingContent, file.path);
        if (redactedDraft.redactedCount > 0 && redactedDraft.redactedContent !== workingContent) {
          workingContent = redactedDraft.redactedContent;
          fileChanged = true;
        }
        if (workingPublished !== null) {
          const redactedPub = redactSecretsInText(workingPublished, file.path);
          if (redactedPub.redactedCount > 0 && redactedPub.redactedContent !== workingPublished) {
            workingPublished = redactedPub.redactedContent;
            fileChanged = true;
          }
        }
        finding.fixed = true;
        finding.fixSummary = 'Encrypted exposed secret(s) into Secrets Vault and redacted source & published snapshots.';
        fileFixNotes.push('Quarantined and redacted exposed secret(s)');
        fixesAppliedCount++;
      }
      findings.push(finding);
    }

    // Check 3 & 4: HTML bugs, mixed content, broken asset casing
    const lowerPath = file.path.toLowerCase();
    if (lowerPath.endsWith('.html') || lowerPath.endsWith('.htm')) {
      const htmlAnalysis = inspectAndRepairHtml(
        workingContent,
        website.name,
        allFilePathsLower,
        allFilePathsSet
      );
      for (const issue of htmlAnalysis.issues) {
        const finding: DiagnosticFinding = {
          id: `${issue.category}:${website.id}:${file.path}:${issue.title}`,
          category: issue.category,
          severity: issue.severity,
          entityType: 'website',
          entityId: website.id,
          entityName: website.name,
          filePath: file.path,
          title: issue.title,
          description: issue.description,
          autoFixable: issue.autoFixable,
          fixed: false,
        };

        if (autoFix && issue.autoFixable) {
          finding.fixed = true;
          finding.fixSummary = 'Automatically repaired HTML markup/asset reference.';
          fixesAppliedCount++;
        }
        findings.push(finding);
      }

      if (autoFix && htmlAnalysis.repairsApplied.length > 0 && htmlAnalysis.repairedHtml !== workingContent) {
        await ensurePreFixSnapshot();
        workingContent = htmlAnalysis.repairedHtml;
        if (file.isPublished && workingPublished !== null) {
          workingPublished = workingContent;
        }
        fileChanged = true;
        fileFixNotes.push(...htmlAnalysis.repairsApplied);
      }
    }

    // Check 5: CSS mixed content urls
    if (lowerPath.endsWith('.css')) {
      const cssHttpRegex = /url\(\s*(['"]?)(http:\/\/(?!(?:localhost|127\.0\.0\.1|0\.0\.0\.0)\b)[^'")]+)\1\s*\)/gi;
      const cssMatches = [...workingContent.matchAll(cssHttpRegex)];
      if (cssMatches.length > 0) {
        const finding: DiagnosticFinding = {
          id: `css_mixed:${website.id}:${file.path}`,
          category: 'mixed_content',
          severity: 'high',
          entityType: 'website',
          entityId: website.id,
          entityName: website.name,
          filePath: file.path,
          title: `Insecure HTTP url() in CSS (${cssMatches.length})`,
          description: 'CSS references external http:// assets which can fail to load over HTTPS.',
          autoFixable: true,
          fixed: false,
        };
        if (autoFix) {
          await ensurePreFixSnapshot();
          workingContent = workingContent.replace(cssHttpRegex, (_f, q, u) => {
            return `url(${q}${String(u).replace(/^http:\/\//i, 'https://')}${q})`;
          });
          if (file.isPublished && workingPublished !== null) {
            workingPublished = workingContent;
          }
          fileChanged = true;
          fileFixNotes.push(`Upgraded ${cssMatches.length} CSS http:// asset URL(s)`);
          finding.fixed = true;
          finding.fixSummary = 'Upgraded http:// CSS urls to https://.';
          fixesAppliedCount++;
        }
        findings.push(finding);
      }
    }

    // Check 6: Unsafe JS patterns (report only)
    if (lowerPath.endsWith('.js') || lowerPath.endsWith('.mjs') || lowerPath.endsWith('.ts')) {
      if (/\beval\s*\(/.test(workingContent)) {
        findings.push({
          id: `js_eval:${website.id}:${file.path}`,
          category: 'js_bug',
          severity: 'warning',
          entityType: 'website',
          entityId: website.id,
          entityName: website.name,
          filePath: file.path,
          title: `Unsafe eval() usage in ${file.path}`,
          description: 'Dynamic eval() poses XSS/CSP risks and should be refactored.',
          autoFixable: false,
          fixed: false,
        });
      }
    }

    if (fileChanged) {
      await db
        .update(websiteFiles)
        .set({
          content: workingContent,
          publishedContent: workingPublished,
          sizeBytes: Buffer.byteLength(workingContent, 'utf8'),
          updatedByProfileId: actorProfileId ?? file.updatedByProfileId,
          updatedAt: new Date(),
        })
        .where(eq(websiteFiles.id, file.id));

      modifiedPaths.push(file.path);

      if (fileFixNotes.length > 0) {
        await db.insert(websiteMaintenanceRecords).values({
          organizationId: website.organizationId,
          websiteId: website.id,
          title: `Auto-Heal repaired ${file.path}`,
          category: fileFixNotes.some((n) => n.toLowerCase().includes('secret'))
            ? 'security_patch'
            : 'update',
          notes: fileFixNotes.join('; '),
          durationMinutes: 1,
          performedByProfileId: actorProfileId ?? null,
        });
      }
    }
  }

  if (autoFix && !params.deferSourceSync && modifiedPaths.length > 0) {
    const updatedRows = await db
      .select({
        path: websiteFiles.path,
        name: websiteFiles.name,
        content: websiteFiles.content,
      })
      .from(websiteFiles)
      .where(and(eq(websiteFiles.websiteId, website.id), inArray(websiteFiles.path, modifiedPaths)));
    if (updatedRows.length > 0) {
      await syncWebsiteChangesToSource({
        organizationId: website.organizationId,
        websiteId: website.id,
        actorProfileId,
        commitMessage: `Auto-Heal repaired ${updatedRows.length} file(s) in ${website.name} via WebManager Pro`,
        upserts: updatedRows,
      });
    }
  }

  return {
    filesScanned: files.length,
    findings,
    backupCreated,
    fixesAppliedCount,
    modifiedPaths,
  };
}

async function runWorkspaceOperationalChecks(params: {
  organizationId: string;
  autoFix: boolean;
  actorProfileId?: string | null;
}): Promise<{ findings: DiagnosticFinding[]; fixesAppliedCount: number }> {
  const { organizationId, autoFix } = params;
  const now = new Date();
  const fifteenMinsAgo = new Date(now.getTime() - 15 * 60 * 1000);
  const fiveMinsAgo = new Date(now.getTime() - 5 * 60 * 1000);
  const sixtyMinsAgo = new Date(now.getTime() - 60 * 60 * 1000);

  const findings: DiagnosticFinding[] = [];
  let fixesAppliedCount = 0;

  // 1. Stuck deployments (> 15 mins in publishing/building)
  const orgSites = await db
    .select({ id: websites.id, name: websites.name, status: websites.status, lastUptimeStatus: websites.lastUptimeStatus })
    .from(websites)
    .where(eq(websites.organizationId, organizationId));

  const siteMap = new Map(orgSites.map((s) => [s.id, s]));
  const siteIds = orgSites.map((s) => s.id);

  if (siteIds.length > 0) {
    const stuckDeploys = await db
      .select()
      .from(deployments)
      .where(
        and(
          inArray(deployments.websiteId, siteIds),
          inArray(deployments.status, ['publishing', 'building']),
          lt(deployments.createdAt, fifteenMinsAgo)
        )
      );

    for (const dep of stuckDeploys) {
      const siteName = siteMap.get(dep.websiteId)?.name || 'Website';
      const finding: DiagnosticFinding = {
        id: `deploy_stuck:${dep.id}`,
        category: 'deployment_stuck',
        severity: 'high',
        entityType: 'deployment',
        entityId: dep.id,
        entityName: siteName,
        title: `Stuck deployment on ${siteName}`,
        description: `Deployment remained in "${dep.status}" state for over 15 minutes.`,
        autoFixable: true,
        fixed: false,
      };
      if (autoFix) {
        await db
          .update(deployments)
          .set({
            status: 'failed',
            errorMessage: 'Automatically closed by Auto-Heal after exceeding 15-minute build timeout.',
            logOutput: `${dep.logOutput || ''}\n[Auto-Heal ${now.toISOString()}] Timed out after 15m.`,
            completedAt: now,
          })
          .where(eq(deployments.id, dep.id));
        finding.fixed = true;
        finding.fixSummary = 'Marked timed-out deployment as failed so new deploys can run.';
        fixesAppliedCount++;
      }
      findings.push(finding);
    }
  }

  // 2. Stuck backups (> 15 mins in creating/verifying)
  const stuckBackups = await db
    .select()
    .from(websiteBackups)
    .where(
      and(
        eq(websiteBackups.organizationId, organizationId),
        inArray(websiteBackups.status, ['creating', 'verifying']),
        lt(websiteBackups.createdAt, fifteenMinsAgo)
      )
    );

  for (const bkp of stuckBackups) {
    const siteName = siteMap.get(bkp.websiteId)?.name || 'Website';
    const finding: DiagnosticFinding = {
      id: `backup_stuck:${bkp.id}`,
      category: 'backup_stuck',
      severity: 'warning',
      entityType: 'backup',
      entityId: bkp.id,
      entityName: siteName,
      title: `Stuck backup job on ${siteName}`,
      description: `Backup job remained in "${bkp.status}" for over 15 minutes.`,
      autoFixable: true,
      fixed: false,
    };
    if (autoFix) {
      await db
        .update(websiteBackups)
        .set({
          status: 'failed',
          errorMessage: 'Automatically closed by Auto-Heal after exceeding verification timeout.',
        })
        .where(eq(websiteBackups.id, bkp.id));
      finding.fixed = true;
      finding.fixSummary = 'Closed stalled backup job.';
      fixesAppliedCount++;
    }
    findings.push(finding);
  }

  // 3. Stale pending Paystack transactions (> 5 mins old)
  const stalePaystackTxs = await db
    .select()
    .from(paymentTransactions)
    .where(
      and(
        eq(paymentTransactions.organizationId, organizationId),
        eq(paymentTransactions.provider, 'paystack'),
        eq(paymentTransactions.status, 'pending'),
        lt(paymentTransactions.createdAt, fiveMinsAgo)
      )
    )
    .limit(10);

  for (const tx of stalePaystackTxs) {
    const finding: DiagnosticFinding = {
      id: `paystack_pending:${tx.id}`,
      category: 'payment_reconcile',
      severity: 'warning',
      entityType: 'payment',
      entityId: tx.id,
      entityName: tx.providerReference,
      title: `Pending Paystack payment (${tx.providerReference})`,
      description: 'Transaction has been pending for over 5 minutes without final status.',
      autoFixable: true,
      fixed: false,
    };
    if (autoFix) {
      try {
        const result = await verifyPaymentTransaction({
          provider: 'paystack',
          reference: tx.providerReference,
        });
        if (result.verified || result.status === 'failed') {
          finding.fixed = true;
          finding.fixSummary = `Reconciled Paystack status to "${result.status}".`;
          fixesAppliedCount++;
        }
      } catch {
        // Leave pending if Paystack API cannot verify yet or credentials unavailable
      }
    }
    findings.push(finding);
  }

  // 4. Expired security blocks still active
  const expiredBlocks = await db
    .select()
    .from(securityBlocks)
    .where(
      and(
        eq(securityBlocks.organizationId, organizationId),
        eq(securityBlocks.isActive, true),
        isNotNull(securityBlocks.expiresAt),
        lt(securityBlocks.expiresAt, now)
      )
    );

  if (expiredBlocks.length > 0) {
    const finding: DiagnosticFinding = {
      id: `sec_blocks_expired:${organizationId}`,
      category: 'security_block',
      severity: 'info',
      entityType: 'security_block',
      entityId: organizationId,
      entityName: 'Security Firewall',
      title: `${expiredBlocks.length} expired security block(s) awaiting cleanup`,
      description: 'Temporary IP/account blocks have passed their expiration timestamp.',
      autoFixable: true,
      fixed: false,
    };
    if (autoFix) {
      await db
        .update(securityBlocks)
        .set({ isActive: false, updatedAt: now })
        .where(
          inArray(
            securityBlocks.id,
            expiredBlocks.map((b) => b.id)
          )
        );
      finding.fixed = true;
      finding.fixSummary = `Deactivated ${expiredBlocks.length} expired security block(s).`;
      fixesAppliedCount++;
    }
    findings.push(finding);
  }

  // 5. Stale server heartbeats & resource alerts
  const orgServers = await db.select().from(servers).where(eq(servers.organizationId, organizationId));
  for (const srv of orgServers) {
    if (
      srv.status === 'online' &&
      srv.lastHeartbeatAt &&
      srv.lastHeartbeatAt.getTime() < fifteenMinsAgo.getTime()
    ) {
      const nextStatus = srv.lastHeartbeatAt.getTime() < sixtyMinsAgo.getTime() ? 'offline' : 'degraded';
      const finding: DiagnosticFinding = {
        id: `server_stale:${srv.id}`,
        category: 'server_health',
        severity: nextStatus === 'offline' ? 'critical' : 'high',
        entityType: 'server',
        entityId: srv.id,
        entityName: srv.name,
        title: `Server "${srv.name}" heartbeat overdue`,
        description: `Last heartbeat received at ${srv.lastHeartbeatAt.toISOString()}.`,
        autoFixable: true,
        fixed: false,
      };
      if (autoFix) {
        await db
          .update(servers)
          .set({ status: nextStatus, updatedAt: now })
          .where(eq(servers.id, srv.id));
        await createNotification({
          organizationId,
          type: 'system',
          severity: nextStatus === 'offline' ? 'critical' : 'warning',
          title: `Server ${srv.name} marked ${nextStatus}`,
          message: `Auto-Heal updated server ${srv.name} (${srv.ipAddress}) to ${nextStatus} due to missed heartbeats.`,
          linkPath: '/dashboard/servers',
        });
        finding.fixed = true;
        finding.fixSummary = `Updated server status to "${nextStatus}" and alerted workspace admins.`;
        fixesAppliedCount++;
      }
      findings.push(finding);
    }

    if (srv.cpuPercent >= 95 || srv.diskPercent >= 95 || srv.ramPercent >= 95) {
      findings.push({
        id: `server_resources:${srv.id}`,
        category: 'server_health',
        severity: 'high',
        entityType: 'server',
        entityId: srv.id,
        entityName: srv.name,
        title: `High resource saturation on ${srv.name}`,
        description: `CPU ${srv.cpuPercent}%, RAM ${srv.ramPercent}%, Disk ${srv.diskPercent}%.`,
        autoFixable: false,
        fixed: false,
      });
    }
  }

  // 6. Uptime & SSL alerts (report only so visible in Diagnostics Console)
  for (const site of orgSites) {
    if (site.lastUptimeStatus === 'down') {
      findings.push({
        id: `uptime_down:${site.id}`,
        category: 'uptime_ssl',
        severity: 'critical',
        entityType: 'website',
        entityId: site.id,
        entityName: site.name,
        title: `Website "${site.name}" reported DOWN on last uptime check`,
        description: 'Review Monitoring or Deployment status to restore availability.',
        autoFixable: false,
        fixed: false,
      });
    }
  }

  const orgDomains = await db.select().from(domains).where(eq(domains.organizationId, organizationId));
  for (const dom of orgDomains) {
    if (dom.sslStatus === 'expired' || dom.sslStatus === 'expiring') {
      findings.push({
        id: `ssl_warn:${dom.id}`,
        category: 'uptime_ssl',
        severity: dom.sslStatus === 'expired' ? 'critical' : 'warning',
        entityType: 'domain',
        entityId: dom.id,
        entityName: dom.hostname,
        title: `SSL certificate ${dom.sslStatus} on ${dom.hostname}`,
        description: 'Verify DNS & renew TLS certificate in Domains.',
        autoFixable: false,
        fixed: false,
      });
    }
  }

  return { findings, fixesAppliedCount };
}

export async function runWorkspaceAutoDiagnosticsAndRepair(params: {
  organizationId: string;
  autoFix: boolean;
  actorProfileId?: string | null;
}): Promise<DiagnosticRunSummary> {
  const { organizationId, autoFix, actorProfileId } = params;
  const orgSites = await db
    .select()
    .from(websites)
    .where(eq(websites.organizationId, organizationId));

  const allFindings: DiagnosticFinding[] = [];
  let totalFilesScanned = 0;
  let totalFixesApplied = 0;
  let backupsCreated = 0;

  for (const site of orgSites) {
    const siteResult = await scanAndFixWebsite({
      website: site,
      autoFix,
      actorProfileId,
    });
    totalFilesScanned += siteResult.filesScanned;
    totalFixesApplied += siteResult.fixesAppliedCount;
    if (siteResult.backupCreated) backupsCreated++;
    allFindings.push(...siteResult.findings);
  }

  const opsResult = await runWorkspaceOperationalChecks({
    organizationId,
    autoFix,
    actorProfileId,
  });
  allFindings.push(...opsResult.findings);
  totalFixesApplied += opsResult.fixesAppliedCount;

  if (autoFix) {
    await logActivity({
      organizationId,
      actorProfileId: actorProfileId ?? null,
      action: 'diagnostics.auto_fix_run',
      entityType: 'organization',
      entityId: organizationId,
      details: {
        websitesScanned: orgSites.length,
        filesScanned: totalFilesScanned,
        issuesFound: allFindings.length,
        issuesFixed: totalFixesApplied,
        backupsCreated,
      },
    });

    if (totalFixesApplied > 0) {
      await createNotification({
        organizationId,
        type: 'system',
        severity: 'success',
        title: `Auto-Heal fixed ${totalFixesApplied} issue${totalFixesApplied === 1 ? '' : 's'}`,
        message: `Scanned ${orgSites.length} website(s) (${totalFilesScanned} file(s)) and resolved ${totalFixesApplied} issue(s) with ${backupsCreated} safety backup(s).`,
        linkPath: '/dashboard/diagnostics',
      });
    }
  }

  return {
    organizationId,
    autoFixRequested: autoFix,
    aiPatchingAvailable: isAiPatchingConfigured(),
    scannedAt: new Date().toISOString(),
    websitesScanned: orgSites.length,
    filesScanned: totalFilesScanned,
    issuesFound: allFindings.length,
    issuesFixed: totalFixesApplied,
    backupsCreated,
    findings: allFindings,
  };
}

export async function runScheduledAutoDiagnostics() {
  const activeOrgs = await db
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.status, 'active'));

  let totalFixed = 0;
  for (const org of activeOrgs) {
    try {
      const res = await runWorkspaceAutoDiagnosticsAndRepair({
        organizationId: org.id,
        autoFix: true,
        actorProfileId: null,
      });
      totalFixed += res.issuesFixed;
    } catch (err) {
      console.warn(`Scheduled diagnostics tick failed for org ${org.id}:`, err);
    }
  }

  return { organizationsScanned: activeOrgs.length, totalFixed };
}

export async function resolveChangeRequestAutomatically(params: {
  requestId: string;
  organizationId: string;
  actorProfileId?: string | null;
  publishAfterFix?: boolean;
}): Promise<AutoFixChangeRequestResult> {
  const rows = await db
    .select({
      request: changeRequests,
      website: websites,
    })
    .from(changeRequests)
    .innerJoin(websites, eq(changeRequests.websiteId, websites.id))
    .where(
      and(
        eq(changeRequests.id, params.requestId),
        eq(websites.organizationId, params.organizationId)
      )
    )
    .limit(1);

  if (rows.length === 0) {
    throw new Error('Change request not found in this workspace.');
  }

  const { request, website } = rows[0];
  const publishAfterFix = params.publishAfterFix !== false;

  // Load lightweight file manifest + text files ONCE to keep execution sub-second
  const loadedFiles = await loadWebsiteDiagnosticFiles(website.id);

  // Always create a verified pre-fix backup snapshot first (from already loaded text files)
  const backupId = await createPreFixBackupSnapshot({
    organizationId: website.organizationId,
    websiteId: website.id,
    actorProfileId: params.actorProfileId,
    label: `cr-${request.id.slice(0, 8)}`,
    preloadedFiles: loadedFiles.textFiles,
  });

  // Step 1: Run deterministic scanner + auto-fixer
  const deterministicResult = await scanAndFixWebsite({
    website,
    autoFix: true,
    actorProfileId: params.actorProfileId,
    loadedFiles,
    skipBackupCreation: true,
    deferSourceSync: true,
  });

  const modifiedFiles = new Set<string>(deterministicResult.modifiedPaths);
  const deletedFiles = new Set<string>();
  let aiUsed = false;
  const aiConfigured = isAiPatchingConfigured();
  let aiSummary = '';

  // Step 2: Run Gemini code/content patcher if configured
  const ai = getGeminiClient();
  if (ai) {
    const currentFiles =
      deterministicResult.modifiedPaths.length > 0
        ? (await loadWebsiteDiagnosticFiles(website.id)).textFiles
        : loadedFiles.textFiles;

    const queryText = `${request.title} ${request.description}`.toLowerCase();
    const keywords = Array.from(
      new Set(
        queryText
          .split(/[^a-z0-9_.-]+/)
          .map((w) => w.trim())
          .filter((w) => w.length >= 3)
      )
    ).slice(0, 18);

    const scoredFiles = currentFiles
      .filter(
        (f) =>
          !isKnownBinaryExtension(f.path) &&
          !isDataUrlPayload(f.content) &&
          !isSensitiveSecretFilePath(f.path) &&
          Buffer.byteLength(f.content || '', 'utf8') <= MAX_TEXT_DIAGNOSTIC_BYTES
      )
      .map((f) => {
        const lowerPath = f.path.toLowerCase();
        const lowerBody = (f.content || '').toLowerCase();
        let score = 0;

        if (lowerPath === 'index.html' || lowerPath === 'src/app.tsx' || lowerPath === 'src/app.jsx') {
          score += 75;
        } else if (
          lowerPath === 'styles.css' ||
          lowerPath === 'style.css' ||
          lowerPath === 'main.js' ||
          lowerPath === 'app.js'
        ) {
          score += 45;
        } else if (!lowerPath.includes('/') && (lowerPath.endsWith('.html') || lowerPath.endsWith('.css'))) {
          score += 30;
        } else if (lowerPath.startsWith('src/pages/') || lowerPath.startsWith('src/components/')) {
          score += 25;
        }

        if (lowerPath.endsWith('.md') || lowerPath === '.gitignore' || lowerPath.endsWith('lock.json')) {
          score -= 60;
        }

        for (const kw of keywords) {
          if (lowerPath.includes(kw)) score += 120;
          if (lowerBody.includes(kw)) score += 25;
        }

        return { file: f, score };
      })
      .sort((a, b) => b.score - a.score);

    const editableTextFiles: Array<typeof websiteFiles.$inferSelect> = [];
    let promptChars = 0;
    const MAX_PROMPT_CHARS = 240_000;
    for (const item of scoredFiles) {
      if (editableTextFiles.length >= 12) break;
      const contentLen = (item.file.content || '').length;
      if (contentLen > 120_000 && editableTextFiles.length >= 2) continue;
      if (promptChars + contentLen > MAX_PROMPT_CHARS && editableTextFiles.length > 0) continue;
      editableTextFiles.push(item.file);
      promptChars += contentLen;
    }

    if (editableTextFiles.length > 0) {
      const filesContext = editableTextFiles
        .map((f) => `--- FILE: ${f.path} (${f.mimeType}) ---\n${f.content}\n`)
        .join('\n');

      const attachments = Array.isArray(request.attachmentsJson) ? request.attachmentsJson : [];
      const attachmentNote =
        attachments.length > 0
          ? `Attached Files (${attachments.length}): ${attachments.map((a) => `${a.name} (${a.mimeType})`).join(', ')}`
          : '';

      const promptText = [
        `Website Name: ${website.name}`,
        `Domain: ${website.domain || 'Managed hosted site'}`,
        `Change Request Title: ${request.title}`,
        `Priority: ${request.priority}`,
        attachmentNote,
        `Requested Changes / Bug Report:\n${request.description}`,
        '',
        `Repository Paths (${loadedFiles.allPaths.length} total): ${loadedFiles.allPaths.slice(0, 120).join(', ')}`,
        '',
        'Most Relevant Editable Files:',
        filesContext,
      ]
        .filter(Boolean)
        .join('\n');

      const contentParts: Array<
        string | { inlineData: { mimeType: string; data: string } }
      > = [promptText];

      for (const att of attachments.slice(0, 3)) {
        if (att.mimeType.startsWith('image/')) {
          const match = /^data:([^;]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(att.dataUrl || '');
          if (match) {
            contentParts.push({
              inlineData: {
                mimeType: match[1],
                data: match[2].replace(/\s+/g, ''),
              },
            });
          }
        }
      }

      try {
        aiUsed = true;
        const modelsToTry = [GEMINI_MODEL, 'gemini-3.1-flash-lite'];
        let response: Awaited<ReturnType<typeof ai.models.generateContent>> | null = null;
        let lastAiErr: unknown = null;

        for (let idx = 0; idx < modelsToTry.length; idx += 1) {
          const modelName = modelsToTry[idx];
          try {
            response = await ai.models.generateContent({
              model: modelName,
              contents: contentParts,
              config: {
                systemInstruction:
                  'You are a senior web engineer maintaining client websites in WebManager Pro. ' +
                  'Inspect the requested change or bug report (including any attached screenshots) and the provided website source files. ' +
                  'For existing files (especially large HTML files > 8KB), PREFER action="patch" with exact search-and-replace blocks inside "patches": [{ "find": "<exact existing snippet>", "replace": "<updated snippet>" }] so unchanged parts of the file stay untouched! ' +
                  'Use action="upsert" with full "content" only for small files (< 8KB) or brand new files, and action="delete" to remove an unwanted file. ' +
                  'Never invent fake API keys or secrets, never introduce eval(), and preserve the existing layout and classes. ' +
                  'Only set canFulfill=false if the request requires third-party credentials or external backend services not in these files.',
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    canFulfill: {
                      type: Type.BOOLEAN,
                      description: 'True if concrete file edits cleanly resolve the request.',
                    },
                    summary: {
                      type: Type.STRING,
                      description: 'Concise plain-English explanation of edits made or why manual review is needed.',
                    },
                    edits: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          path: { type: Type.STRING },
                          action: { type: Type.STRING, enum: ['patch', 'upsert', 'delete'] },
                          content: { type: Type.STRING },
                          patches: {
                            type: Type.ARRAY,
                            items: {
                              type: Type.OBJECT,
                              properties: {
                                find: { type: Type.STRING },
                                replace: { type: Type.STRING },
                              },
                              required: ['find', 'replace'],
                            },
                          },
                        },
                        required: ['path', 'action'],
                      },
                    },
                  },
                  required: ['canFulfill', 'summary', 'edits'],
                },
              },
            });
            break;
          } catch (modelErr) {
            lastAiErr = modelErr;
            console.warn(`AI model ${modelName} attempt failed:`, modelErr);
            if (idx < modelsToTry.length - 1) {
              await new Promise((r) => setTimeout(r, 800));
            }
          }
        }

        if (!response) {
          throw lastAiErr || new Error('AI code patching models temporarily unavailable.');
        }

        const rawJson = (response.text || '').trim();
        if (rawJson) {
          const parsed = JSON.parse(rawJson) as {
            canFulfill?: boolean;
            summary?: string;
            edits?: Array<{
              path?: string;
              action?: string;
              content?: string;
              patches?: Array<{ find?: string; replace?: string }>;
            }>;
          };
          aiSummary = typeof parsed.summary === 'string' ? parsed.summary.trim() : '';

          if (parsed.canFulfill && Array.isArray(parsed.edits) && parsed.edits.length > 0) {
            const siteHadPublished =
              loadedFiles.textFiles.some((f) => f.isPublished) || website.status === 'active';

            for (const edit of parsed.edits.slice(0, 10)) {
              const safePath = normalizeWebsitePath(edit.path || '');
              if (!safePath || !isAllowedWebFile(safePath) || isSensitiveSecretFilePath(safePath)) {
                continue;
              }

              const existingFile = currentFiles.find((f) => f.path === safePath);

              if (edit.action === 'delete') {
                if (existingFile && safePath !== 'index.html') {
                  await db.delete(websiteFiles).where(eq(websiteFiles.id, existingFile.id));
                  modifiedFiles.add(safePath);
                  deletedFiles.add(safePath);
                }
                continue;
              }

              let rawContent = '';
              if (edit.action === 'patch') {
                if (!existingFile || !Array.isArray(edit.patches) || edit.patches.length === 0) {
                  continue;
                }
                let patched = existingFile.content || '';
                let appliedPatches = 0;
                for (const patch of edit.patches) {
                  const findStr = typeof patch.find === 'string' ? patch.find : '';
                  const replaceStr = typeof patch.replace === 'string' ? patch.replace : '';
                  if (!findStr) continue;
                  if (patched.includes(findStr)) {
                    patched = patched.replace(findStr, replaceStr);
                    appliedPatches += 1;
                  } else {
                    const trimmedFind = findStr.trim();
                    if (trimmedFind && patched.includes(trimmedFind)) {
                      patched = patched.replace(trimmedFind, replaceStr.trim());
                      appliedPatches += 1;
                    }
                  }
                }
                if (appliedPatches === 0 || patched === (existingFile.content || '')) {
                  continue;
                }
                rawContent = patched;
              } else {
                rawContent = typeof edit.content === 'string' ? edit.content : '';
              }

              if (!rawContent || Buffer.byteLength(rawContent, 'utf8') > MAX_FILE_SIZE_BYTES) {
                continue;
              }

              const { redactedContent } = redactSecretsInText(rawContent, safePath);
              const sizeBytes = Buffer.byteLength(redactedContent, 'utf8');
              const shouldPublishFile = publishAfterFix && siteHadPublished;

              if (existingFile) {
                await db
                  .update(websiteFiles)
                  .set({
                    content: redactedContent,
                    sizeBytes,
                    isPublished: shouldPublishFile ? true : existingFile.isPublished,
                    publishedContent: shouldPublishFile
                      ? redactedContent
                      : undefined,
                    updatedByProfileId: params.actorProfileId ?? existingFile.updatedByProfileId,
                    updatedAt: new Date(),
                  })
                  .where(eq(websiteFiles.id, existingFile.id));
              } else {
                const fileName = safePath.split('/').pop() || safePath;
                await db.insert(websiteFiles).values({
                  websiteId: website.id,
                  path: safePath,
                  name: fileName,
                  isDirectory: false,
                  mimeType: inferMimeType(safePath),
                  content: redactedContent,
                  sizeBytes,
                  isPublished: shouldPublishFile,
                  publishedContent: shouldPublishFile ? redactedContent : null,
                  updatedByProfileId: params.actorProfileId ?? null,
                });
              }
              modifiedFiles.add(safePath);
            }
          }
        }
      } catch (aiErr) {
        console.warn('Gemini automated patch attempt failed:', aiErr);
        aiSummary =
          aiErr instanceof Error
            ? `Automated AI patch attempt failed (${aiErr.message}). Deterministic checks were still applied.`
            : 'Automated AI patch attempt failed; deterministic checks were still applied.';
      }
    }
  }

  const filesModifiedList = Array.from(modifiedFiles);
  const deletedList = Array.from(deletedFiles);
  const upsertedPaths = filesModifiedList.filter((p) => !deletedFiles.has(p));
  if (filesModifiedList.length > 0) {
    const upsertedRows =
      upsertedPaths.length > 0
        ? await db
            .select({
              path: websiteFiles.path,
              name: websiteFiles.name,
              content: websiteFiles.content,
            })
            .from(websiteFiles)
            .where(and(eq(websiteFiles.websiteId, website.id), inArray(websiteFiles.path, upsertedPaths)))
        : [];
    await syncWebsiteChangesToSource({
      organizationId: website.organizationId,
      websiteId: website.id,
      actorProfileId: params.actorProfileId,
      commitMessage: `Resolve change request "${request.title.slice(0, 60)}" via WebManager Pro`,
      upserts: upsertedRows,
      deletes: deletedList.map((p) => ({ pathOrPrefix: p, isDirectoryPrefix: false })),
    });
  }

  const appliedChanges = filesModifiedList.length > 0 || deterministicResult.fixesAppliedCount > 0;
  const nextStatus: 'resolved' | 'in_review' = appliedChanges ? 'resolved' : 'in_review';

  if (filesModifiedList.length > 0 && publishAfterFix) {
    await db
      .update(websites)
      .set({ lastPublishedAt: new Date(), updatedAt: new Date() })
      .where(eq(websites.id, website.id));
  }

  let finalSummary = '';
  if (appliedChanges) {
    const parts: string[] = [];
    if (deterministicResult.fixesAppliedCount > 0) {
      parts.push(
        `Applied ${deterministicResult.fixesAppliedCount} deterministic code/security fix(es).`
      );
    }
    if (aiSummary) {
      parts.push(aiSummary);
    } else if (filesModifiedList.length > 0) {
      parts.push(`Updated file(s): ${filesModifiedList.join(', ')}.`);
    }
    if (backupId) {
      parts.push('Verified pre-fix backup snapshot saved.');
    }
    finalSummary = parts.join(' ');
  } else if (!aiConfigured) {
    finalSummary =
      aiSummary ||
      'No deterministic HTML, mixed-content, or secret bugs were found, and GEMINI_API_KEY is not configured on the server for free-form code/content edits. Marked for manual review.';
  } else {
    finalSummary =
      aiSummary ||
      'Automated analyzer reviewed the request and flagged it for manual developer review.';
  }

  await db
    .update(changeRequests)
    .set({
      status: nextStatus,
      adminResponse: finalSummary.slice(0, 2000),
      updatedAt: new Date(),
    })
    .where(eq(changeRequests.id, request.id));

  if (appliedChanges) {
    await db.insert(websiteMaintenanceRecords).values({
      organizationId: website.organizationId,
      websiteId: website.id,
      title: `Auto-resolved request: ${request.title}`.slice(0, 160),
      category: 'content',
      notes: finalSummary.slice(0, 1500),
      durationMinutes: 2,
      performedByProfileId: params.actorProfileId ?? null,
    });
  }

  await logActivity({
    organizationId: website.organizationId,
    actorProfileId: params.actorProfileId ?? null,
    clientId: request.clientId,
    websiteId: website.id,
    action: appliedChanges ? 'change_request.auto_resolved' : 'change_request.auto_reviewed',
    entityType: 'change_request',
    entityId: request.id,
    details: {
      appliedChanges,
      aiUsed,
      aiConfigured,
      deterministicFixesApplied: deterministicResult.fixesAppliedCount,
      filesModified: filesModifiedList,
      backupId,
    },
  });

  await createNotification({
    organizationId: website.organizationId,
    clientId: request.clientId,
    type: 'system',
    severity: appliedChanges ? 'success' : 'info',
    title: appliedChanges
      ? `Auto-Fix resolved "${request.title}"`
      : `Change request "${request.title}" queued for review`,
    message: finalSummary,
    linkPath: '/dashboard/requests',
  });

  if (appliedChanges && request.clientId) {
    const [clientRow] = await db
      .select()
      .from(clients)
      .where(eq(clients.id, request.clientId))
      .limit(1);
    if (clientRow?.email) {
      await sendTransactionalEmail({
        to: clientRow.email,
        subject: `Resolved automatically: ${request.title}`,
        text: `Hello ${clientRow.fullName},\n\nYour change request "${request.title}" for ${website.name} has been automatically processed and resolved.\n\nSummary: ${finalSummary}`,
        html: `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a"><h2>Change Request Resolved</h2><p>Hello ${escapeHtml(clientRow.fullName)},</p><p>Your change request <strong>${escapeHtml(request.title)}</strong> for <strong>${escapeHtml(website.name)}</strong> has been resolved automatically.</p><p style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px">${escapeHtml(finalSummary)}</p></div>`,
      }).catch(() => {});
    }
  }

  return {
    requestId: request.id,
    websiteId: website.id,
    websiteName: website.name,
    status: nextStatus,
    appliedChanges,
    aiUsed,
    aiConfigured,
    deterministicFixesApplied: deterministicResult.fixesAppliedCount,
    filesModified: filesModifiedList,
    backupId,
    summary: finalSummary,
  };
}
