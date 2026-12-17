import type { NextFunction, Request, Response } from 'express';
import { and, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { profiles, securityBlocks, securityEvents } from '../db/schema.ts';

export type SecuritySeverity = 'low' | 'medium' | 'high' | 'critical';
export type SecurityAction = 'logged' | 'throttled' | 'blocked';
export type BlockType = 'ip' | 'profile' | 'email';

interface CachedBlock {
  id: string;
  organizationId: string | null;
  blockType: BlockType;
  targetValue: string;
  reason: string;
  severity: string;
  expiresAt: Date | null;
}

const BLOCK_CACHE_TTL_MS = 10_000;
let cachedBlocks: CachedBlock[] = [];
let cachedBlocksLoadedAt = 0;
let loadingBlocksPromise: Promise<CachedBlock[]> | null = null;

// Sliding window rate-limit & suspicion strike buckets (pruned periodically)
const rateWindows = new Map<string, number[]>();
const strikeWindows = new Map<string, number[]>();

const RATE_CLEANUP_INTERVAL = setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [key, timestamps] of rateWindows.entries()) {
    const fresh = timestamps.filter((ts) => ts > cutoff);
    if (fresh.length === 0) rateWindows.delete(key);
    else rateWindows.set(key, fresh);
  }
  for (const [key, timestamps] of strikeWindows.entries()) {
    const fresh = timestamps.filter((ts) => ts > cutoff);
    if (fresh.length === 0) strikeWindows.delete(key);
    else strikeWindows.set(key, fresh);
  }
}, 5 * 60 * 1000);
RATE_CLEANUP_INTERVAL.unref();

export const UUID_PARAM_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PARAM_REGEX.test(value.trim());
}

export function isValidGitHubIdentifier(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') return false;
  return /^[A-Za-z0-9_.-]{1,100}$/.test(trimmed);
}

export function isValidGitBranch(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 120) return false;
  if (trimmed.includes('..') || trimmed.startsWith('/') || trimmed.endsWith('/')) return false;
  return /^[A-Za-z0-9._/-]+$/.test(trimmed);
}

const DANGEROUS_EXECUTABLE_EXTENSIONS = new Set([
  '.exe',
  '.dll',
  '.bat',
  '.cmd',
  '.com',
  '.msi',
  '.vbs',
  '.vbe',
  '.ps1',
  '.psm1',
  '.scr',
  '.hta',
  '.pif',
  '.cpl',
  '.jar',
  '.apk',
  '.dmg',
  '.iso',
]);

export function isDangerousExecutableFilename(filename: string): boolean {
  const lower = filename.toLowerCase().trim();
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx === -1) return false;
  return DANGEROUS_EXECUTABLE_EXTENSIONS.has(lower.slice(dotIdx));
}

export function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  let rawIp = '';
  if (typeof forwarded === 'string' && forwarded.trim()) {
    rawIp = forwarded.split(',')[0].trim();
  } else if (Array.isArray(forwarded) && forwarded.length > 0) {
    rawIp = String(forwarded[0]).split(',')[0].trim();
  } else {
    rawIp = req.ip || req.socket?.remoteAddress || 'unknown';
  }
  if (rawIp.startsWith('::ffff:')) {
    rawIp = rawIp.slice('::ffff:'.length);
  }
  return rawIp.slice(0, 80) || 'unknown';
}

export function classifyFeature(rawPath: string): string {
  const path = rawPath.toLowerCase();
  if (path.startsWith('/api/auth')) return 'auth';
  if (path.startsWith('/api/security')) return 'security';
  if (path.startsWith('/api/github') || path.includes('/repository')) return 'github';
  if (path.includes('/files')) return 'files';
  if (path.includes('/deployments') || path.includes('/publish') || path.includes('/verify-domain')) {
    return 'deployments';
  }
  if (path.includes('/uptime')) return 'uptime';
  if (path.startsWith('/api/invoices') || path.includes('/invoices')) return 'billing';
  if (path.startsWith('/api/clients')) return 'clients';
  if (path.startsWith('/api/websites')) return 'websites';
  if (path.startsWith('/api/staff') || path.startsWith('/api/invitations')) return 'staff';
  if (path.startsWith('/api/change-requests')) return 'requests';
  if (path.startsWith('/api/public')) return 'public';
  if (path.startsWith('/sites/')) return 'hosted_sites';
  if (path.startsWith('/api/email') || path.startsWith('/api/organization')) return 'settings';
  return 'system';
}

export function invalidateBlockCache(): void {
  cachedBlocksLoadedAt = 0;
}

async function getActiveBlocks(): Promise<CachedBlock[]> {
  const now = Date.now();
  if (now - cachedBlocksLoadedAt < BLOCK_CACHE_TTL_MS) {
    return cachedBlocks;
  }
  if (loadingBlocksPromise) {
    return loadingBlocksPromise;
  }
  loadingBlocksPromise = (async () => {
    try {
      const nowDate = new Date();
      const rows = await db
        .select({
          id: securityBlocks.id,
          organizationId: securityBlocks.organizationId,
          blockType: securityBlocks.blockType,
          targetValue: securityBlocks.targetValue,
          reason: securityBlocks.reason,
          severity: securityBlocks.severity,
          expiresAt: securityBlocks.expiresAt,
        })
        .from(securityBlocks)
        .where(
          and(
            eq(securityBlocks.isActive, true),
            or(isNull(securityBlocks.expiresAt), gt(securityBlocks.expiresAt, nowDate))
          )
        );
      cachedBlocks = rows.map((r) => ({
        ...r,
        blockType: r.blockType as BlockType,
      }));
      cachedBlocksLoadedAt = Date.now();
      return cachedBlocks;
    } catch {
      return cachedBlocks;
    } finally {
      loadingBlocksPromise = null;
    }
  })();
  return loadingBlocksPromise;
}

export async function findActiveBlock(
  blockType: BlockType,
  targetValue: string
): Promise<CachedBlock | null> {
  if (!targetValue || targetValue === 'unknown') return null;
  const normalized = targetValue.trim().toLowerCase();
  const blocks = await getActiveBlocks();
  const now = Date.now();
  for (const b of blocks) {
    if (b.blockType !== blockType) continue;
    if (b.expiresAt && b.expiresAt.getTime() <= now) continue;
    if (b.targetValue.trim().toLowerCase() === normalized) {
      return b;
    }
  }
  return null;
}

function recordBlockHitNonBlocking(blockId: string): void {
  db.update(securityBlocks)
    .set({
      hitCount: sql`${securityBlocks.hitCount} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(securityBlocks.id, blockId))
    .catch(() => {});
}

export async function recordSecurityEvent(params: {
  organizationId?: string | null;
  actorProfileId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  method?: string;
  path?: string;
  feature?: string;
  eventType: string;
  severity?: SecuritySeverity;
  actionTaken?: SecurityAction;
  reason: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  try {
    await db.insert(securityEvents).values({
      organizationId: params.organizationId ?? null,
      actorProfileId: params.actorProfileId ?? null,
      ipAddress: params.ipAddress ?? null,
      userAgent: params.userAgent ? params.userAgent.slice(0, 300) : null,
      method: (params.method || 'GET').slice(0, 12),
      path: (params.path || '/').slice(0, 300),
      feature: params.feature || classifyFeature(params.path || '/'),
      eventType: params.eventType,
      severity: params.severity || 'medium',
      actionTaken: params.actionTaken || 'logged',
      reason: params.reason.slice(0, 500),
      detailsJson: params.details ?? {},
    });
  } catch (err) {
    console.error('Failed to persist security event:', err);
  }
}

export async function createOrExtendBlock(params: {
  organizationId?: string | null;
  blockType: BlockType;
  targetValue: string;
  reason: string;
  severity?: SecuritySeverity;
  autoBlocked?: boolean;
  durationMinutes?: number | null; // null = permanent
  createdByProfileId?: string | null;
}): Promise<typeof securityBlocks.$inferSelect> {
  const normalizedTarget = params.targetValue.trim().toLowerCase();
  const expiresAt =
    typeof params.durationMinutes === 'number' && params.durationMinutes > 0
      ? new Date(Date.now() + params.durationMinutes * 60 * 1000)
      : null;

  const existing = await db
    .select()
    .from(securityBlocks)
    .where(
      and(
        eq(securityBlocks.blockType, params.blockType),
        eq(securityBlocks.targetValue, normalizedTarget),
        eq(securityBlocks.isActive, true)
      )
    )
    .limit(1);

  if (existing.length > 0) {
    const [updated] = await db
      .update(securityBlocks)
      .set({
        reason: params.reason.slice(0, 400),
        severity: params.severity || existing[0].severity,
        expiresAt,
        updatedAt: new Date(),
      })
      .where(eq(securityBlocks.id, existing[0].id))
      .returning();
    invalidateBlockCache();
    return updated;
  }

  const [created] = await db
    .insert(securityBlocks)
    .values({
      organizationId: params.organizationId ?? null,
      blockType: params.blockType,
      targetValue: normalizedTarget,
      reason: params.reason.slice(0, 400),
      severity: params.severity || 'high',
      isActive: true,
      autoBlocked: params.autoBlocked ?? true,
      expiresAt,
      createdByProfileId: params.createdByProfileId ?? null,
    })
    .returning();

  invalidateBlockCache();
  return created;
}

export async function liftSecurityBlock(blockId: string, organizationId?: string): Promise<boolean> {
  const condition = organizationId
    ? and(
        eq(securityBlocks.id, blockId),
        or(eq(securityBlocks.organizationId, organizationId), isNull(securityBlocks.organizationId))
      )
    : eq(securityBlocks.id, blockId);

  const updated = await db
    .update(securityBlocks)
    .set({ isActive: false, updatedAt: new Date() })
    .where(condition)
    .returning();
  invalidateBlockCache();
  return updated.length > 0;
}

function recordSlidingWindowHit(key: string, windowMs: number): number {
  const now = Date.now();
  const cutoff = now - windowMs;
  const list = (rateWindows.get(key) || []).filter((ts) => ts > cutoff);
  list.push(now);
  rateWindows.set(key, list);
  return list.length;
}

async function addSuspicionStrike(params: {
  key: string;
  windowMs: number;
  threshold: number;
  blockDurationMinutes: number;
  blockType: BlockType;
  targetValue: string;
  organizationId?: string | null;
  actorProfileId?: string | null;
  reason: string;
  req?: Request;
  eventType: string;
  severity?: SecuritySeverity;
}): Promise<boolean> {
  const now = Date.now();
  const cutoff = now - params.windowMs;
  const list = (strikeWindows.get(params.key) || []).filter((ts) => ts > cutoff);
  list.push(now);
  strikeWindows.set(params.key, list);

  if (list.length >= params.threshold && params.targetValue && params.targetValue !== 'unknown') {
    await createOrExtendBlock({
      organizationId: params.organizationId ?? null,
      blockType: params.blockType,
      targetValue: params.targetValue,
      reason: params.reason,
      severity: params.severity || 'high',
      autoBlocked: true,
      durationMinutes: params.blockDurationMinutes,
    });
    await recordSecurityEvent({
      organizationId: params.organizationId ?? null,
      actorProfileId: params.actorProfileId ?? null,
      ipAddress: params.req ? getClientIp(params.req) : params.blockType === 'ip' ? params.targetValue : null,
      userAgent: params.req?.headers['user-agent'] || null,
      method: params.req?.method || 'POST',
      path: params.req?.originalUrl || '/',
      eventType: params.eventType,
      severity: params.severity || 'critical',
      actionTaken: 'blocked',
      reason: `Auto-blocked ${params.blockType} (${params.targetValue}): ${params.reason}`,
      details: {
        strikes: list.length,
        durationMinutes: params.blockDurationMinutes,
      },
    });
    strikeWindows.delete(params.key);
    return true;
  }
  return false;
}

const SCANNER_PATH_REGEX =
  /^\/(?:\.env(?:\.|$)|\.git(?:\/|$)|\.aws(?:\/|$)|\.htaccess|wp-login\.php|wp-admin(?:\/|$)|wp-content(?:\/|$)|xmlrpc\.php|phpmyadmin(?:\/|$)|pma(?:\/|$)|cgi-bin(?:\/|$)|actuator(?:\/|$)|vendor\/phpunit|server-status|boaform|etc\/passwd)/i;

const TRAVERSAL_URL_REGEX =
  /(?:\.\.[/\\]|%2e%2e(?:%2f|%5c|\/|\\)|%252e%252e|\x00|%00)/i;

const QUERY_INJECTION_REGEX =
  /(?:\bunion\b[\s+%20]+\bselect\b|\bwaitfor\b[\s+%20]+\bdelay\b|\bsleep\(\s*\d+\s*\)|;\s*drop\s+table|<script\b|javascript:)/i;

const DANGEROUS_URI_SCHEME_REGEX = /^\s*(?:javascript|vbscript|data:text\/html):/i;

const METADATA_KEYS_TO_GUARD = new Set([
  'email',
  'domain',
  'customDomain',
  'websiteDomain',
  'liveUrl',
  'websiteLiveUrl',
  'repositoryUrl',
  'brandLogoUrl',
  'supportEmail',
  'repoOwner',
  'repoName',
  'branch',
  'defaultBranch',
]);

function hasSuspiciousMetadataField(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const obj = body as Record<string, unknown>;
  for (const key of METADATA_KEYS_TO_GUARD) {
    const val = obj[key];
    if (typeof val !== 'string') continue;
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(val)) {
      return `Invalid control characters in "${key}"`;
    }
    if (DANGEROUS_URI_SCHEME_REGEX.test(val)) {
      return `Blocked unsafe URI scheme in "${key}"`;
    }
  }
  return null;
}

function isStaticAssetOrVitePath(reqPath: string): boolean {
  if (
    reqPath.startsWith('/@vite/') ||
    reqPath.startsWith('/@react-refresh') ||
    reqPath.startsWith('/src/') ||
    reqPath.startsWith('/node_modules/') ||
    reqPath.startsWith('/assets/')
  ) {
    return true;
  }
  return false;
}

export function securityShieldMiddleware(req: Request, res: Response, next: NextFunction) {
  const ip = getClientIp(req);
  const rawUrl = req.originalUrl || req.url || '/';
  const reqPath = req.path || '/';

  // Skip static asset fast-path unless path traversal is detected
  if (isStaticAssetOrVitePath(reqPath) && !TRAVERSAL_URL_REGEX.test(rawUrl)) {
    return next();
  }

  // Never block health checks
  if (reqPath === '/api/health') {
    return next();
  }

  (async () => {
    // 1. Check active IP block
    const activeIpBlock = await findActiveBlock('ip', ip);
    if (activeIpBlock) {
      recordBlockHitNonBlocking(activeIpBlock.id);
      return res.status(403).json({
        error: `Access blocked due to suspicious activity: ${activeIpBlock.reason}`,
        securityBlocked: true,
        blockedUntil: activeIpBlock.expiresAt ? activeIpBlock.expiresAt.toISOString() : null,
      });
    }

    // 2. Path traversal / null-byte probe detection
    if (TRAVERSAL_URL_REGEX.test(rawUrl)) {
      await recordSecurityEvent({
        ipAddress: ip,
        userAgent: req.headers['user-agent'] || null,
        method: req.method,
        path: reqPath,
        eventType: 'probe.path_traversal',
        severity: 'high',
        actionTaken: 'blocked',
        reason: 'Blocked path traversal or null-byte attempt in request URL.',
        details: { rawUrl: rawUrl.slice(0, 200) },
      });
      await addSuspicionStrike({
        key: `strike:traversal:${ip}`,
        windowMs: 15 * 60 * 1000,
        threshold: 2,
        blockDurationMinutes: 60,
        blockType: 'ip',
        targetValue: ip,
        reason: 'Repeated path traversal attempts',
        req,
        eventType: 'ip.auto_blocked',
        severity: 'critical',
      });
      return res.status(403).json({
        error: 'Request blocked by security shield (invalid path sequence).',
        securityBlocked: true,
      });
    }

    // 3. Automated vulnerability scanner paths
    let decodedPath = reqPath;
    try {
      decodedPath = decodeURIComponent(reqPath);
    } catch {
      decodedPath = reqPath;
    }
    if (SCANNER_PATH_REGEX.test(reqPath) || SCANNER_PATH_REGEX.test(decodedPath)) {
      await recordSecurityEvent({
        ipAddress: ip,
        userAgent: req.headers['user-agent'] || null,
        method: req.method,
        path: reqPath,
        eventType: 'probe.scanner',
        severity: 'high',
        actionTaken: 'blocked',
        reason: `Blocked automated vulnerability scan probe to ${reqPath}.`,
      });
      await addSuspicionStrike({
        key: `strike:scanner:${ip}`,
        windowMs: 30 * 60 * 1000,
        threshold: 2,
        blockDurationMinutes: 120,
        blockType: 'ip',
        targetValue: ip,
        reason: 'Automated vulnerability scanning detected',
        req,
        eventType: 'ip.auto_blocked',
        severity: 'critical',
      });
      return res.status(403).json({
        error: 'Access denied by security protection.',
        securityBlocked: true,
      });
    }

    // 4. Query-string injection probes (excluding GitHub OAuth callback query strings)
    const queryIdx = rawUrl.indexOf('?');
    if (queryIdx >= 0 && !reqPath.startsWith('/api/github/callback')) {
      const rawQuery = rawUrl.slice(queryIdx);
      let decodedQuery = rawQuery;
      for (let i = 0; i < 2; i += 1) {
        try {
          const nextDecoded = decodeURIComponent(decodedQuery.replace(/\+/g, ' '));
          if (nextDecoded === decodedQuery) break;
          decodedQuery = nextDecoded;
        } catch {
          break;
        }
      }
      if (QUERY_INJECTION_REGEX.test(rawQuery) || QUERY_INJECTION_REGEX.test(decodedQuery)) {
        await recordSecurityEvent({
          ipAddress: ip,
          userAgent: req.headers['user-agent'] || null,
          method: req.method,
          path: reqPath,
          eventType: 'probe.query_injection',
          severity: 'high',
          actionTaken: 'blocked',
          reason: 'Blocked suspicious injection pattern in request query parameters.',
        });
        await addSuspicionStrike({
          key: `strike:sqli:${ip}`,
          windowMs: 15 * 60 * 1000,
          threshold: 3,
          blockDurationMinutes: 60,
          blockType: 'ip',
          targetValue: ip,
          reason: 'Repeated query injection probes',
          req,
          eventType: 'ip.auto_blocked',
          severity: 'critical',
        });
        return res.status(403).json({
          error: 'Suspicious request parameters blocked by security shield.',
          securityBlocked: true,
        });
      }
    }

    // 5. Inspect sensitive metadata JSON fields without blocking code-editor content
    if (reqPath.startsWith('/api/') && req.body && typeof req.body === 'object') {
      const badMetaReason = hasSuspiciousMetadataField(req.body);
      if (badMetaReason) {
        await recordSecurityEvent({
          ipAddress: ip,
          userAgent: req.headers['user-agent'] || null,
          method: req.method,
          path: reqPath,
          eventType: 'payload.unsafe_metadata',
          severity: 'high',
          actionTaken: 'blocked',
          reason: badMetaReason,
        });
        return res.status(400).json({ error: badMetaReason });
      }
    }

    // 6. Global API flood protection (generous ceiling for legitimate dashboard traffic)
    if (reqPath.startsWith('/api/')) {
      const count = recordSlidingWindowHit(`global:api:${ip}`, 60 * 1000);
      if (count > 300) {
        await recordSecurityEvent({
          ipAddress: ip,
          userAgent: req.headers['user-agent'] || null,
          method: req.method,
          path: reqPath,
          eventType: 'rate_limit.api_flood',
          severity: 'high',
          actionTaken: 'throttled',
          reason: `Excessive API request rate (${count} requests/min).`,
        });
        await addSuspicionStrike({
          key: `strike:flood:${ip}`,
          windowMs: 10 * 60 * 1000,
          threshold: 3,
          blockDurationMinutes: 30,
          blockType: 'ip',
          targetValue: ip,
          reason: 'Sustained API request flood',
          req,
          eventType: 'ip.auto_blocked',
          severity: 'high',
        });
        return res.status(429).json({
          error: 'Too many requests detected. Slow down and try again shortly.',
        });
      }
    }

    return next();
  })().catch((err) => {
    console.error('Security shield error:', err);
    return next();
  });
}

export function createEndpointRateLimiter(options: {
  bucket: string;
  maxRequests: number;
  windowMs: number;
  blockMinutesOnAbuse?: number;
  message?: string;
}) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const ip = getClientIp(req);
    const key = `ep:${options.bucket}:${ip}`;
    const hits = recordSlidingWindowHit(key, options.windowMs);
    if (hits > options.maxRequests) {
      await recordSecurityEvent({
        ipAddress: ip,
        userAgent: req.headers['user-agent'] || null,
        method: req.method,
        path: req.path,
        eventType: `rate_limit.${options.bucket}`,
        severity: 'high',
        actionTaken: 'throttled',
        reason: `Rate limit exceeded on ${options.bucket} (${hits} requests).`,
      });
      if (options.blockMinutesOnAbuse) {
        await addSuspicionStrike({
          key: `strike:rl:${options.bucket}:${ip}`,
          windowMs: options.windowMs,
          threshold: 3,
          blockDurationMinutes: options.blockMinutesOnAbuse,
          blockType: 'ip',
          targetValue: ip,
          reason: `Repeated rate-limit abuse on ${options.bucket}`,
          req,
          eventType: 'ip.auto_blocked',
          severity: 'high',
        });
      }
      return res.status(429).json({
        error: options.message || 'Too many attempts. Please wait a few minutes before trying again.',
      });
    }
    return next();
  };
}

export const authRateLimitMiddleware = createEndpointRateLimiter({
  bucket: 'auth',
  maxRequests: 20,
  windowMs: 15 * 60 * 1000,
  blockMinutesOnAbuse: 30,
  message: 'Too many authentication attempts from this network. Wait 15 minutes and try again.',
});

export const signupRateLimitMiddleware = createEndpointRateLimiter({
  bucket: 'signup',
  maxRequests: 5,
  windowMs: 15 * 60 * 1000,
  blockMinutesOnAbuse: 60,
  message: 'Too many new account signups from this network. Please wait 15 minutes and try again.',
});

export const publicRateLimitMiddleware = createEndpointRateLimiter({
  bucket: 'public',
  maxRequests: 25,
  windowMs: 10 * 60 * 1000,
  blockMinutesOnAbuse: 30,
  message: 'Too many requests. Please wait a few minutes and try again.',
});

export const sensitiveActionRateLimitMiddleware = createEndpointRateLimiter({
  bucket: 'sensitive',
  maxRequests: 35,
  windowMs: 5 * 60 * 1000,
  blockMinutesOnAbuse: 20,
  message: 'Action rate limit reached. Please pause briefly before running this operation again.',
});

export async function recordFailedAuthAttempt(params: {
  req: Request;
  email: string;
  profile?: typeof profiles.$inferSelect | null;
  reason: string;
}): Promise<{ locked: boolean; ipBlocked: boolean }> {
  const ip = getClientIp(params.req);
  let locked = false;

  if (params.profile) {
    const nextAttempts = (params.profile.failedLoginAttempts || 0) + 1;
    const shouldLock = nextAttempts >= 5;
    const lockedUntil = shouldLock ? new Date(Date.now() + 15 * 60 * 1000) : null;
    await db
      .update(profiles)
      .set({
        failedLoginAttempts: shouldLock ? 0 : nextAttempts,
        lockedUntil: shouldLock ? lockedUntil : params.profile.lockedUntil,
        updatedAt: new Date(),
      })
      .where(eq(profiles.id, params.profile.id))
      .catch(() => {});

    if (shouldLock) {
      locked = true;
      await recordSecurityEvent({
        actorProfileId: params.profile.id,
        ipAddress: ip,
        userAgent: params.req.headers['user-agent'] || null,
        method: params.req.method,
        path: params.req.path,
        feature: 'auth',
        eventType: 'auth.brute_force_locked',
        severity: 'high',
        actionTaken: 'blocked',
        reason: `Account (${params.email}) locked for 15 minutes after 5 consecutive failed sign-in attempts.`,
      });
    }
  }

  await recordSecurityEvent({
    actorProfileId: params.profile?.id ?? null,
    ipAddress: ip,
    userAgent: params.req.headers['user-agent'] || null,
    method: params.req.method,
    path: params.req.path,
    feature: 'auth',
    eventType: 'auth.failed_login',
    severity: locked ? 'high' : 'low',
    actionTaken: locked ? 'blocked' : 'logged',
    reason: params.reason,
    details: { email: params.email },
  });

  const ipBlocked = await addSuspicionStrike({
    key: `strike:auth:${ip}`,
    windowMs: 15 * 60 * 1000,
    threshold: 10,
    blockDurationMinutes: 60,
    blockType: 'ip',
    targetValue: ip,
    actorProfileId: params.profile?.id ?? null,
    reason: 'Brute-force sign-in attempts detected',
    req: params.req,
    eventType: 'ip.auto_blocked',
    severity: 'critical',
  });

  return { locked, ipBlocked };
}

export async function clearFailedAuthAttempts(profileId: string): Promise<void> {
  await db
    .update(profiles)
    .set({
      failedLoginAttempts: 0,
      lockedUntil: null,
      lastLoginAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(profiles.id, profileId))
    .catch(() => {});
}

export async function recordUnauthorizedAccess(params: {
  req: Request;
  organizationId?: string | null;
  actorProfileId?: string | null;
  reason: string;
}): Promise<void> {
  const ip = getClientIp(params.req);
  await recordSecurityEvent({
    organizationId: params.organizationId ?? null,
    actorProfileId: params.actorProfileId ?? null,
    ipAddress: ip,
    userAgent: params.req.headers['user-agent'] || null,
    method: params.req.method,
    path: params.req.originalUrl || params.req.path,
    eventType: 'access.unauthorized_attempt',
    severity: 'medium',
    actionTaken: 'blocked',
    reason: params.reason,
  });

  const targetType: BlockType = params.actorProfileId ? 'profile' : 'ip';
  const targetVal = params.actorProfileId || ip;
  await addSuspicionStrike({
    key: `strike:unauth:${targetType}:${targetVal}`,
    windowMs: 10 * 60 * 1000,
    threshold: 10,
    blockDurationMinutes: 30,
    blockType: targetType,
    targetValue: targetVal,
    organizationId: params.organizationId ?? null,
    actorProfileId: params.actorProfileId ?? null,
    reason: 'Repeated unauthorized access attempts across protected resources',
    req: params.req,
    eventType: 'access.auto_blocked',
    severity: 'high',
  });
}

export async function recordSsrfAttempt(params: {
  req: Request;
  organizationId?: string | null;
  actorProfileId?: string | null;
  targetUrl: string;
  reason: string;
}): Promise<void> {
  const ip = getClientIp(params.req);
  await recordSecurityEvent({
    organizationId: params.organizationId ?? null,
    actorProfileId: params.actorProfileId ?? null,
    ipAddress: ip,
    userAgent: params.req.headers['user-agent'] || null,
    method: params.req.method,
    path: params.req.originalUrl || params.req.path,
    eventType: 'ssrf.blocked',
    severity: 'high',
    actionTaken: 'blocked',
    reason: params.reason,
    details: { targetUrl: params.targetUrl.slice(0, 200) },
  });

  await addSuspicionStrike({
    key: `strike:ssrf:${ip}`,
    windowMs: 15 * 60 * 1000,
    threshold: 3,
    blockDurationMinutes: 60,
    blockType: 'ip',
    targetValue: ip,
    organizationId: params.organizationId ?? null,
    actorProfileId: params.actorProfileId ?? null,
    reason: 'Repeated attempts to probe internal/private network addresses',
    req: params.req,
    eventType: 'ip.auto_blocked',
    severity: 'critical',
  });
}
