import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { deploymentConfigs, websiteRepositories, websites } from '../db/schema.ts';
import { logActivity } from './audit.ts';
import {
  isBinaryImageFile,
  isDataUrlPayload,
  isKnownBinaryExtension,
} from './fileValidation.ts';
import {
  applyGitHubSourceChanges,
  clearGitHubConnection,
  getDecryptedGitHubToken,
  GitHubApiError,
  isGitHubConfigured,
  parseGitHubRepoUrl,
  type GitHubSourceDeleteTarget,
} from './github.ts';
import { isSensitiveSecretFilePath, redactSecretsInText } from './secretProtection.ts';

export interface SourceSyncResult {
  attempted: boolean;
  status: 'synced' | 'unchanged' | 'skipped' | 'error';
  provider: 'github' | null;
  repoFullName?: string;
  branch?: string;
  commitSha?: string | null;
  changedCount?: number;
  skippedSecretFiles?: number;
  redactedSecretsCount?: number;
  message: string;
}

export interface SourceSyncUpsertInput {
  path: string;
  name: string;
  content: string;
}

export function decodeBinaryAssetBuffer(storedContent: string): Buffer | null {
  const trimmed = storedContent.trim();
  const dataUrlMatch = /^data:[^;]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed);
  if (dataUrlMatch) {
    return Buffer.from(dataUrlMatch[1].replace(/\s+/g, ''), 'base64');
  }
  if (/^[A-Za-z0-9+/=\r\n]+$/.test(trimmed) && trimmed.length > 0) {
    return Buffer.from(trimmed.replace(/\s+/g, ''), 'base64');
  }
  return null;
}

export function toGitHubBase64Content(fileName: string, storedContent: string): string {
  if (
    isDataUrlPayload(storedContent) ||
    isBinaryImageFile(fileName) ||
    isKnownBinaryExtension(fileName)
  ) {
    const buf = decodeBinaryAssetBuffer(storedContent);
    if (buf) return buf.toString('base64');
  }
  return Buffer.from(storedContent, 'utf8').toString('base64');
}

export async function syncWebsiteChangesToSource(params: {
  organizationId: string;
  websiteId: string;
  actorProfileId?: string | null;
  commitMessage: string;
  upserts?: SourceSyncUpsertInput[];
  deletes?: GitHubSourceDeleteTarget[];
  hideSecretsOverride?: boolean;
}): Promise<SourceSyncResult> {
  const { organizationId, websiteId, actorProfileId, commitMessage } = params;
  const rawUpserts = params.upserts ?? [];
  const rawDeletes = params.deletes ?? [];

  if (rawUpserts.length === 0 && rawDeletes.length === 0) {
    return {
      attempted: false,
      status: 'skipped',
      provider: null,
      message: 'No source file changes queued for external repository sync.',
    };
  }

  try {
    const [siteRow] = await db
      .select({
        id: websites.id,
        organizationId: websites.organizationId,
        repositoryUrl: websites.repositoryUrl,
        hideSecrets: websites.hideSecrets,
      })
      .from(websites)
      .where(eq(websites.id, websiteId))
      .limit(1);

    if (!siteRow || siteRow.organizationId !== organizationId) {
      return {
        attempted: false,
        status: 'skipped',
        provider: null,
        message: 'Website not found in active workspace.',
      };
    }

    const [repoRow] = await db
      .select()
      .from(websiteRepositories)
      .where(eq(websiteRepositories.websiteId, websiteId))
      .limit(1);

    const parsedFallback = !repoRow ? parseGitHubRepoUrl(siteRow.repositoryUrl) : null;

    if (!repoRow && !parsedFallback) {
      return {
        attempted: false,
        status: 'skipped',
        provider: null,
        message: 'Website does not have a linked external source repository.',
      };
    }

    const repoOwner = repoRow ? repoRow.repoOwner : parsedFallback!.repoOwner;
    const repoName = repoRow ? repoRow.repoName : parsedFallback!.repoName;
    const repoFullName = `${repoOwner}/${repoName}`;

    if (!isGitHubConfigured()) {
      return {
        attempted: false,
        status: 'skipped',
        provider: 'github',
        repoFullName,
        message: `Saved locally; GitHub OAuth is not configured on this server to push to ${repoFullName}.`,
      };
    }

    const [deployCfg] = await db
      .select({ branch: deploymentConfigs.branch })
      .from(deploymentConfigs)
      .where(eq(deploymentConfigs.websiteId, websiteId))
      .limit(1);

    const requestedBranch = (repoRow?.defaultBranch || deployCfg?.branch || 'main').trim() || 'main';

    let tokenConn = actorProfileId
      ? await getDecryptedGitHubToken(organizationId, actorProfileId)
      : null;
    let tokenOwnerProfileId = actorProfileId ?? null;

    if (!tokenConn && repoRow?.connectedByProfileId && repoRow.connectedByProfileId !== actorProfileId) {
      tokenConn = await getDecryptedGitHubToken(organizationId, repoRow.connectedByProfileId);
      tokenOwnerProfileId = repoRow.connectedByProfileId;
    }

    if (!tokenConn) {
      return {
        attempted: false,
        status: 'skipped',
        provider: 'github',
        repoFullName,
        branch: requestedBranch,
        message: `Saved locally. Connect GitHub in the GitHub tab to push changes back to ${repoFullName}.`,
      };
    }

    const hideSecretsEnabled =
      params.hideSecretsOverride !== undefined
        ? params.hideSecretsOverride
        : siteRow.hideSecrets !== false;

    let skippedSecretFiles = 0;
    let redactedSecretsCount = 0;
    const commitUpserts: Array<{ path: string; base64Content: string }> = [];

    for (const file of rawUpserts) {
      const cleanPath = file.path.replace(/^\/+/, '').trim();
      if (!cleanPath) continue;

      if (hideSecretsEnabled && isSensitiveSecretFilePath(cleanPath)) {
        skippedSecretFiles++;
        continue;
      }

      let safeContent = file.content;
      if (
        hideSecretsEnabled &&
        !isDataUrlPayload(safeContent) &&
        !isKnownBinaryExtension(file.name)
      ) {
        const redacted = redactSecretsInText(safeContent, cleanPath);
        safeContent = redacted.redactedContent;
        redactedSecretsCount += redacted.redactedCount;
      }

      commitUpserts.push({
        path: cleanPath,
        base64Content: toGitHubBase64Content(file.name, safeContent),
      });
    }

    const normalizedDeletes = rawDeletes
      .map((d) => ({
        pathOrPrefix: d.pathOrPrefix.replace(/^\/+/, '').replace(/\/+$/, '').trim(),
        isDirectoryPrefix: Boolean(d.isDirectoryPrefix),
      }))
      .filter((d) => Boolean(d.pathOrPrefix));

    if (commitUpserts.length === 0 && normalizedDeletes.length === 0) {
      return {
        attempted: false,
        status: 'skipped',
        provider: 'github',
        repoFullName,
        branch: requestedBranch,
        skippedSecretFiles,
        redactedSecretsCount,
        message:
          skippedSecretFiles > 0
            ? `Saved locally; Secret Protection skipped syncing ${skippedSecretFiles} secret file(s) to ${repoFullName}.`
            : `No publishable source changes queued for ${repoFullName}.`,
      };
    }

    try {
      const result = await applyGitHubSourceChanges({
        token: tokenConn.token,
        owner: repoOwner,
        repoName,
        requestedBranch,
        commitMessage,
        upserts: commitUpserts,
        deletes: normalizedDeletes,
      });

      if (repoRow) {
        await db
          .update(websiteRepositories)
          .set({
            defaultBranch: result.branch,
            ...(result.commitSha ? { lastCommitSha: result.commitSha } : {}),
            lastSyncedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(websiteRepositories.id, repoRow.id));
      } else {
        await db
          .insert(websiteRepositories)
          .values({
            websiteId,
            ownershipMode: 'client_owned',
            provider: 'github',
            repoOwner,
            repoName,
            defaultBranch: result.branch,
            lastCommitSha: result.commitSha || null,
            lastSyncedAt: new Date(),
            connectedByProfileId: tokenOwnerProfileId,
          })
          .onConflictDoNothing();
      }

      if (result.createdNewCommit) {
        await logActivity({
          organizationId,
          actorProfileId: actorProfileId ?? null,
          websiteId,
          action: 'github.source_synced',
          entityType: 'website',
          entityId: websiteId,
          details: {
            repo: repoFullName,
            branch: result.branch,
            commitSha: result.commitSha,
            changedCount: result.changedCount,
            skippedSecretFiles,
            redactedSecretsCount,
          },
        });
      }

      const secretSuffix =
        skippedSecretFiles > 0 || redactedSecretsCount > 0
          ? ` (Secret Protection skipped ${skippedSecretFiles} file(s), masked ${redactedSecretsCount} secret(s))`
          : '';

      if (!result.createdNewCommit) {
        return {
          attempted: true,
          status: 'unchanged',
          provider: 'github',
          repoFullName,
          branch: result.branch,
          commitSha: result.commitSha || null,
          changedCount: 0,
          skippedSecretFiles,
          redactedSecretsCount,
          message: `Source repo ${repoFullName}@${result.branch} already matches these files.${secretSuffix}`,
        };
      }

      return {
        attempted: true,
        status: 'synced',
        provider: 'github',
        repoFullName,
        branch: result.branch,
        commitSha: result.commitSha,
        changedCount: result.changedCount,
        skippedSecretFiles,
        redactedSecretsCount,
        message: `Synced ${result.changedCount} change(s) to ${repoFullName}@${result.branch} (${result.commitSha.slice(0, 7)}).${secretSuffix}`,
      };
    } catch (err) {
      if (err instanceof GitHubApiError && err.status === 401 && tokenOwnerProfileId) {
        await clearGitHubConnection(organizationId, tokenOwnerProfileId);
        return {
          attempted: true,
          status: 'error',
          provider: 'github',
          repoFullName,
          branch: requestedBranch,
          message: `Saved locally, but your GitHub session expired. Reconnect GitHub to sync to ${repoFullName}.`,
        };
      }
      const errMessage = err instanceof Error ? err.message : 'GitHub source sync failed.';
      return {
        attempted: true,
        status: 'error',
        provider: 'github',
        repoFullName,
        branch: requestedBranch,
        message: `Saved locally, but syncing to ${repoFullName} failed: ${errMessage}`,
      };
    }
  } catch (err) {
    console.warn('Source sync helper warning:', err);
    return {
      attempted: true,
      status: 'error',
      provider: null,
      message: 'Saved locally, but external source sync encountered an error.',
    };
  }
}
