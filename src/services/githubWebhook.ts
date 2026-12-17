import crypto from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  githubConnections,
  websiteFiles,
  websiteRepositories,
  websites,
} from '../db/schema.ts';
import { decryptSecret } from '../lib/crypto.ts';
import { logActivity } from './audit.ts';
import {
  inferMimeType,
  isAllowedWebFile,
  isKnownBinaryExtension,
  MAX_FILE_SIZE_BYTES,
  normalizeWebsitePath,
} from './fileValidation.ts';
import {
  encodeGitHubRepoPath,
  getDecryptedGitHubToken,
  githubApiFetch,
} from './github.ts';
import { createNotification } from './notifications.ts';
import { isSensitiveSecretFilePath, redactSecretsInText } from './secretProtection.ts';
import { recordSecurityEvent } from './security.ts';
import { scanSingleFileForMalware } from './siteGuardian.ts';

export function sanitizeRepositoryRow<
  T extends {
    webhookSecretEncrypted?: string | null;
    webhookEnabled?: boolean;
    lastWebhookAt?: Date | string | null;
    lastWebhookStatus?: string | null;
  },
>(repo: T): Omit<T, 'webhookSecretEncrypted'> & { webhookConfigured: boolean } {
  const { webhookSecretEncrypted, ...rest } = repo;
  return {
    ...rest,
    webhookConfigured: Boolean(webhookSecretEncrypted),
  };
}

export function verifyGitHubWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string,
  secret: string
): boolean {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }
  const providedHex = signatureHeader.slice('sha256='.length).trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(providedHex)) {
    return false;
  }
  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex')
    .toLowerCase();

  const a = Buffer.from(providedHex, 'hex');
  const b = Buffer.from(expectedHex, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function isIgnoredWebhookPath(candidatePath: string): boolean {
  const lower = candidatePath.toLowerCase();
  return (
    lower.startsWith('.git/') ||
    lower.includes('/.git/') ||
    lower.startsWith('node_modules/') ||
    lower.includes('/node_modules/') ||
    lower.startsWith('__macosx/') ||
    lower.endsWith('/.ds_store') ||
    lower === '.ds_store' ||
    lower.endsWith('/thumbs.db')
  );
}

function isBinaryBuffer(fileName: string, bytes: Buffer): boolean {
  if (isKnownBinaryExtension(fileName)) return true;
  if (bytes.includes(0)) return true;
  const decoded = bytes.toString('utf8');
  return !Buffer.from(decoded, 'utf8').equals(bytes);
}

async function resolveWebhookGitHubToken(
  organizationId: string,
  preferredProfileId: string | null
): Promise<string | null> {
  if (preferredProfileId) {
    const preferred = await getDecryptedGitHubToken(organizationId, preferredProfileId);
    if (preferred?.token) return preferred.token;
  }
  const fallbackRows = await db
    .select()
    .from(githubConnections)
    .where(eq(githubConnections.organizationId, organizationId))
    .limit(1);
  if (fallbackRows.length === 0) return null;
  try {
    return decryptSecret(fallbackRows[0].encryptedAccessToken);
  } catch {
    return null;
  }
}

export interface IncomingWebhookResult {
  status: number;
  body: Record<string, unknown>;
}

export async function processIncomingGitHubWebhook(params: {
  websiteId: string;
  event: string;
  signatureHeader: string;
  rawBody: Buffer;
}): Promise<IncomingWebhookResult> {
  const { websiteId, event, signatureHeader, rawBody } = params;

  const [repo] = await db
    .select()
    .from(websiteRepositories)
    .where(eq(websiteRepositories.websiteId, websiteId))
    .limit(1);

  if (!repo || !repo.webhookEnabled || !repo.webhookSecretEncrypted) {
    return {
      status: 404,
      body: { error: 'GitHub webhook is not enabled for this website.' },
    };
  }

  let webhookSecret: string;
  try {
    webhookSecret = decryptSecret(repo.webhookSecretEncrypted);
  } catch {
    return { status: 500, body: { error: 'Webhook secret configuration is invalid.' } };
  }

  if (!verifyGitHubWebhookSignature(rawBody, signatureHeader, webhookSecret)) {
    return { status: 401, body: { error: 'Invalid X-Hub-Signature-256 webhook signature.' } };
  }

  if (event === 'ping') {
    await db
      .update(websiteRepositories)
      .set({
        lastWebhookAt: new Date(),
        lastWebhookStatus: 'ping_ok',
        updatedAt: new Date(),
      })
      .where(eq(websiteRepositories.id, repo.id));
    return { status: 200, body: { ok: true, pong: true } };
  }

  if (event !== 'push') {
    return { status: 200, body: { ok: true, ignored: true, reason: `Ignored event: ${event}` } };
  }

  let payload: {
    ref?: string;
    after?: string;
    deleted?: boolean;
    commits?: Array<{ added?: string[]; modified?: string[]; removed?: string[] }>;
    head_commit?: { id?: string; message?: string };
  };
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return { status: 400, body: { error: 'Invalid JSON webhook payload.' } };
  }

  const targetBranch = (repo.defaultBranch || 'main').trim();
  const pushedRef = String(payload.ref || '');
  if (pushedRef !== `refs/heads/${targetBranch}`) {
    return {
      status: 200,
      body: { ok: true, ignored: true, reason: `Push ref ${pushedRef} does not match ${targetBranch}.` },
    };
  }

  const afterSha = String(payload.after || payload.head_commit?.id || '').trim();
  if (afterSha && repo.lastCommitSha && afterSha === repo.lastCommitSha) {
    return {
      status: 200,
      body: { ok: true, ignored: true, reason: 'Commit already synced in WebManager Pro.' },
    };
  }

  const [site] = await db
    .select()
    .from(websites)
    .where(eq(websites.id, websiteId))
    .limit(1);
  if (!site) {
    return { status: 404, body: { error: 'Website not found.' } };
  }

  const upsertSet = new Set<string>();
  const removedSet = new Set<string>();
  for (const commit of payload.commits || []) {
    for (const p of [...(commit.added || []), ...(commit.modified || [])]) {
      const safe = normalizeWebsitePath(p);
      if (safe && !isIgnoredWebhookPath(safe)) {
        upsertSet.add(safe);
        removedSet.delete(safe);
      }
    }
    for (const p of commit.removed || []) {
      const safe = normalizeWebsitePath(p);
      if (safe && !isIgnoredWebhookPath(safe)) {
        removedSet.add(safe);
        upsertSet.delete(safe);
      }
    }
  }

  const token = await resolveWebhookGitHubToken(site.organizationId, repo.connectedByProfileId);
  if (!token) {
    await db
      .update(websiteRepositories)
      .set({
        lastWebhookAt: new Date(),
        lastWebhookStatus: 'error:no_github_token',
        updatedAt: new Date(),
      })
      .where(eq(websiteRepositories.id, repo.id));
    return {
      status: 200,
      body: { ok: false, error: 'No connected GitHub token available in workspace to fetch changed files.' },
    };
  }

  const ownerEnc = encodeURIComponent(repo.repoOwner);
  const nameEnc = encodeURIComponent(repo.repoName);
  const upsertPaths = Array.from(upsertSet).slice(0, 60);
  const removedPaths = Array.from(removedSet).slice(0, 100);

  let upsertedCount = 0;
  let deletedCount = 0;
  let skippedCount = 0;

  for (const safePath of upsertPaths) {
    const fileName = safePath.split('/').pop()!;
    if (!isAllowedWebFile(fileName)) {
      skippedCount += 1;
      continue;
    }
    if (site.hideSecrets && isSensitiveSecretFilePath(safePath)) {
      skippedCount += 1;
      continue;
    }

    try {
      const refQuery = afterSha ? `?ref=${encodeURIComponent(afterSha)}` : `?ref=${encodeURIComponent(targetBranch)}`;
      const fileData = await githubApiFetch<{
        type?: string;
        encoding?: string;
        content?: string;
        size?: number;
      }>(token, `/repos/${ownerEnc}/${nameEnc}/contents/${encodeGitHubRepoPath(safePath)}${refQuery}`, {
        signal: AbortSignal.timeout(15_000),
      });

      if (fileData.type !== 'file' || !fileData.content || fileData.encoding !== 'base64') {
        skippedCount += 1;
        continue;
      }
      const rawBase64 = fileData.content.replace(/\s+/g, '');
      const decodedBytes = Buffer.from(rawBase64, 'base64');
      if (decodedBytes.length > MAX_FILE_SIZE_BYTES) {
        skippedCount += 1;
        continue;
      }

      const mimeType = inferMimeType(fileName);
      const isBinary = isBinaryBuffer(fileName, decodedBytes);
      let finalContent = isBinary
        ? `data:${mimeType};base64,${rawBase64}`
        : decodedBytes.toString('utf8');
      if (!isBinary && site.hideSecrets) {
        finalContent = redactSecretsInText(finalContent).redactedContent;
      }

      if (site.guardianEnabled !== false) {
        const malCheck = scanSingleFileForMalware(safePath, finalContent);
        if (malCheck.blocked) {
          skippedCount += 1;
          await recordSecurityEvent({
            organizationId: site.organizationId,
            method: 'POST',
            path: `/api/webhooks/github/${site.id}`,
            feature: 'github',
            eventType: 'malware.webhook_blocked',
            severity: 'critical',
            actionTaken: 'blocked',
            reason: `Site Guardian blocked malicious file "${safePath}" from GitHub webhook push.`,
            details: { websiteId: site.id, path: safePath, findings: malCheck.findings.map((f) => f.title) },
          });
          continue;
        }
      }

      await db
        .insert(websiteFiles)
        .values({
          websiteId: site.id,
          path: safePath,
          name: fileName,
          isDirectory: false,
          mimeType,
          content: finalContent,
          sizeBytes: Buffer.byteLength(finalContent, 'utf8'),
          isPublished: false,
        })
        .onConflictDoUpdate({
          target: [websiteFiles.websiteId, websiteFiles.path],
          set: {
            content: finalContent,
            mimeType,
            sizeBytes: Buffer.byteLength(finalContent, 'utf8'),
            isPublished: false,
            updatedAt: new Date(),
          },
        });
      upsertedCount += 1;
    } catch {
      skippedCount += 1;
    }
  }

  if (removedPaths.length > 0) {
    const deleted = await db
      .delete(websiteFiles)
      .where(and(eq(websiteFiles.websiteId, site.id), inArray(websiteFiles.path, removedPaths)))
      .returning({ id: websiteFiles.id });
    deletedCount = deleted.length;
  }

  const now = new Date();
  await db
    .update(websiteRepositories)
    .set({
      lastCommitSha: afterSha || repo.lastCommitSha,
      lastSyncedAt: now,
      lastWebhookAt: now,
      lastWebhookStatus: `synced:+${upsertedCount}/-${deletedCount}`,
      updatedAt: now,
    })
    .where(eq(websiteRepositories.id, repo.id));

  await logActivity({
    organizationId: site.organizationId,
    websiteId: site.id,
    action: 'repository.webhook_synced',
    entityType: 'website_repository',
    entityId: repo.id,
    details: {
      repo: `${repo.repoOwner}/${repo.repoName}`,
      branch: targetBranch,
      commitSha: afterSha || null,
      upsertedCount,
      deletedCount,
      skippedCount,
    },
  }).catch(() => {});

  await createNotification({
    organizationId: site.organizationId,
    type: 'deployment',
    severity: 'info',
    title: `GitHub auto-pulled: ${site.name}`,
    message: `Incoming push on ${repo.repoOwner}/${repo.repoName}@${targetBranch} synced ${upsertedCount} updated and ${deletedCount} removed file(s).`,
    linkPath: `/websites/${site.id}`,
  }).catch(() => {});

  return {
    status: 200,
    body: {
      ok: true,
      synced: true,
      branch: targetBranch,
      commitSha: afterSha || null,
      upsertedCount,
      deletedCount,
      skippedCount,
    },
  };
}
