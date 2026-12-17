import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { githubConnections } from '../db/schema.ts';
import { decryptSecret, encryptSecret, getOAuthStateSecret } from '../lib/crypto.ts';

const stateSecret = getOAuthStateSecret();

export function isGitHubConfigured(): boolean {
  return Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET);
}

export function getGitHubCallbackUrl(req?: {
  protocol?: string;
  get?: (name: string) => string | undefined;
}): string {
  const explicitCallback = (process.env.GITHUB_CALLBACK_URL || '').trim();
  if (explicitCallback) {
    return explicitCallback.replace(/\/$/, '');
  }
  const reqHost = req?.get?.('host')?.trim();
  if (reqHost) {
    const proto = req?.protocol || 'https';
    return `${proto}://${reqHost}/api/github/callback`;
  }
  const baseUrl = (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
  return `${baseUrl}/api/github/callback`;
}

export function sanitizeReturnToPath(raw: unknown): string {
  if (typeof raw !== 'string') return '/dashboard';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || /[\r\n]/.test(trimmed)) {
    return '/dashboard';
  }
  return trimmed;
}

export function createGitHubOAuthState(payload: {
  organizationId: string;
  profileId: string;
  scope: 'agency' | 'client';
  callbackUrl?: string;
  returnTo?: string;
}): string {
  const data = Buffer.from(
    JSON.stringify({
      ...payload,
      returnTo: sanitizeReturnToPath(payload.returnTo),
      exp: Math.floor(Date.now() / 1000) + 600,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', stateSecret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifyGitHubOAuthState(
  state: string
): {
  organizationId: string;
  profileId: string;
  scope: 'agency' | 'client';
  callbackUrl?: string;
  returnTo?: string;
} | null {
  const parts = state.split('.');
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  const expected = crypto.createHmac('sha256', stateSecret).update(data).digest('base64url');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export class GitHubApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
  }
}

export async function clearGitHubConnection(organizationId: string, profileId: string): Promise<void> {
  await db
    .delete(githubConnections)
    .where(
      and(
        eq(githubConnections.organizationId, organizationId),
        eq(githubConnections.profileId, profileId)
      )
    );
}

export async function getDecryptedGitHubToken(
  organizationId: string,
  profileId: string
): Promise<{ token: string; login: string; scope: string } | null> {
  const rows = await db
    .select()
    .from(githubConnections)
    .where(
      and(
        eq(githubConnections.organizationId, organizationId),
        eq(githubConnections.profileId, profileId)
      )
    );
  if (rows.length === 0) return null;
  const conn = rows[0];
  try {
    return {
      token: decryptSecret(conn.encryptedAccessToken),
      login: conn.githubLogin,
      scope: conn.scope,
    };
  } catch {
    await clearGitHubConnection(organizationId, profileId);
    return null;
  }
}

export async function saveGitHubConnection(params: {
  organizationId: string;
  profileId: string;
  scope: 'agency' | 'client';
  githubUserId: string;
  githubLogin: string;
  accessToken: string;
  tokenScope?: string;
}) {
  const encryptedAccessToken = encryptSecret(params.accessToken);
  const [saved] = await db
    .insert(githubConnections)
    .values({
      organizationId: params.organizationId,
      profileId: params.profileId,
      scope: params.scope,
      githubUserId: params.githubUserId,
      githubLogin: params.githubLogin,
      encryptedAccessToken,
      tokenScope: params.tokenScope ?? null,
    })
    .onConflictDoUpdate({
      target: [githubConnections.organizationId, githubConnections.profileId],
      set: {
        scope: params.scope,
        githubUserId: params.githubUserId,
        githubLogin: params.githubLogin,
        encryptedAccessToken,
        tokenScope: params.tokenScope ?? null,
        updatedAt: new Date(),
      },
    })
    .returning();
  return saved;
}

export async function githubApiFetch<T>(token: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'WebManager-Pro',
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new GitHubApiError(res.status, `GitHub API (${res.status}): ${errText}`);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export function encodeGitHubRepoPath(filePath: string): string {
  return filePath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

export async function resolveGitHubTargetBranch(
  token: string,
  owner: string,
  repoName: string,
  requestedBranch: string
): Promise<{ branch: string | undefined; isEmptyRepo: boolean; defaultBranch: string }> {
  const repoInfo = await githubApiFetch<{ default_branch?: string }>(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}`
  );
  const repoDefault = repoInfo.default_branch || 'main';
  const branches = await githubApiFetch<Array<{ name: string }>>(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/branches?per_page=100`
  );

  if (branches.length === 0) {
    return { branch: undefined, isEmptyRepo: true, defaultBranch: repoDefault };
  }

  const trimmed = requestedBranch.trim();
  const exact = branches.find((b) => b.name === trimmed);
  if (exact) {
    return { branch: exact.name, isEmptyRepo: false, defaultBranch: repoDefault };
  }

  const caseInsensitive = branches.find((b) => b.name.toLowerCase() === trimmed.toLowerCase());
  if (caseInsensitive) {
    return { branch: caseInsensitive.name, isEmptyRepo: false, defaultBranch: repoDefault };
  }

  if (trimmed.toLowerCase() === 'main' || trimmed.toLowerCase() === 'master') {
    const fallback = branches.find((b) => b.name === repoDefault);
    if (fallback) {
      return { branch: fallback.name, isEmptyRepo: false, defaultBranch: repoDefault };
    }
  }

  throw new GitHubApiError(
    400,
    `Branch "${trimmed}" was not found in ${owner}/${repoName}. Available branches: ${branches.map((b) => b.name).join(', ')}.`
  );
}

export interface GitHubSingleCommitFile {
  path: string;
  base64Content: string;
}

export interface GitHubSingleCommitResult {
  commitSha: string;
  branch: string;
  totalFiles: number;
  changedFiles: number;
  createdNewCommit: boolean;
}

function computeGitBlobSha1(base64Content: string): string {
  const rawBuf = Buffer.from(base64Content, 'base64');
  const header = Buffer.from(`blob ${rawBuf.length}\0`, 'utf8');
  return crypto.createHash('sha1').update(header).update(rawBuf).digest('hex');
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, idx: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx], idx);
    }
  }
  const workers = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, () => next());
  await Promise.all(workers);
  return results;
}

export async function pushFilesAsSingleCommit(params: {
  token: string;
  owner: string;
  repoName: string;
  requestedBranch: string;
  commitMessage: string;
  files: GitHubSingleCommitFile[];
}): Promise<GitHubSingleCommitResult> {
  const { token, owner, repoName, requestedBranch, commitMessage } = params;
  const ownerEnc = encodeURIComponent(owner);
  const nameEnc = encodeURIComponent(repoName);

  const dedupedMap = new Map<string, { path: string; base64Content: string; localSha: string }>();
  for (const file of params.files) {
    const cleanPath = file.path.replace(/^\/+/, '').trim();
    if (!cleanPath) continue;
    dedupedMap.set(cleanPath, {
      path: cleanPath,
      base64Content: file.base64Content,
      localSha: computeGitBlobSha1(file.base64Content),
    });
  }
  const normalizedFiles = Array.from(dedupedMap.values());
  if (normalizedFiles.length === 0) {
    throw new GitHubApiError(400, 'No valid files to commit to GitHub.');
  }

  const resolvedBranch = await resolveGitHubTargetBranch(token, owner, repoName, requestedBranch);

  if (resolvedBranch.isEmptyRepo || !resolvedBranch.branch) {
    const targetBranch = resolvedBranch.defaultBranch || 'main';
    if (normalizedFiles.length === 1) {
      const single = normalizedFiles[0];
      const encodedPath = encodeGitHubRepoPath(single.path);
      const putRes = await githubApiFetch<{ commit: { sha: string } }>(
        token,
        `/repos/${ownerEnc}/${nameEnc}/contents/${encodedPath}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            message: commitMessage,
            content: single.base64Content,
            branch: targetBranch,
          }),
        }
      );
      return {
        commitSha: putRes.commit.sha,
        branch: targetBranch,
        totalFiles: 1,
        changedFiles: 1,
        createdNewCommit: true,
      };
    }

    // Bootstrap empty repo so Git Data API works, then squash into a single orphan root commit
    await githubApiFetch(
      token,
      `/repos/${ownerEnc}/${nameEnc}/contents/.webmanager-init`,
      {
        method: 'PUT',
        body: JSON.stringify({
          message: 'Initialize repository',
          content: Buffer.from('init\n', 'utf8').toString('base64'),
          branch: targetBranch,
        }),
      }
    );

    const blobEntries = await runWithConcurrency(normalizedFiles, 6, async (file) => {
      const blob = await githubApiFetch<{ sha: string }>(
        token,
        `/repos/${ownerEnc}/${nameEnc}/git/blobs`,
        {
          method: 'POST',
          body: JSON.stringify({ content: file.base64Content, encoding: 'base64' }),
        }
      );
      return { path: file.path, mode: '100644' as const, type: 'blob' as const, sha: blob.sha };
    });

    const treeRes = await githubApiFetch<{ sha: string }>(
      token,
      `/repos/${ownerEnc}/${nameEnc}/git/trees`,
      {
        method: 'POST',
        body: JSON.stringify({ tree: blobEntries }),
      }
    );

    const commitRes = await githubApiFetch<{ sha: string }>(
      token,
      `/repos/${ownerEnc}/${nameEnc}/git/commits`,
      {
        method: 'POST',
        body: JSON.stringify({
          message: commitMessage,
          tree: treeRes.sha,
          parents: [],
        }),
      }
    );

    await githubApiFetch(
      token,
      `/repos/${ownerEnc}/${nameEnc}/git/refs/heads/${encodeURIComponent(targetBranch)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ sha: commitRes.sha, force: true }),
      }
    );

    return {
      commitSha: commitRes.sha,
      branch: targetBranch,
      totalFiles: normalizedFiles.length,
      changedFiles: normalizedFiles.length,
      createdNewCommit: true,
    };
  }

  const targetBranch = resolvedBranch.branch;
  const refData = await githubApiFetch<{ object: { sha: string } }>(
    token,
    `/repos/${ownerEnc}/${nameEnc}/git/ref/heads/${encodeURIComponent(targetBranch)}`
  );
  const headCommitSha = refData.object.sha;

  const headCommit = await githubApiFetch<{ tree: { sha: string } }>(
    token,
    `/repos/${ownerEnc}/${nameEnc}/git/commits/${headCommitSha}`
  );
  const baseTreeSha = headCommit.tree.sha;

  const existingBlobMap = new Map<string, string>();
  try {
    const existingTree = await githubApiFetch<{
      tree?: Array<{ path?: string; type?: string; mode?: string; sha?: string }>;
    }>(token, `/repos/${ownerEnc}/${nameEnc}/git/trees/${baseTreeSha}?recursive=1`);
    for (const item of existingTree.tree || []) {
      if (item.path && item.type === 'blob' && item.mode === '100644' && item.sha) {
        existingBlobMap.set(item.path, item.sha);
      }
    }
  } catch {
    // Proceed without diff optimization if recursive tree lookup fails
  }

  const changedFiles = normalizedFiles.filter(
    (file) => existingBlobMap.get(file.path) !== file.localSha
  );

  if (changedFiles.length === 0) {
    return {
      commitSha: headCommitSha,
      branch: targetBranch,
      totalFiles: normalizedFiles.length,
      changedFiles: 0,
      createdNewCommit: false,
    };
  }

  const treeEntries = await runWithConcurrency(changedFiles, 6, async (file) => {
    const blob = await githubApiFetch<{ sha: string }>(
      token,
      `/repos/${ownerEnc}/${nameEnc}/git/blobs`,
      {
        method: 'POST',
        body: JSON.stringify({ content: file.base64Content, encoding: 'base64' }),
      }
    );
    return { path: file.path, mode: '100644' as const, type: 'blob' as const, sha: blob.sha };
  });

  const newTree = await githubApiFetch<{ sha: string }>(
    token,
    `/repos/${ownerEnc}/${nameEnc}/git/trees`,
    {
      method: 'POST',
      body: JSON.stringify({ base_tree: baseTreeSha, tree: treeEntries }),
    }
  );

  const newCommit = await githubApiFetch<{ sha: string }>(
    token,
    `/repos/${ownerEnc}/${nameEnc}/git/commits`,
    {
      method: 'POST',
      body: JSON.stringify({
        message: commitMessage,
        tree: newTree.sha,
        parents: [headCommitSha],
      }),
    }
  );

  await githubApiFetch(
    token,
    `/repos/${ownerEnc}/${nameEnc}/git/refs/heads/${encodeURIComponent(targetBranch)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ sha: newCommit.sha, force: false }),
    }
  );

  return {
    commitSha: newCommit.sha,
    branch: targetBranch,
    totalFiles: normalizedFiles.length,
    changedFiles: changedFiles.length,
    createdNewCommit: true,
  };
}

export function parseGitHubRepoUrl(
  rawUrl: string | null | undefined
): { repoOwner: string; repoName: string } | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const candidate = /^https?:\/\//i.test(rawUrl.trim())
      ? rawUrl.trim()
      : `https://${rawUrl.trim()}`;
    const parsed = new URL(candidate);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'github.com' && host !== 'www.github.com') return null;
    const parts = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
    if (parts.length < 2) return null;
    const repoOwner = parts[0].trim();
    const repoName = parts[1].trim().replace(/\.git$/i, '');
    const idRegex = /^[a-zA-Z0-9._-]+$/;
    if (
      !repoOwner ||
      !repoName ||
      repoOwner.includes('..') ||
      repoName.includes('..') ||
      !idRegex.test(repoOwner) ||
      !idRegex.test(repoName)
    ) {
      return null;
    }
    return { repoOwner, repoName };
  } catch {
    return null;
  }
}

export interface GitHubSourceDeleteTarget {
  pathOrPrefix: string;
  isDirectoryPrefix?: boolean;
}

export interface GitHubSourceChangesResult {
  commitSha: string;
  branch: string;
  changedCount: number;
  createdNewCommit: boolean;
}

export async function applyGitHubSourceChanges(params: {
  token: string;
  owner: string;
  repoName: string;
  requestedBranch: string;
  commitMessage: string;
  upserts?: GitHubSingleCommitFile[];
  deletes?: GitHubSourceDeleteTarget[];
}): Promise<GitHubSourceChangesResult> {
  const { token, owner, repoName, requestedBranch, commitMessage } = params;
  const ownerEnc = encodeURIComponent(owner);
  const nameEnc = encodeURIComponent(repoName);

  const upsertMap = new Map<string, { path: string; base64Content: string; localSha: string }>();
  for (const file of params.upserts || []) {
    const cleanPath = file.path.replace(/^\/+/, '').trim();
    if (!cleanPath) continue;
    upsertMap.set(cleanPath, {
      path: cleanPath,
      base64Content: file.base64Content,
      localSha: computeGitBlobSha1(file.base64Content),
    });
  }
  const normalizedUpserts = Array.from(upsertMap.values());
  const normalizedDeletes = (params.deletes || [])
    .map((d) => ({
      pathOrPrefix: d.pathOrPrefix.replace(/^\/+/, '').replace(/\/+$/, '').trim(),
      isDirectoryPrefix: Boolean(d.isDirectoryPrefix),
    }))
    .filter((d) => Boolean(d.pathOrPrefix));

  if (normalizedUpserts.length === 0 && normalizedDeletes.length === 0) {
    throw new GitHubApiError(400, 'No valid source changes specified.');
  }

  const resolvedBranch = await resolveGitHubTargetBranch(token, owner, repoName, requestedBranch);

  if (resolvedBranch.isEmptyRepo || !resolvedBranch.branch) {
    if (normalizedUpserts.length === 0) {
      return {
        commitSha: '',
        branch: resolvedBranch.defaultBranch || 'main',
        changedCount: 0,
        createdNewCommit: false,
      };
    }
    const pushed = await pushFilesAsSingleCommit({
      token,
      owner,
      repoName,
      requestedBranch,
      commitMessage,
      files: normalizedUpserts.map((u) => ({ path: u.path, base64Content: u.base64Content })),
    });
    return {
      commitSha: pushed.commitSha,
      branch: pushed.branch,
      changedCount: pushed.changedFiles,
      createdNewCommit: pushed.createdNewCommit,
    };
  }

  const targetBranch = resolvedBranch.branch;
  const refData = await githubApiFetch<{ object: { sha: string } }>(
    token,
    `/repos/${ownerEnc}/${nameEnc}/git/ref/heads/${encodeURIComponent(targetBranch)}`
  );
  const headCommitSha = refData.object.sha;

  const headCommit = await githubApiFetch<{ tree: { sha: string } }>(
    token,
    `/repos/${ownerEnc}/${nameEnc}/git/commits/${headCommitSha}`
  );
  const baseTreeSha = headCommit.tree.sha;

  const existingBlobMap = new Map<string, string>();
  try {
    const existingTree = await githubApiFetch<{
      tree?: Array<{ path?: string; type?: string; mode?: string; sha?: string }>;
    }>(token, `/repos/${ownerEnc}/${nameEnc}/git/trees/${baseTreeSha}?recursive=1`);
    for (const item of existingTree.tree || []) {
      if (item.path && item.type === 'blob' && item.sha) {
        existingBlobMap.set(item.path, item.sha);
      }
    }
  } catch {
    // If tree lookup fails and only upserts exist, still proceed with upserts
  }

  const changedUpserts = normalizedUpserts.filter(
    (file) => existingBlobMap.get(file.path) !== file.localSha
  );

  const pathsToDelete = new Set<string>();
  for (const del of normalizedDeletes) {
    if (del.isDirectoryPrefix) {
      const prefix = `${del.pathOrPrefix}/`;
      for (const existingPath of existingBlobMap.keys()) {
        if (
          (existingPath === del.pathOrPrefix || existingPath.startsWith(prefix)) &&
          !upsertMap.has(existingPath)
        ) {
          pathsToDelete.add(existingPath);
        }
      }
    } else if (existingBlobMap.has(del.pathOrPrefix) && !upsertMap.has(del.pathOrPrefix)) {
      pathsToDelete.add(del.pathOrPrefix);
    }
  }

  if (changedUpserts.length === 0 && pathsToDelete.size === 0) {
    return {
      commitSha: headCommitSha,
      branch: targetBranch,
      changedCount: 0,
      createdNewCommit: false,
    };
  }

  const uploadedEntries: Array<{ path: string; mode: '100644'; type: 'blob'; sha: string | null }> =
    await runWithConcurrency(changedUpserts, 6, async (file) => {
      const blob = await githubApiFetch<{ sha: string }>(
        token,
        `/repos/${ownerEnc}/${nameEnc}/git/blobs`,
        {
          method: 'POST',
          body: JSON.stringify({ content: file.base64Content, encoding: 'base64' }),
        }
      );
      return { path: file.path, mode: '100644' as const, type: 'blob' as const, sha: blob.sha };
    });

  for (const delPath of pathsToDelete) {
    uploadedEntries.push({
      path: delPath,
      mode: '100644',
      type: 'blob',
      sha: null,
    });
  }

  const newTree = await githubApiFetch<{ sha: string }>(
    token,
    `/repos/${ownerEnc}/${nameEnc}/git/trees`,
    {
      method: 'POST',
      body: JSON.stringify({ base_tree: baseTreeSha, tree: uploadedEntries }),
    }
  );

  const newCommit = await githubApiFetch<{ sha: string }>(
    token,
    `/repos/${ownerEnc}/${nameEnc}/git/commits`,
    {
      method: 'POST',
      body: JSON.stringify({
        message: commitMessage,
        tree: newTree.sha,
        parents: [headCommitSha],
      }),
    }
  );

  await githubApiFetch(
    token,
    `/repos/${ownerEnc}/${nameEnc}/git/refs/heads/${encodeURIComponent(targetBranch)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ sha: newCommit.sha, force: false }),
    }
  );

  return {
    commitSha: newCommit.sha,
    branch: targetBranch,
    changedCount: uploadedEntries.length,
    createdNewCommit: true,
  };
}

