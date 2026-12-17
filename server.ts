import express from 'express';
import compression from 'compression';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import JSZip from 'jszip';
import { and, desc, eq, gt, inArray, isNull, like, or, sql } from 'drizzle-orm';
import { db } from './src/db/index.ts';
import {
  activityLogs,
  changeRequests,
  clients,
  contactInquiries,
  deploymentConfigs,
  deployments,
  githubConnections,
  invitations,
  invoices,
  organizationMembers,
  organizations,
  profiles,
  securityBlocks,
  securityEvents,
  uptimeChecks,
  websiteFiles,
  websiteMembers,
  websiteRepositories,
  websiteSecrets,
  websiteSecurityScans,
  websites,
} from './src/db/schema.ts';
import {
  decryptSecret,
  encryptSecret,
  generateInviteToken,
  hashLookupToken,
  hashPassword,
  signSessionToken,
  verifyPassword,
  warnIfDefaultSecretsUsed,
} from './src/lib/crypto.ts';
import {
  hasStaffPermission,
  requireAuth,
  requireOrgRole,
  SESSION_COOKIE_NAME,
  verifyWebsiteAccess,
  type AuthRequest,
} from './src/middleware/auth.ts';
import { logActivity } from './src/services/audit.ts';
import {
  authRateLimitMiddleware,
  clearFailedAuthAttempts,
  createOrExtendBlock,
  getClientIp,
  isDangerousExecutableFilename,
  isValidGitBranch,
  isValidGitHubIdentifier,
  isValidUuid,
  liftSecurityBlock,
  publicRateLimitMiddleware,
  recordFailedAuthAttempt,
  recordSecurityEvent,
  recordSsrfAttempt,
  recordUnauthorizedAccess,
  securityShieldMiddleware,
  sensitiveActionRateLimitMiddleware,
  signupRateLimitMiddleware,
} from './src/services/security.ts';
import {
  getStarterWebsiteFiles,
  inferMimeType,
  isAllowedWebFile,
  isBinaryImageFile,
  isDataUrlPayload,
  isKnownBinaryExtension,
  MAX_FILE_SIZE_BYTES,
  normalizeWebsitePath,
} from './src/services/fileValidation.ts';
import {
  buildAcceptedTargets,
  normalizeDomainHostname,
  verifyAndPersistGlobalWebsiteDomain,
  verifyAndPersistWebsiteDomain,
  type DomainDnsSnapshot,
} from './src/services/domainVerification.ts';
import {
  isSensitiveSecretFilePath,
  maskSecretValue,
  parseEnvEntries,
  redactSecretsInText,
  scanTextForSecrets,
  type SecretCategory,
} from './src/services/secretProtection.ts';
import {
  clearGitHubConnection,
  createGitHubOAuthState,
  encodeGitHubRepoPath,
  getDecryptedGitHubToken,
  getGitHubCallbackUrl,
  GitHubApiError,
  githubApiFetch,
  isGitHubConfigured,
  pushFilesAsSingleCommit,
  resolveGitHubTargetBranch,
  sanitizeReturnToPath,
  saveGitHubConnection,
  verifyGitHubOAuthState,
} from './src/services/github.ts';
import {
  buildInviteEmailPayload,
  escapeHtml,
  getEmailServiceStatus,
  sendTransactionalEmail,
} from './src/services/email.ts';
import { importWebsiteFromUrl } from './src/services/urlImporter.ts';
import {
  normalizeMonitorTarget,
  runScheduledUptimeMonitor,
  runUptimeCheckForWebsite,
} from './src/services/uptimeMonitor.ts';
import {
  reactivateClientAfterPaymentIfClear,
  runBillingAutomationCycle,
} from './src/services/billingAutomation.ts';
import {
  resolveChangeRequestAutomatically,
  runScheduledAutoDiagnostics,
} from './src/services/autoDiagnostics.ts';
import { signMfaChallengeToken } from './src/lib/totp.ts';
import { createNotification } from './src/services/notifications.ts';
import { syncWebsiteChangesToSource } from './src/services/sourceSync.ts';
import {
  processIncomingGitHubWebhook,
  sanitizeRepositoryRow,
} from './src/services/githubWebhook.ts';
import { runScheduledBackupsCycle } from './src/services/scheduledBackups.ts';
import {
  captureVerifiedSiteBaseline,
  healHostedSiteBeforeServe,
  runPrePublishGuardianCheck,
  runScheduledSiteGuardianCycle,
  scanSingleFileForMalware,
  verifyPublishedSiteAndAutoRollback,
} from './src/services/siteGuardian.ts';
import { registerSaasRoutes } from './src/routes/saasRoutes.ts';
import { registerOperationsRoutes } from './src/routes/operationsRoutes.ts';
import { registerDatabaseConnectionRoutes } from './src/routes/databaseConnectionRoutes.ts';
import {
  checkWorkspaceQuota,
  checkWorkspaceStorageQuota,
  getWorkspaceSubscriptionSummary,
  runSaasBootstrap,
} from './src/services/saasBootstrap.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(compression({ threshold: 1024 }));
// Preserve raw payload bytes for Paystack and GitHub cryptographic webhook signature verification
app.use('/api/webhooks/paystack', express.raw({ type: 'application/json', limit: '2mb' }));
app.use('/api/webhooks/github', express.raw({ type: 'application/json', limit: '5mb' }));
app.use(express.json({ limit: '5mb' }));

function isHttpsRequest(req: express.Request): boolean {
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https') {
    return true;
  }
  return false;
}

function setSessionCookie(req: express.Request, res: express.Response, token: string): void {
  const maxAgeSec = 60 * 60 * 12;
  const secure = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    'HttpOnly',
    secure ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (secure) {
    parts.push('Secure', 'Partitioned');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: express.Request, res: express.Response): void {
  const secure = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
    secure ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (secure) {
    parts.push('Secure', 'Partitioned');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

// Global security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  if (isHttpsRequest(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// Global suspicious activity shield & active block enforcement
app.use(securityShieldMiddleware);

// Health endpoint
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

function decodeBinaryAssetBuffer(storedContent: string): Buffer | null {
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

function isBinaryBuffer(fileName: string, bytes: Buffer): boolean {
  if (isKnownBinaryExtension(fileName)) return true;
  if (bytes.includes(0)) return true;
  const decoded = bytes.toString('utf8');
  return !Buffer.from(decoded, 'utf8').equals(bytes);
}

function toGitHubBase64Content(fileName: string, storedContent: string): string {
  if (isDataUrlPayload(storedContent) || isBinaryImageFile(fileName) || isKnownBinaryExtension(fileName)) {
    const buf = decodeBinaryAssetBuffer(storedContent);
    if (buf) return buf.toString('base64');
  }
  return Buffer.from(storedContent, 'utf8').toString('base64');
}

function normalizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^(https?:)\s*\/+\s*/i, '$1//').replace(/\s+/g, '');
  if (!cleaned) return null;
  try {
    const candidate = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (!host || !host.includes('.')) return null;
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === 'metadata.google.internal' ||
      /^127\.|^10\.|^192\.168\.|^169\.254\.|^0\./.test(host)
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function getBaseUrl(req: express.Request): string {
  const rawBase = process.env.APP_URL?.trim() || `${req.protocol}://${req.get('host')}`;
  return rawBase.replace(/\/+$/, '');
}

function getTargetHostFromRequest(req: express.Request): string {
  try {
    return new URL(getBaseUrl(req)).hostname;
  } catch {
    return (req.get('host') || 'localhost').split(':')[0];
  }
}

function buildWebsiteDomainStatus(
  website: { domain: string | null },
  cfg: typeof deploymentConfigs.$inferSelect | undefined,
  defaultTargetHost: string
): DomainDnsSnapshot | null {
  const hostname = normalizeDomainHostname(cfg?.customDomain || website.domain);
  if (!hostname) return null;
  if (cfg?.domainDnsRecordsJson && cfg.domainDnsRecordsJson.hostname === hostname) {
    return cfg.domainDnsRecordsJson;
  }
  const acceptedTargets = buildAcceptedTargets(defaultTargetHost);
  const preferredTarget = acceptedTargets.find((t) => t.startsWith('ais-pre-')) || defaultTargetHost;
  const verified = Boolean(cfg?.domainVerified);
  const resultMsg = cfg?.domainVerificationResult || '';
  const propagationStatus = verified
    ? 'propagated'
    : resultMsg.includes('DNS found')
      ? 'propagating'
      : 'not_configured';
  return {
    hostname,
    targetHost: preferredTarget,
    acceptedTargets,
    cnameRecords: [],
    aRecords: [],
    verified,
    propagationStatus,
    message:
      resultMsg || `Pending CNAME verification. Point ${hostname} to ${preferredTarget}.`,
    checkedAt: cfg?.domainCheckedAt ? cfg.domainCheckedAt.toISOString() : '',
  };
}

let cachedSharedHealthCheck: { url: string; live: boolean; checkedAt: number } | null = null;

async function getPublicPortalBaseUrl(req: express.Request): Promise<{ url: string; sharedLive: boolean }> {
  const explicitPublic = (process.env.SHARED_APP_URL || process.env.PUBLIC_APP_URL || '').trim();
  const base = (explicitPublic || getBaseUrl(req)).replace(/\/+$/, '');
  try {
    const parsed = new URL(base);
    if (!parsed.hostname.startsWith('ais-dev-')) {
      return { url: base, sharedLive: true };
    }
    const sharedUrlObj = new URL(base);
    sharedUrlObj.hostname = parsed.hostname.replace(/^ais-dev-/, 'ais-pre-');
    const sharedBase = sharedUrlObj.toString().replace(/\/+$/, '');

    const now = Date.now();
    if (
      cachedSharedHealthCheck &&
      cachedSharedHealthCheck.url === sharedBase &&
      now - cachedSharedHealthCheck.checkedAt < 60_000
    ) {
      return cachedSharedHealthCheck.live
        ? { url: sharedBase, sharedLive: true }
        : { url: base, sharedLive: false };
    }

    let isLive = false;
    try {
      const probe = await fetch(`${sharedBase}/api/health`, {
        signal: AbortSignal.timeout(1800),
      });
      isLive = probe.ok;
    } catch {
      isLive = false;
    }
    cachedSharedHealthCheck = { url: sharedBase, live: isLive, checkedAt: now };
    return isLive ? { url: sharedBase, sharedLive: true } : { url: base, sharedLive: false };
  } catch {
    return { url: base, sharedLive: false };
  }
}

// ============================================================================
// PUBLIC ROUTES
// ============================================================================

app.get('/api/public/brand', async (_req, res) => {
  try {
    const orgs = await db.select().from(organizations).limit(1);
    if (orgs.length === 0) {
      return res.json({
        name: 'WebManager Pro',
        primaryColor: '#0F172A',
        accentColor: '#1D4ED8',
        brandLogoUrl: null,
        supportEmail: null,
      });
    }
    const org = orgs[0];
    return res.json({
      name: org.name,
      primaryColor: org.primaryColor,
      accentColor: org.accentColor,
      brandLogoUrl: org.brandLogoUrl,
      supportEmail: org.supportEmail,
    });
  } catch (error) {
    console.error('Error fetching public brand:', error);
    return res.status(500).json({ error: 'Unable to load brand configuration' });
  }
});

app.post('/api/public/contact', publicRateLimitMiddleware, async (req, res) => {
  try {
    const { fullName, email, company, subject, message } = req.body ?? {};
    if (
      typeof fullName !== 'string' ||
      !fullName.trim() ||
      typeof email !== 'string' ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
      typeof subject !== 'string' ||
      !subject.trim() ||
      typeof message !== 'string' ||
      message.trim().length < 10
    ) {
      return res.status(400).json({
        error: 'Please provide a valid name, email address, subject, and message (at least 10 characters).',
      });
    }

    const [created] = await db
      .insert(contactInquiries)
      .values({
        fullName: fullName.trim().slice(0, 120),
        email: email.trim().toLowerCase().slice(0, 180),
        company: typeof company === 'string' ? company.trim().slice(0, 140) : null,
        subject: subject.trim().slice(0, 200),
        message: message.trim().slice(0, 4000),
      })
      .returning();

    return res.status(201).json({ id: created.id, status: created.status });
  } catch (error) {
    console.error('Error submitting contact inquiry:', error);
    return res.status(500).json({ error: 'Failed to submit inquiry. Please try again.' });
  }
});

app.get('/api/invitations/:token', publicRateLimitMiddleware, async (req, res) => {
  try {
    const token = String(req.params.token || '').trim();
    if (!token || !/^[A-Za-z0-9_-]{12,128}$/.test(token)) {
      return res.status(404).json({ error: 'Invitation not found' });
    }

    const rows = await db.select().from(invitations).where(eq(invitations.token, token));
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Invitation not found or invalid' });
    }
    const invite = rows[0];
    const [org] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, invite.organizationId));

    const isExpired = invite.expiresAt <= new Date() || invite.status === 'expired';
    return res.json({
      id: invite.id,
      email: invite.email,
      fullName: invite.fullName,
      role: invite.role,
      status: isExpired && invite.status === 'pending' ? 'expired' : invite.status,
      organizationName: org?.name || 'WebManager Pro',
      expiresAt: invite.expiresAt,
    });
  } catch (error) {
    console.error('Error reading invitation:', error);
    return res.status(500).json({ error: 'Failed to look up invitation' });
  }
});

// ============================================================================
// AUTHENTICATION & PROFILE ROUTES
// ============================================================================

app.post('/api/auth/login', authRateLimitMiddleware, async (req, res) => {
  try {
    const { email, password } = req.body ?? {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }
    const normalizedEmail = email.trim().toLowerCase();
    const rows = await db.select().from(profiles).where(eq(profiles.email, normalizedEmail));
    const profile = rows[0];

    if (!profile || !profile.passwordHash) {
      await recordFailedAuthAttempt({
        req,
        email: normalizedEmail,
        profile: profile ?? null,
        reason: 'Login attempt with unknown email or Google-only account.',
      });
      return res.status(401).json({
        error: 'Invalid email or password. If you use Google Sign-In, continue with Google.',
      });
    }
    if (profile.status === 'suspended') {
      await recordSecurityEvent({
        actorProfileId: profile.id,
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
        method: req.method,
        path: req.path,
        feature: 'auth',
        eventType: 'auth.suspended_attempt',
        severity: 'medium',
        actionTaken: 'blocked',
        reason: `Suspended account (${normalizedEmail}) attempted sign-in.`,
      });
      return res.status(403).json({ error: 'Account access is suspended.' });
    }
    if (profile.lockedUntil && new Date(profile.lockedUntil).getTime() > Date.now()) {
      return res.status(423).json({
        error: 'Account temporarily locked after repeated failed sign-in attempts. Wait 15 minutes or ask an administrator to unlock it.',
        securityBlocked: true,
      });
    }

    const valid = verifyPassword(password, profile.passwordHash);
    if (!valid) {
      const { locked } = await recordFailedAuthAttempt({
        req,
        email: normalizedEmail,
        profile,
        reason: 'Invalid password submitted on sign-in.',
      });
      if (locked) {
        return res.status(423).json({
          error: 'Too many failed password attempts. This account is temporarily locked for 15 minutes.',
          securityBlocked: true,
        });
      }
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    await clearFailedAuthAttempts(profile.id);

    if (profile.totpEnabled && profile.totpSecretEncrypted) {
      const challengeToken = signMfaChallengeToken(profile.id, profile.email);
      return res.json({ requiresTwoFactor: true, challengeToken });
    }

    const memberships = await db
      .select()
      .from(organizationMembers)
      .where(eq(organizationMembers.profileId, profile.id));
    if (memberships.length > 0) {
      await logActivity({
        organizationId: memberships[0].organizationId,
        actorProfileId: profile.id,
        action: 'auth.login',
        entityType: 'profile',
        entityId: profile.id,
        details: { method: 'password' },
        ipAddress: getClientIp(req),
      });
    }

    const token = signSessionToken(profile.id, profile.email);
    setSessionCookie(req, res, token);
    return res.json({ token });
  } catch (error) {
    console.error('Password login failed:', error);
    return res.status(500).json({ error: 'Authentication failed' });
  }
});

app.post('/api/auth/register-agency', signupRateLimitMiddleware, async (req, res) => {
  try {
    const { fullName, email, password, organizationName, country, currency, timezone } = req.body ?? {};
    if (
      typeof fullName !== 'string' ||
      !fullName.trim() ||
      typeof email !== 'string' ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
      typeof password !== 'string' ||
      password.length < 8 ||
      password.length > 128 ||
      typeof organizationName !== 'string' ||
      !organizationName.trim()
    ) {
      return res.status(400).json({
        error: 'Provide full name, valid email, organization name, and a password between 8 and 128 characters.',
      });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const existing = await db.select().from(profiles).where(eq(profiles.email, normalizedEmail));
    if (existing.length > 0) {
      return res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
    }

    const passwordHash = hashPassword(password);
    const verificationToken = crypto.randomBytes(24).toString('hex');
    const verificationTokenHash = hashLookupToken(verificationToken);
    const verificationExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const [profile] = await db
      .insert(profiles)
      .values({
        email: normalizedEmail,
        fullName: fullName.trim().slice(0, 120),
        role: 'super_admin',
        passwordHash,
        emailVerified: false,
        emailVerificationToken: verificationTokenHash,
        emailVerificationExpiresAt: verificationExpiresAt,
        status: 'active',
        lastLoginAt: new Date(),
      })
      .returning();

    const slugBase = organizationName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32) || 'agency';
    const slug = `${slugBase}-${profile.id.slice(0, 6)}`;

    const safeCountry =
      typeof country === 'string' && country.trim() ? country.trim().toUpperCase().slice(0, 4) : 'KE';
    const safeCurrency =
      typeof currency === 'string' && /^[A-Z]{3}$/i.test(currency.trim())
        ? currency.trim().toUpperCase()
        : 'KES';
    const safeTimezone =
      typeof timezone === 'string' && timezone.trim() ? timezone.trim().slice(0, 64) : 'Africa/Nairobi';

    const [org] = await db
      .insert(organizations)
      .values({
        name: organizationName.trim().slice(0, 120),
        slug,
        supportEmail: normalizedEmail,
        country: safeCountry,
        currency: safeCurrency,
        timezone: safeTimezone,
        ownerProfileId: profile.id,
      })
      .returning();

    await db
      .update(profiles)
      .set({ activeOrganizationId: org.id })
      .where(eq(profiles.id, profile.id));

    await db.insert(organizationMembers).values({
      organizationId: org.id,
      profileId: profile.id,
      role: 'owner',
      permissionsJson: {
        manageClients: true,
        manageWebsites: true,
        manageStaff: true,
        publishWebsites: true,
        manageBilling: true,
      },
      status: 'active',
    });

    await getWorkspaceSubscriptionSummary(org.id);

    await logActivity({
      organizationId: org.id,
      actorProfileId: profile.id,
      action: 'organization.created',
      entityType: 'organization',
      entityId: org.id,
      details: { organizationName: org.name },
      ipAddress: getClientIp(req),
    });

    const appBaseUrl = (process.env.APP_URL?.trim() || `${req.protocol}://${req.get('host')}`).replace(
      /\/+$/,
      ''
    );
    const verifyUrl = `${appBaseUrl}/login?verify_token=${encodeURIComponent(verificationToken)}`;
    const emailRes = await sendTransactionalEmail({
      to: profile.email,
      subject: 'Verify your WebManager Pro email address',
      text: `Hello ${profile.fullName},\n\nWelcome to WebManager Pro! Please verify your email address within 24 hours:\n${verifyUrl}`,
      html: `<div style="font-family:system-ui,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#0f172a"><h2>Welcome to WebManager Pro</h2><p>Hello ${escapeHtml(profile.fullName)},</p><p>Your agency workspace <strong>${escapeHtml(org.name)}</strong> is ready. Click below within 24 hours to verify your email address:</p><p style="margin:20px 0"><a href="${escapeHtml(verifyUrl)}" style="background:#1d4ed8;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">Verify Email Address</a></p></div>`,
    }).catch(() => ({ sent: false }));

    const token = signSessionToken(profile.id, profile.email);
    setSessionCookie(req, res, token);
    return res.status(201).json({ token, verificationEmailSent: Boolean(emailRes.sent) });
  } catch (error) {
    console.error('Agency registration failed:', error);
    return res.status(500).json({ error: 'Failed to create agency workspace' });
  }
});

app.post('/api/auth/accept-invite', authRateLimitMiddleware, async (req, res) => {
  try {
    const { token: inviteToken, fullName, password } = req.body ?? {};
    if (typeof inviteToken !== 'string' || !inviteToken.trim()) {
      return res.status(400).json({ error: 'Invitation token is required.' });
    }
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
      return res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
    }

    const inviteRows = await db
      .select()
      .from(invitations)
      .where(eq(invitations.token, inviteToken.trim()));
    if (inviteRows.length === 0) {
      return res.status(404).json({ error: 'Invitation not found.' });
    }
    const invite = inviteRows[0];
    if (invite.status !== 'pending' || invite.expiresAt <= new Date()) {
      return res.status(400).json({ error: 'This invitation has expired or was already used.' });
    }

    const passwordHash = hashPassword(password);
    const normalizedEmail = invite.email.toLowerCase();
    const resolvedName =
      typeof fullName === 'string' && fullName.trim() ? fullName.trim().slice(0, 120) : invite.fullName;

    const [profile] = await db
      .insert(profiles)
      .values({
        email: normalizedEmail,
        fullName: resolvedName,
        role: invite.role,
        passwordHash,
        status: 'active',
        lastLoginAt: new Date(),
      })
      .onConflictDoUpdate({
        target: profiles.email,
        set: {
          fullName: resolvedName,
          role: invite.role,
          passwordHash,
          status: 'active',
          failedLoginAttempts: 0,
          lockedUntil: null,
          lastLoginAt: new Date(),
          updatedAt: new Date(),
        },
      })
      .returning();

    await db
      .insert(organizationMembers)
      .values({
        organizationId: invite.organizationId,
        profileId: profile.id,
        role: invite.role,
        permissionsJson:
          invite.role === 'agency_admin'
            ? { manageClients: true, manageWebsites: true, manageStaff: true, publishWebsites: true }
            : invite.role === 'staff'
            ? { manageClients: true, manageWebsites: true, manageStaff: false, publishWebsites: true }
            : {},
        status: 'active',
      })
      .onConflictDoUpdate({
        target: [organizationMembers.organizationId, organizationMembers.profileId],
        set: { role: invite.role, status: 'active', updatedAt: new Date() },
      });

    if (invite.clientId) {
      await db
        .update(clients)
        .set({ profileId: profile.id, status: 'active', updatedAt: new Date() })
        .where(eq(clients.id, invite.clientId));
    }

    if (invite.websiteId) {
      const level = ['owner', 'editor', 'viewer'].includes(invite.websiteAccessLevel || '')
        ? invite.websiteAccessLevel!
        : 'viewer';
      await db
        .insert(websiteMembers)
        .values({
          websiteId: invite.websiteId,
          profileId: profile.id,
          accessLevel: level,
        })
        .onConflictDoUpdate({
          target: [websiteMembers.websiteId, websiteMembers.profileId],
          set: { accessLevel: level },
        });
    }

    await db.update(invitations).set({ status: 'accepted' }).where(eq(invitations.id, invite.id));

    await logActivity({
      organizationId: invite.organizationId,
      actorProfileId: profile.id,
      clientId: invite.clientId,
      action: 'invitation.accepted',
      entityType: 'invitation',
      entityId: invite.id,
      details: { email: normalizedEmail, role: invite.role },
      ipAddress: getClientIp(req),
    });

    const sessionToken = signSessionToken(profile.id, profile.email);
    setSessionCookie(req, res, sessionToken);
    return res.json({ token: sessionToken });
  } catch (error) {
    console.error('Accept invitation failed:', error);
    return res.status(500).json({ error: 'Unable to complete invitation onboarding.' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(req, res);
  return res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, async (req: AuthRequest, res) => {
  const { profile, organization, membership, clientRecord, workspaces } = req.auth!;
  return res.json({
    profile: {
      id: profile.id,
      email: profile.email,
      fullName: profile.fullName,
      avatarUrl: profile.avatarUrl,
      phone: profile.phone,
      role: membership.role,
      isPlatformAdmin: Boolean(profile.isPlatformAdmin),
      emailVerified: Boolean(profile.emailVerified),
      totpEnabled: Boolean(profile.totpEnabled),
      activeOrganizationId: organization.id,
      status: profile.status,
      hasPassword: Boolean(profile.passwordHash),
      lastLoginAt: profile.lastLoginAt,
      createdAt: profile.createdAt,
    },
    organization,
    membership: {
      id: membership.id,
      role: membership.role,
      permissions: membership.permissionsJson,
      status: membership.status,
    },
    clientRecord,
    workspaces,
  });
});

app.patch('/api/auth/profile', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { fullName, phone } = req.body ?? {};
    const { profile, organization } = req.auth!;
    if (typeof fullName !== 'string' || !fullName.trim()) {
      return res.status(400).json({ error: 'Full name cannot be empty.' });
    }
    const [updated] = await db
      .update(profiles)
      .set({
        fullName: fullName.trim().slice(0, 120),
        phone: typeof phone === 'string' ? phone.trim().slice(0, 40) : profile.phone,
        updatedAt: new Date(),
      })
      .where(eq(profiles.id, profile.id))
      .returning();

    await logActivity({
      organizationId: organization.id,
      actorProfileId: profile.id,
      action: 'profile.updated',
      entityType: 'profile',
      entityId: profile.id,
    });

    return res.json({
      id: updated.id,
      fullName: updated.fullName,
      phone: updated.phone,
      email: updated.email,
    });
  } catch (error) {
    console.error('Error updating profile:', error);
    return res.status(500).json({ error: 'Failed to update profile' });
  }
});

app.post('/api/auth/change-password', authRateLimitMiddleware, requireAuth, async (req: AuthRequest, res) => {
  try {
    const { currentPassword, newPassword } = req.body ?? {};
    const { profile, organization } = req.auth!;

    if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 128) {
      return res.status(400).json({ error: 'New password must be between 8 and 128 characters.' });
    }

    if (profile.passwordHash) {
      if (typeof currentPassword !== 'string' || !verifyPassword(currentPassword, profile.passwordHash)) {
        await recordFailedAuthAttempt({
          req,
          email: profile.email,
          profile,
          reason: 'Incorrect current password submitted while changing password.',
        });
        return res.status(400).json({ error: 'Current password is incorrect.' });
      }
    }

    const passwordHash = hashPassword(newPassword);
    const now = new Date();
    await db
      .update(profiles)
      .set({
        passwordHash,
        tokenValidAfter: new Date(now.getTime() - 1000),
        failedLoginAttempts: 0,
        lockedUntil: null,
        updatedAt: now,
      })
      .where(eq(profiles.id, profile.id));

    const freshToken = signSessionToken(profile.id, profile.email);
    setSessionCookie(req, res, freshToken);

    await logActivity({
      organizationId: organization.id,
      actorProfileId: profile.id,
      action: 'auth.password_changed',
      entityType: 'profile',
      entityId: profile.id,
    });

    return res.json({ ok: true, token: freshToken });
  } catch (error) {
    console.error('Error changing password:', error);
    return res.status(500).json({ error: 'Failed to update password' });
  }
});

// ============================================================================
// ORGANIZATION & WHITE-LABEL SETTINGS
// ============================================================================

app.patch(
  '/api/organization',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin']),
  async (req: AuthRequest, res) => {
    try {
      const {
        name,
        brandLogoUrl,
        primaryColor,
        accentColor,
        supportEmail,
        customDomain,
        country,
        currency,
        timezone,
        language,
        dateFormat,
        whiteLabelEnabled,
      } = req.body ?? {};
      const { organization, profile } = req.auth!;

      const [updated] = await db
        .update(organizations)
        .set({
          name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 120) : organization.name,
          brandLogoUrl:
            typeof brandLogoUrl === 'string' && normalizeHttpUrl(brandLogoUrl)
              ? normalizeHttpUrl(brandLogoUrl)
              : brandLogoUrl === ''
              ? null
              : organization.brandLogoUrl,
          primaryColor:
            typeof primaryColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(primaryColor.trim())
              ? primaryColor.trim()
              : organization.primaryColor,
          accentColor:
            typeof accentColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(accentColor.trim())
              ? accentColor.trim()
              : organization.accentColor,
          supportEmail:
            typeof supportEmail === 'string' ? supportEmail.trim().slice(0, 180) || null : organization.supportEmail,
          customDomain:
            typeof customDomain === 'string' ? customDomain.trim().slice(0, 180) || null : organization.customDomain,
          country:
            typeof country === 'string' && country.trim()
              ? country.trim().toUpperCase().slice(0, 4)
              : organization.country,
          currency:
            typeof currency === 'string' && /^[A-Z]{3}$/i.test(currency.trim())
              ? currency.trim().toUpperCase()
              : organization.currency,
          timezone:
            typeof timezone === 'string' && timezone.trim()
              ? timezone.trim().slice(0, 64)
              : organization.timezone,
          language:
            typeof language === 'string' && language.trim()
              ? language.trim().toLowerCase().slice(0, 12)
              : organization.language,
          dateFormat:
            typeof dateFormat === 'string' && dateFormat.trim()
              ? dateFormat.trim().slice(0, 24)
              : organization.dateFormat,
          whiteLabelEnabled:
            typeof whiteLabelEnabled === 'boolean'
              ? whiteLabelEnabled
              : organization.whiteLabelEnabled,
          updatedAt: new Date(),
        })
        .where(eq(organizations.id, organization.id))
        .returning();

      await logActivity({
        organizationId: organization.id,
        actorProfileId: profile.id,
        action: 'organization.updated',
        entityType: 'organization',
        entityId: organization.id,
        details: { name: updated.name, currency: updated.currency, country: updated.country },
      });

      return res.json(updated);
    } catch (error) {
      console.error('Error updating organization:', error);
      return res.status(500).json({ error: 'Failed to update white-label settings' });
    }
  }
);

// ============================================================================
// ADMIN OVERVIEW & AUTOMATED REPORTING
// ============================================================================

app.get(
  '/api/admin/overview',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    try {
      const orgId = req.auth!.organization.id;

      const [orgClients, orgWebsites, orgActivities, orgRequests, orgInvoices] = await Promise.all([
        db.select().from(clients).where(eq(clients.organizationId, orgId)).orderBy(desc(clients.createdAt)),
        db.select().from(websites).where(eq(websites.organizationId, orgId)).orderBy(desc(websites.updatedAt)),
        db
          .select()
          .from(activityLogs)
          .where(eq(activityLogs.organizationId, orgId))
          .orderBy(desc(activityLogs.createdAt))
          .limit(20),
        db
          .select()
          .from(changeRequests)
          .innerJoin(websites, eq(changeRequests.websiteId, websites.id))
          .where(eq(websites.organizationId, orgId))
          .orderBy(desc(changeRequests.createdAt))
          .limit(10),
        db.select().from(invoices).where(eq(invoices.organizationId, orgId)),
      ]);

      const websiteIds = orgWebsites.map((w) => w.id);
      const recentDeployments =
        websiteIds.length > 0
          ? await db
              .select({
                id: deployments.id,
                websiteId: deployments.websiteId,
                triggeredByProfileId: deployments.triggeredByProfileId,
                provider: deployments.provider,
                status: deployments.status,
                commitSha: deployments.commitSha,
                liveUrl: deployments.liveUrl,
                logOutput: deployments.logOutput,
                errorMessage: deployments.errorMessage,
                createdAt: deployments.createdAt,
                completedAt: deployments.completedAt,
              })
              .from(deployments)
              .where(inArray(deployments.websiteId, websiteIds))
              .orderBy(desc(deployments.createdAt))
              .limit(12)
          : [];

      const activeWebsites = orgWebsites.filter((w) => w.status === 'active').length;
      const pendingWebsites = orgWebsites.filter((w) => w.status === 'pending').length;
      const attentionWebsites = orgWebsites.filter((w) => w.status === 'attention').length;
      const openChangeRequests = orgRequests.filter(
        (r) => r.change_requests.status === 'open' || r.change_requests.status === 'in_review'
      ).length;
      const sitesDownCount = orgWebsites.filter((w) => w.lastUptimeStatus === 'down').length;
      const thirtyDaysFromNow = Date.now() + 30 * 24 * 60 * 60 * 1000;
      const expiringSslCount = orgWebsites.filter(
        (w) => w.sslExpiresAt && new Date(w.sslExpiresAt).getTime() <= thirtyDaysFromNow
      ).length;
      const outstandingInvoices = orgInvoices.filter(
        (inv) => inv.status === 'pending' || inv.status === 'overdue'
      );

      return res.json({
        metrics: {
          totalClients: orgClients.length,
          totalWebsites: orgWebsites.length,
          activeWebsites,
          pendingWebsites,
          attentionWebsites,
          openChangeRequests,
          sitesDownCount,
          expiringSslCount,
          outstandingInvoicesCount: outstandingInvoices.length,
          outstandingAmountCents: outstandingInvoices.reduce((acc, inv) => acc + inv.amountCents, 0),
        },
        recentClients: orgClients.slice(0, 6),
        recentWebsites: orgWebsites.slice(0, 6),
        recentActivities: orgActivities,
        recentDeployments,
      });
    } catch (error) {
      console.error('Error loading admin overview:', error);
      return res.status(500).json({ error: 'Failed to load dashboard overview' });
    }
  }
);

app.get(
  '/api/admin/reports/export',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    try {
      const orgId = req.auth!.organization.id;
      const format = req.query.format === 'json' ? 'json' : 'csv';

      const [orgClients, orgWebsites, orgRequests] = await Promise.all([
        db.select().from(clients).where(eq(clients.organizationId, orgId)),
        db.select().from(websites).where(eq(websites.organizationId, orgId)),
        db
          .select()
          .from(changeRequests)
          .innerJoin(websites, eq(changeRequests.websiteId, websites.id))
          .where(eq(websites.organizationId, orgId)),
      ]);

      const clientMap = new Map(orgClients.map((c) => [c.id, c]));

      if (format === 'json') {
        return res.json({
          generatedAt: new Date().toISOString(),
          organization: req.auth!.organization.name,
          summary: {
            totalClients: orgClients.length,
            totalWebsites: orgWebsites.length,
            activeWebsites: orgWebsites.filter((w) => w.status === 'active').length,
            openChangeRequests: orgRequests.filter((r) => r.change_requests.status === 'open').length,
          },
          websites: orgWebsites.map((w) => ({
            id: w.id,
            name: w.name,
            domain: w.domain,
            liveUrl: w.liveUrl,
            clientBusiness: w.clientId ? clientMap.get(w.clientId)?.businessName || 'Unassigned' : 'Unassigned',
            hostingProvider: w.hostingProvider,
            status: w.status,
            lastPublishedAt: w.lastPublishedAt,
          })),
        });
      }

      const escapeCsv = (val: string | null | undefined) => {
        const s = String(val ?? '');
        if (s.includes(',') || s.includes('"') || s.includes('\n')) {
          return `"${s.replace(/"/g, '""')}"`;
        }
        return s;
      };

      const header = [
        'Website Name',
        'Client Business',
        'Client Contact',
        'Domain',
        'Live URL',
        'Hosting Provider',
        'Status',
        'Last Published At',
      ].join(',');

      const lines = orgWebsites.map((w) => {
        const c = w.clientId ? clientMap.get(w.clientId) : undefined;
        return [
          escapeCsv(w.name),
          escapeCsv(c?.businessName || 'Unassigned'),
          escapeCsv(c?.email || ''),
          escapeCsv(w.domain || ''),
          escapeCsv(w.liveUrl || ''),
          escapeCsv(w.hostingProvider),
          escapeCsv(w.status),
          escapeCsv(w.lastPublishedAt ? w.lastPublishedAt.toISOString() : 'Never'),
        ].join(',');
      });

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="webmanager-pro-report-${new Date().toISOString().slice(0, 10)}.csv"`
      );
      return res.send([header, ...lines].join('\n'));
    } catch (error) {
      console.error('Error generating report:', error);
      return res.status(500).json({ error: 'Failed to generate report' });
    }
  }
);

// ============================================================================
// CLIENT MANAGEMENT ROUTES
// ============================================================================

app.get(
  '/api/clients',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    try {
      const orgId = req.auth!.organization.id;
      const [orgClients, orgWebsites] = await Promise.all([
        db.select().from(clients).where(eq(clients.organizationId, orgId)).orderBy(desc(clients.createdAt)),
        db.select().from(websites).where(eq(websites.organizationId, orgId)),
      ]);

      const countByClient = new Map<string, number>();
      for (const site of orgWebsites) {
        if (site.clientId) {
          countByClient.set(site.clientId, (countByClient.get(site.clientId) || 0) + 1);
        }
      }

      return res.json(
        orgClients.map((c) => ({
          ...c,
          websiteCount: countByClient.get(c.id) || 0,
        }))
      );
    } catch (error) {
      console.error('Error fetching clients:', error);
      return res.status(500).json({ error: 'Failed to fetch clients' });
    }
  }
);

app.post(
  '/api/clients',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    try {
      if (!hasStaffPermission(req.auth!, 'manageClients')) {
        return res.status(403).json({ error: 'You do not have permission to add clients.' });
      }
      const {
        fullName,
        businessName,
        email,
        phone,
        address,
        country,
        notes,
        sendInvite,
        retainerPlan,
        monthlyHoursIncluded,
        monthlyFeeCents,
        currency,
        renewalDate,
        websiteName,
        websiteDomain,
        websiteLiveUrl,
      } = req.body ?? {};
      if (
        typeof fullName !== 'string' ||
        !fullName.trim() ||
        typeof businessName !== 'string' ||
        !businessName.trim() ||
        typeof email !== 'string' ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
      ) {
        return res.status(400).json({ error: 'Full name, business name, and a valid email are required.' });
      }

      const orgId = req.auth!.organization.id;
      const quota = await checkWorkspaceQuota(orgId, 'clients');
      if (!quota.allowed) {
        return res.status(402).json({
          error: `Your ${quota.planName} plan allows up to ${quota.limit} clients. Upgrade your plan in Billing to add more clients.`,
          upgradeRequired: true,
          ...quota,
        });
      }
      const normalizedEmail = email.trim().toLowerCase();

      const [created] = await db
        .insert(clients)
        .values({
          organizationId: orgId,
          fullName: fullName.trim().slice(0, 120),
          businessName: businessName.trim().slice(0, 160),
          email: normalizedEmail,
          phone: typeof phone === 'string' ? phone.trim().slice(0, 40) : null,
          address: typeof address === 'string' ? address.trim().slice(0, 240) || null : null,
          country:
            typeof country === 'string' && country.trim()
              ? country.trim().toUpperCase().slice(0, 4)
              : req.auth!.organization.country || 'US',
          notes: typeof notes === 'string' ? notes.trim().slice(0, 2000) : null,
          retainerPlan:
            typeof retainerPlan === 'string' && retainerPlan.trim()
              ? retainerPlan.trim().slice(0, 80)
              : 'Standard Care',
          monthlyHoursIncluded:
            typeof monthlyHoursIncluded === 'number' && Number.isFinite(monthlyHoursIncluded)
              ? Math.max(0, Math.round(monthlyHoursIncluded))
              : 4,
          monthlyFeeCents:
            typeof monthlyFeeCents === 'number' && Number.isFinite(monthlyFeeCents)
              ? Math.max(0, Math.round(monthlyFeeCents))
              : 0,
          currency:
            typeof currency === 'string' && /^[A-Z]{3}$/.test(currency.trim()) ? currency.trim() : 'KES',
          renewalDate:
            typeof renewalDate === 'string' && renewalDate.trim() && !Number.isNaN(Date.parse(renewalDate))
              ? new Date(renewalDate)
              : null,
          status: sendInvite ? 'pending' : 'active',
        })
        .returning();

      let createdWebsite: typeof websites.$inferSelect | null = null;
      const normalizedLiveUrl = normalizeHttpUrl(websiteLiveUrl);
      const trimmedDomain = typeof websiteDomain === 'string' ? websiteDomain.trim().slice(0, 180) : '';
      const trimmedSiteName = typeof websiteName === 'string' ? websiteName.trim().slice(0, 140) : '';
      if (trimmedSiteName || trimmedDomain || normalizedLiveUrl) {
        const siteTitle = trimmedSiteName || created.businessName;
        const [site] = await db
          .insert(websites)
          .values({
            organizationId: orgId,
            clientId: created.id,
            name: siteTitle,
            domain: trimmedDomain || null,
            liveUrl: normalizedLiveUrl,
            hostingProvider: normalizedLiveUrl ? 'custom_domain' : 'managed_hosting',
            status: normalizedLiveUrl ? 'active' : 'pending',
          })
          .returning();
        createdWebsite = site;

        await db.insert(deploymentConfigs).values({
          websiteId: site.id,
          provider: site.hostingProvider,
          branch: 'main',
          customDomain: site.domain,
        });

        if (site.domain) {
          await verifyAndPersistWebsiteDomain({
            websiteId: site.id,
            domain: site.domain,
            provider: site.hostingProvider,
            branch: 'main',
            targetHost: getTargetHostFromRequest(req),
          }).catch((err) => {
            console.error('Auto DNS verification error (client create):', err);
            return null;
          });
        }

        const starter = getStarterWebsiteFiles(site.name, site.domain);
        await db.insert(websiteFiles).values(
          starter.map((f) => ({
            websiteId: site.id,
            path: f.path,
            name: f.name,
            isDirectory: false,
            mimeType: f.mimeType,
            content: f.content,
            sizeBytes: Buffer.byteLength(f.content, 'utf8'),
            isPublished: false,
            updatedByProfileId: req.auth!.profile.id,
          }))
        );
      }

      let inviteUrl: string | null = null;
      let fullInviteUrl: string | null = null;
      let sharedAppLive: boolean | undefined;
      let emailSent = false;
      let emailNotice: string | undefined;
      if (sendInvite) {
        const token = generateInviteToken();
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
        await db.insert(invitations).values({
          organizationId: orgId,
          email: normalizedEmail,
          fullName: created.fullName,
          role: 'client',
          clientId: created.id,
          token,
          invitedByProfileId: req.auth!.profile.id,
          status: 'pending',
          expiresAt,
        });
        const portalTarget = await getPublicPortalBaseUrl(req);
        sharedAppLive = portalTarget.sharedLive;
        inviteUrl = `/invite/${token}`;
        fullInviteUrl = `${portalTarget.url}${inviteUrl}`;
        const emailResult = await sendTransactionalEmail({
          to: normalizedEmail,
          ...buildInviteEmailPayload({
            recipientName: created.fullName,
            organizationName: req.auth!.organization.name,
            roleLabel: 'Client Portal User',
            inviteUrl: fullInviteUrl,
            websiteName: createdWebsite?.name || null,
          }),
        });
        emailSent = emailResult.sent;
        emailNotice =
          emailResult.sent && !portalTarget.sharedLive
            ? 'Sent with your Dev URL (you can open it in your signed-in browser; click Share in Google AI Studio so external clients can open links).'
            : emailResult.reason;
      }

      await logActivity({
        organizationId: orgId,
        actorProfileId: req.auth!.profile.id,
        clientId: created.id,
        action: 'client.created',
        entityType: 'client',
        entityId: created.id,
        details: {
          businessName: created.businessName,
          email: created.email,
          websiteId: createdWebsite?.id || null,
        },
      });

      return res.status(201).json({
        client: created,
        website: createdWebsite,
        inviteUrl,
        fullInviteUrl,
        sharedAppLive,
        emailSent,
        emailNotice,
      });
    } catch (error) {
      console.error('Error creating client:', error);
      return res.status(500).json({ error: 'Failed to create client' });
    }
  }
);

app.post(
  '/api/clients/bulk-import',
  sensitiveActionRateLimitMiddleware,
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    try {
      if (!hasStaffPermission(req.auth!, 'manageClients')) {
        return res.status(403).json({ error: 'Insufficient permissions to import clients.' });
      }
      const rawRows = Array.isArray(req.body?.clients) ? req.body.clients : [];
      const sendInvites = req.body?.sendInvites !== false;
      if (rawRows.length === 0) {
        return res.status(400).json({ error: 'Provide at least one client row to import.' });
      }
      if (rawRows.length > 100) {
        return res.status(400).json({ error: 'Maximum 100 clients per bulk import.' });
      }

      const orgId = req.auth!.organization.id;
      const existingRows = await db
        .select({ email: clients.email })
        .from(clients)
        .where(eq(clients.organizationId, orgId));
      const seenEmails = new Set(existingRows.map((c) => c.email.toLowerCase()));

      const portalTarget = await getPublicPortalBaseUrl(req);
      const publicBase = portalTarget.url;
      let importedCount = 0;
      let skippedCount = 0;
      let emailedCount = 0;
      const results: Array<{
        fullName: string;
        businessName: string;
        email: string;
        status: 'created' | 'skipped';
        reason?: string;
        inviteUrl?: string | null;
        fullInviteUrl?: string | null;
        emailSent?: boolean;
        emailNotice?: string;
      }> = [];

      for (const row of rawRows) {
        const fullName = typeof row?.fullName === 'string' ? row.fullName.trim().slice(0, 120) : '';
        const businessName =
          typeof row?.businessName === 'string' && row.businessName.trim()
            ? row.businessName.trim().slice(0, 160)
            : fullName;
        const email = typeof row?.email === 'string' ? row.email.trim().toLowerCase() : '';
        const phone = typeof row?.phone === 'string' ? row.phone.trim().slice(0, 40) : null;
        const websiteName = typeof row?.websiteName === 'string' ? row.websiteName.trim().slice(0, 140) : '';
        const websiteDomain = typeof row?.websiteDomain === 'string' ? row.websiteDomain.trim().slice(0, 180) : '';
        const websiteLiveUrl = normalizeHttpUrl(row?.websiteLiveUrl);

        if (!fullName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          skippedCount++;
          results.push({
            fullName: fullName || '(missing name)',
            businessName: businessName || '(missing business)',
            email: email || '(invalid email)',
            status: 'skipped',
            reason: 'Missing name or valid email',
          });
          continue;
        }

        if (seenEmails.has(email)) {
          skippedCount++;
          results.push({
            fullName,
            businessName,
            email,
            status: 'skipped',
            reason: 'Client email already exists',
          });
          continue;
        }
        seenEmails.add(email);

        const [created] = await db
          .insert(clients)
          .values({
            organizationId: orgId,
            fullName,
            businessName,
            email,
            phone: phone || null,
            status: sendInvites ? 'pending' : 'active',
          })
          .returning();

        let createdSiteName: string | null = null;
        if (websiteName || websiteDomain || websiteLiveUrl) {
          let derivedDomain = websiteDomain || null;
          if (!derivedDomain && websiteLiveUrl) {
            try {
              derivedDomain = new URL(websiteLiveUrl).hostname;
            } catch {
              derivedDomain = null;
            }
          }
          const siteTitle = websiteName || businessName;
          const [site] = await db
            .insert(websites)
            .values({
              organizationId: orgId,
              clientId: created.id,
              name: siteTitle,
              domain: derivedDomain,
              liveUrl: websiteLiveUrl,
              hostingProvider: websiteLiveUrl ? 'custom_domain' : 'managed_hosting',
              status: websiteLiveUrl ? 'active' : 'pending',
            })
            .returning();
          createdSiteName = site.name;

          await db.insert(deploymentConfigs).values({
            websiteId: site.id,
            provider: site.hostingProvider,
            branch: 'main',
            customDomain: site.domain,
          });

          if (site.domain) {
            await verifyAndPersistWebsiteDomain({
              websiteId: site.id,
              domain: site.domain,
              provider: site.hostingProvider,
              branch: 'main',
              targetHost: getTargetHostFromRequest(req),
            }).catch((err) => {
              console.error('Auto DNS verification error (bulk import):', err);
              return null;
            });
          }
        }

        let inviteUrl: string | null = null;
        let fullInviteUrl: string | null = null;
        let emailSent = false;
        let emailNotice: string | undefined;

        if (sendInvites) {
          const token = generateInviteToken();
          const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
          await db.insert(invitations).values({
            organizationId: orgId,
            email,
            fullName: created.fullName,
            role: 'client',
            clientId: created.id,
            token,
            invitedByProfileId: req.auth!.profile.id,
            status: 'pending',
            expiresAt,
          });
          inviteUrl = `/invite/${token}`;
          fullInviteUrl = `${publicBase}${inviteUrl}`;
          const emailRes = await sendTransactionalEmail({
            to: email,
            ...buildInviteEmailPayload({
              recipientName: created.fullName,
              organizationName: req.auth!.organization.name,
              roleLabel: 'Client Portal User',
              inviteUrl: fullInviteUrl,
              websiteName: createdSiteName,
            }),
          });
          emailSent = emailRes.sent;
          emailNotice =
            emailRes.sent && !portalTarget.sharedLive
              ? 'Sent with Dev URL (click Share in AI Studio for external client access).'
              : emailRes.reason;
          if (emailSent) emailedCount++;
        }

        importedCount++;
        results.push({
          fullName: created.fullName,
          businessName: created.businessName,
          email: created.email,
          status: 'created',
          inviteUrl,
          fullInviteUrl,
          emailSent,
          emailNotice,
        });
      }

      await logActivity({
        organizationId: orgId,
        actorProfileId: req.auth!.profile.id,
        action: 'clients.bulk_imported',
        entityType: 'client',
        details: { importedCount, skippedCount, emailedCount },
      });

      return res.status(201).json({
        importedCount,
        skippedCount,
        emailedCount,
        sharedAppLive: portalTarget.sharedLive,
        results,
      });
    } catch (error) {
      console.error('Error bulk importing clients:', error);
      return res.status(500).json({ error: 'Failed to bulk import clients' });
    }
  }
);

app.get(
  '/api/clients/:id',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    try {
      const clientId = String(req.params.id);
      if (!isValidUuid(clientId)) return res.status(400).json({ error: 'Invalid client ID.' });
      const orgId = req.auth!.organization.id;
      const rows = await db
        .select()
        .from(clients)
        .where(and(eq(clients.id, clientId), eq(clients.organizationId, orgId)));
      if (rows.length === 0) return res.status(404).json({ error: 'Client not found' });

      const [clientWebsites, clientLogs, clientInvites] = await Promise.all([
        db.select().from(websites).where(and(eq(websites.clientId, clientId), eq(websites.organizationId, orgId))),
        db
          .select()
          .from(activityLogs)
          .where(and(eq(activityLogs.clientId, clientId), eq(activityLogs.organizationId, orgId)))
          .orderBy(desc(activityLogs.createdAt))
          .limit(25),
        db
          .select()
          .from(invitations)
          .where(and(eq(invitations.clientId, clientId), eq(invitations.organizationId, orgId)))
          .orderBy(desc(invitations.createdAt)),
      ]);

      return res.json({
        client: rows[0],
        websites: clientWebsites,
        activities: clientLogs,
        invitations: clientInvites,
      });
    } catch (error) {
      console.error('Error reading client:', error);
      return res.status(500).json({ error: 'Failed to fetch client profile' });
    }
  }
);

app.patch(
  '/api/clients/:id',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    try {
      if (!hasStaffPermission(req.auth!, 'manageClients')) {
        return res.status(403).json({ error: 'Insufficient permissions to edit clients.' });
      }
      const clientId = String(req.params.id);
      if (!isValidUuid(clientId)) return res.status(400).json({ error: 'Invalid client ID.' });
      const orgId = req.auth!.organization.id;
      const existingRows = await db
        .select()
        .from(clients)
        .where(and(eq(clients.id, clientId), eq(clients.organizationId, orgId)));
      if (existingRows.length === 0) return res.status(404).json({ error: 'Client not found' });

      const existing = existingRows[0];
      const {
        fullName,
        businessName,
        email,
        phone,
        address,
        country,
        status,
        notes,
        retainerPlan,
        monthlyHoursIncluded,
        hoursUsedThisMonth,
        monthlyFeeCents,
        currency,
        renewalDate,
      } = req.body ?? {};
      const validStatuses = ['active', 'suspended', 'pending', 'archived'];

      const [updated] = await db
        .update(clients)
        .set({
          fullName: typeof fullName === 'string' && fullName.trim() ? fullName.trim() : existing.fullName,
          businessName:
            typeof businessName === 'string' && businessName.trim() ? businessName.trim() : existing.businessName,
          email:
            typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
              ? email.trim().toLowerCase()
              : existing.email,
          phone: typeof phone === 'string' ? phone.trim() || null : existing.phone,
          address: typeof address === 'string' ? address.trim().slice(0, 240) || null : existing.address,
          country:
            typeof country === 'string' && country.trim()
              ? country.trim().toUpperCase().slice(0, 4)
              : existing.country,
          status: typeof status === 'string' && validStatuses.includes(status) ? status : existing.status,
          notes: typeof notes === 'string' ? notes.trim() : existing.notes,
          retainerPlan:
            typeof retainerPlan === 'string' && retainerPlan.trim()
              ? retainerPlan.trim().slice(0, 80)
              : existing.retainerPlan,
          monthlyHoursIncluded:
            typeof monthlyHoursIncluded === 'number' && Number.isFinite(monthlyHoursIncluded)
              ? Math.max(0, Math.round(monthlyHoursIncluded))
              : existing.monthlyHoursIncluded,
          hoursUsedThisMonth:
            typeof hoursUsedThisMonth === 'number' && Number.isFinite(hoursUsedThisMonth)
              ? Math.max(0, Math.round(hoursUsedThisMonth))
              : existing.hoursUsedThisMonth,
          monthlyFeeCents:
            typeof monthlyFeeCents === 'number' && Number.isFinite(monthlyFeeCents)
              ? Math.max(0, Math.round(monthlyFeeCents))
              : existing.monthlyFeeCents,
          currency:
            typeof currency === 'string' && /^[A-Z]{3}$/.test(currency.trim())
              ? currency.trim()
              : existing.currency,
          renewalDate:
            renewalDate === null || renewalDate === ''
              ? null
              : typeof renewalDate === 'string' && !Number.isNaN(Date.parse(renewalDate))
              ? new Date(renewalDate)
              : existing.renewalDate,
          updatedAt: new Date(),
        })
        .where(eq(clients.id, clientId))
        .returning();

      if (updated.profileId && typeof status === 'string' && validStatuses.includes(status)) {
        await db
          .update(profiles)
          .set({ status: status === 'suspended' ? 'suspended' : 'active', updatedAt: new Date() })
          .where(eq(profiles.id, updated.profileId));
      }

      await logActivity({
        organizationId: orgId,
        actorProfileId: req.auth!.profile.id,
        clientId: updated.id,
        action: status !== existing.status ? `client.status_${updated.status}` : 'client.updated',
        entityType: 'client',
        entityId: updated.id,
        details: { businessName: updated.businessName, status: updated.status },
      });

      return res.json(updated);
    } catch (error) {
      console.error('Error updating client:', error);
      return res.status(500).json({ error: 'Failed to update client' });
    }
  }
);

app.post(
  '/api/clients/:id/invite',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    try {
      const clientId = String(req.params.id);
      if (!isValidUuid(clientId)) return res.status(400).json({ error: 'Invalid client ID.' });
      const orgId = req.auth!.organization.id;
      const rows = await db
        .select()
        .from(clients)
        .where(and(eq(clients.id, clientId), eq(clients.organizationId, orgId)));
      if (rows.length === 0) return res.status(404).json({ error: 'Client not found' });

      const client = rows[0];
      const token = generateInviteToken();
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

      const [invite] = await db
        .insert(invitations)
        .values({
          organizationId: orgId,
          email: client.email.toLowerCase(),
          fullName: client.fullName,
          role: 'client',
          clientId: client.id,
          token,
          invitedByProfileId: req.auth!.profile.id,
          status: 'pending',
          expiresAt,
        })
        .returning();

      const portalTarget = await getPublicPortalBaseUrl(req);
      const invitePath = `/invite/${token}`;
      const fullInviteUrl = `${portalTarget.url}${invitePath}`;
      const emailResult = await sendTransactionalEmail({
        to: client.email.toLowerCase(),
        ...buildInviteEmailPayload({
          recipientName: client.fullName,
          organizationName: req.auth!.organization.name,
          roleLabel: 'Client Portal User',
          inviteUrl: fullInviteUrl,
        }),
      });

      await logActivity({
        organizationId: orgId,
        actorProfileId: req.auth!.profile.id,
        clientId: client.id,
        action: 'client.invited',
        entityType: 'invitation',
        entityId: invite.id,
        details: { email: client.email, emailSent: emailResult.sent },
      });

      return res.status(201).json({
        invitation: invite,
        invitePath,
        fullInviteUrl,
        sharedAppLive: portalTarget.sharedLive,
        emailSent: emailResult.sent,
        emailNotice:
          emailResult.sent && !portalTarget.sharedLive
            ? 'Sent with your Dev URL (you can open it in your signed-in browser; click Share in Google AI Studio so external clients can open links).'
            : emailResult.reason,
      });
    } catch (error) {
      console.error('Error inviting client:', error);
      return res.status(500).json({ error: 'Failed to create client invitation' });
    }
  }
);

app.get('/api/clients/:id/maintenance-report', requireAuth, async (req: AuthRequest, res) => {
  try {
    const clientId = String(req.params.id);
    if (!isValidUuid(clientId)) return res.status(400).json({ error: 'Invalid client ID.' });
    const { organization, membership, clientRecord } = req.auth!;
    const isAdminOrStaff = ['super_admin', 'agency_admin', 'staff'].includes(membership.role);

    if (!isAdminOrStaff && (!clientRecord || clientRecord.id !== clientId)) {
      await recordUnauthorizedAccess({
        req,
        organizationId: organization.id,
        actorProfileId: req.auth!.profile.id,
        reason: 'Attempted unauthorized access to another client maintenance report.',
      });
      return res.status(403).json({ error: 'Access denied to this maintenance report.' });
    }

    const [client] = await db
      .select()
      .from(clients)
      .where(and(eq(clients.id, clientId), eq(clients.organizationId, organization.id)));
    if (!client) return res.status(404).json({ error: 'Client not found' });

    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const monthLabel = now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

    const clientWebsites = await db
      .select()
      .from(websites)
      .where(and(eq(websites.clientId, client.id), eq(websites.organizationId, organization.id)));

    const siteIds = clientWebsites.map((w) => w.id);
    const [siteDeployments, clientRequests, recentLogs] = await Promise.all([
      siteIds.length > 0
        ? db
            .select()
            .from(deployments)
            .where(inArray(deployments.websiteId, siteIds))
            .orderBy(desc(deployments.createdAt))
        : Promise.resolve([]),
      db
        .select()
        .from(changeRequests)
        .where(eq(changeRequests.clientId, client.id))
        .orderBy(desc(changeRequests.createdAt)),
      db
        .select()
        .from(activityLogs)
        .where(and(eq(activityLogs.clientId, client.id), eq(activityLogs.organizationId, organization.id)))
        .orderBy(desc(activityLogs.createdAt))
        .limit(40),
    ]);

    const monthlyDeployments = siteDeployments.filter((d) => d.createdAt >= monthStart);
    const monthlyResolved = clientRequests.filter(
      (r) => (r.status === 'resolved' || r.status === 'closed') && r.updatedAt >= monthStart
    );
    const openRequests = clientRequests.filter((r) => !['resolved', 'closed'].includes(r.status));

    return res.json({
      generatedAt: now.toISOString(),
      monthLabel,
      agencyName: organization.name,
      client,
      summary: {
        totalWebsites: clientWebsites.length,
        activeWebsites: clientWebsites.filter((w) => w.status === 'active').length,
        deploymentsThisMonth: monthlyDeployments.filter((d) => d.status === 'published').length,
        resolvedRequestsThisMonth: monthlyResolved.length,
        openRequestsCount: openRequests.length,
      },
      websites: clientWebsites.map((w) => ({
        id: w.id,
        name: w.name,
        domain: w.domain,
        liveUrl: w.liveUrl,
        status: w.status,
        lastPublishedAt: w.lastPublishedAt,
      })),
      recentDeployments: siteDeployments.slice(0, 10).map((d) => ({
        id: d.id,
        websiteId: d.websiteId,
        provider: d.provider,
        status: d.status,
        liveUrl: d.liveUrl,
        createdAt: d.createdAt,
      })),
      recentRequests: clientRequests.slice(0, 10),
      recentActivities: recentLogs.slice(0, 15),
    });
  } catch (error) {
    console.error('Error building maintenance report:', error);
    return res.status(500).json({ error: 'Failed to generate maintenance report' });
  }
});

// ============================================================================
// WEBSITE MANAGEMENT ROUTES (Admin + Scoped Client Access)
// ============================================================================

app.get('/api/websites', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { organization, membership, clientRecord, profile } = req.auth!;
    const orgClients = await db
      .select()
      .from(clients)
      .where(eq(clients.organizationId, organization.id));
    const clientMap = new Map(orgClients.map((c) => [c.id, c]));

    let rows: (typeof websites.$inferSelect)[] = [];
    if (['super_admin', 'agency_admin', 'staff'].includes(membership.role)) {
      rows = await db
        .select()
        .from(websites)
        .where(eq(websites.organizationId, organization.id))
        .orderBy(desc(websites.updatedAt));
    } else {
      const memberSiteIds = (
        await db
          .select({ websiteId: websiteMembers.websiteId })
          .from(websiteMembers)
          .where(eq(websiteMembers.profileId, profile.id))
      ).map((m) => m.websiteId);

      const conditions = [];
      if (clientRecord) conditions.push(eq(websites.clientId, clientRecord.id));
      if (memberSiteIds.length > 0) conditions.push(inArray(websites.id, memberSiteIds));

      if (conditions.length > 0) {
        rows = await db
          .select()
          .from(websites)
          .where(and(eq(websites.organizationId, organization.id), or(...conditions)))
          .orderBy(desc(websites.updatedAt));
      }
    }

    const websiteIds = rows.map((w) => w.id);
    const configRows =
      websiteIds.length > 0
        ? await db
            .select()
            .from(deploymentConfigs)
            .where(inArray(deploymentConfigs.websiteId, websiteIds))
        : [];
    const configMap = new Map(configRows.map((c) => [c.websiteId, c]));
    const defaultTargetHost = getTargetHostFromRequest(req);

    return res.json(
      rows.map((w) => ({
        ...w,
        liveUrl: w.liveUrl ? normalizeHttpUrl(w.liveUrl) || w.liveUrl : null,
        clientName: w.clientId ? clientMap.get(w.clientId)?.businessName || null : null,
        domainStatus: buildWebsiteDomainStatus(w, configMap.get(w.id), defaultTargetHost),
      }))
    );
  } catch (error) {
    console.error('Error fetching websites:', error);
    return res.status(500).json({ error: 'Failed to fetch websites' });
  }
});

app.post(
  '/api/websites',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    try {
      if (!hasStaffPermission(req.auth!, 'manageWebsites')) {
        return res.status(403).json({ error: 'Insufficient permissions to create websites.' });
      }
      const {
        name,
        clientId,
        domain,
        liveUrl,
        repositoryUrl,
        hostingProvider,
        hostingType,
        hostingAccountId,
        category,
        expiresAt,
        monitoringIntervalMinutes,
        description,
        scaffoldStarter,
        hideSecrets,
      } = req.body ?? {};
      if (typeof name !== 'string' || !name.trim()) {
        return res.status(400).json({ error: 'Website name is required.' });
      }

      const orgId = req.auth!.organization.id;
      const quota = await checkWorkspaceQuota(orgId, 'websites');
      if (!quota.allowed) {
        return res.status(402).json({
          error: `Your ${quota.planName} plan allows up to ${quota.limit} websites. Upgrade your plan in Billing to add more websites.`,
          upgradeRequired: true,
          ...quota,
        });
      }
      let validClientId: string | null = null;
      if (typeof clientId === 'string' && clientId.trim()) {
        const foundClient = await db
          .select()
          .from(clients)
          .where(and(eq(clients.id, clientId.trim()), eq(clients.organizationId, orgId)));
        if (foundClient.length === 0) {
          return res.status(400).json({ error: 'Selected client does not belong to this organization.' });
        }
        validClientId = foundClient[0].id;
      }

      const safeProvider =
        typeof hostingProvider === 'string' &&
        ['managed_hosting', 'github_pages', 'custom_domain', 'vercel', 'netlify', 'cpanel', 'vps', 'other'].includes(
          hostingProvider
        )
          ? hostingProvider
          : 'managed_hosting';

      const safeHostingType =
        typeof hostingType === 'string' &&
        ['managed', 'shared', 'vps', 'static', 'serverless'].includes(hostingType)
          ? hostingType
          : 'managed';

      const safeCategory =
        typeof category === 'string' &&
        ['business', 'ecommerce', 'saas', 'portfolio', 'landing', 'blog'].includes(category)
          ? category
          : 'business';

      const [site] = await db
        .insert(websites)
        .values({
          organizationId: orgId,
          clientId: validClientId,
          name: name.trim().slice(0, 140),
          domain: typeof domain === 'string' ? domain.trim().slice(0, 180) || null : null,
          liveUrl: normalizeHttpUrl(liveUrl),
          repositoryUrl: normalizeHttpUrl(repositoryUrl),
          hostingProvider: safeProvider,
          hostingType: safeHostingType,
          hostingAccountId:
            typeof hostingAccountId === 'string' && isValidUuid(hostingAccountId)
              ? hostingAccountId
              : null,
          category: safeCategory,
          expiresAt:
            typeof expiresAt === 'string' && !Number.isNaN(Date.parse(expiresAt))
              ? new Date(expiresAt)
              : null,
          monitoringIntervalMinutes:
            typeof monitoringIntervalMinutes === 'number' && Number.isFinite(monitoringIntervalMinutes)
              ? Math.max(5, Math.min(1440, Math.round(monitoringIntervalMinutes)))
              : 15,
          status: 'pending',
          description: typeof description === 'string' ? description.trim().slice(0, 1000) || null : null,
          hideSecrets: typeof hideSecrets === 'boolean' ? hideSecrets : true,
        })
        .returning();

      await db.insert(deploymentConfigs).values({
        websiteId: site.id,
        provider: safeProvider,
        branch: safeProvider === 'github_pages' ? 'gh-pages' : 'main',
        customDomain: site.domain,
      });

      const domainStatus = site.domain
        ? await verifyAndPersistWebsiteDomain({
            websiteId: site.id,
            domain: site.domain,
            provider: safeProvider,
            branch: safeProvider === 'github_pages' ? 'gh-pages' : 'main',
            targetHost: getTargetHostFromRequest(req),
          }).catch((err) => {
            console.error('Auto DNS verification error (website create):', err);
            return null;
          })
        : null;

      if (scaffoldStarter !== false) {
        const starter = getStarterWebsiteFiles(site.name, site.domain);
        await db.insert(websiteFiles).values(
          starter.map((f) => ({
            websiteId: site.id,
            path: f.path,
            name: f.name,
            isDirectory: false,
            mimeType: f.mimeType,
            content: f.content,
            sizeBytes: Buffer.byteLength(f.content, 'utf8'),
            isPublished: false,
            updatedByProfileId: req.auth!.profile.id,
          }))
        );
      }

      await logActivity({
        organizationId: orgId,
        actorProfileId: req.auth!.profile.id,
        clientId: validClientId,
        websiteId: site.id,
        action: 'website.created',
        entityType: 'website',
        entityId: site.id,
        details: {
          name: site.name,
          hostingProvider: site.hostingProvider,
          domain: site.domain,
          domainVerified: domainStatus?.verified ?? false,
        },
      });

      return res.status(201).json({ ...site, domainStatus });
    } catch (error) {
      console.error('Error creating website:', error);
      return res.status(500).json({ error: 'Failed to create website' });
    }
  }
);

app.get('/api/websites/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access) return res.status(404).json({ error: 'Website not found or access denied' });

    const { website, canEditFiles, canInviteCollaborators, accessLevel } = access;
    const [clientRows, repoRows, configRows, deploymentRows, collaboratorRows, collaboratorInvites] =
      await Promise.all([
        website.clientId
          ? db.select().from(clients).where(eq(clients.id, website.clientId))
          : Promise.resolve([]),
        db.select().from(websiteRepositories).where(eq(websiteRepositories.websiteId, website.id)),
        db.select().from(deploymentConfigs).where(eq(deploymentConfigs.websiteId, website.id)),
        db
          .select({
            id: deployments.id,
            websiteId: deployments.websiteId,
            triggeredByProfileId: deployments.triggeredByProfileId,
            provider: deployments.provider,
            status: deployments.status,
            commitSha: deployments.commitSha,
            liveUrl: deployments.liveUrl,
            logOutput: deployments.logOutput,
            errorMessage: deployments.errorMessage,
            createdAt: deployments.createdAt,
            completedAt: deployments.completedAt,
            snapshotFileCount: sql<number>`coalesce(jsonb_array_length(${deployments.snapshotFilesJson}), 0)`,
          })
          .from(deployments)
          .where(eq(deployments.websiteId, website.id))
          .orderBy(desc(deployments.createdAt))
          .limit(15),
        db
          .select({
            id: websiteMembers.id,
            profileId: websiteMembers.profileId,
            accessLevel: websiteMembers.accessLevel,
            createdAt: websiteMembers.createdAt,
            fullName: profiles.fullName,
            email: profiles.email,
            role: profiles.role,
          })
          .from(websiteMembers)
          .innerJoin(profiles, eq(websiteMembers.profileId, profiles.id))
          .where(eq(websiteMembers.websiteId, website.id))
          .orderBy(desc(websiteMembers.createdAt)),
        db
          .select()
          .from(invitations)
          .where(and(eq(invitations.websiteId, website.id), eq(invitations.status, 'pending')))
          .orderBy(desc(invitations.createdAt)),
      ]);

    return res.json({
      website: {
        ...website,
        liveUrl: website.liveUrl ? normalizeHttpUrl(website.liveUrl) || website.liveUrl : null,
      },
      canEditFiles,
      canInviteCollaborators,
      accessLevel,
      client: clientRows[0] ?? null,
      repository: repoRows[0] ? sanitizeRepositoryRow(repoRows[0]) : null,
      deploymentConfig: configRows[0] ?? null,
      deployments: deploymentRows.map((row) => ({
        ...row,
        hasSnapshot: Number(row.snapshotFileCount || 0) > 0,
        snapshotFileCount: Number(row.snapshotFileCount || 0),
      })),
      collaborators: collaboratorRows,
      collaboratorInvites: canInviteCollaborators
        ? collaboratorInvites
        : collaboratorInvites.map(({ token: _t, ...rest }) => rest),
      hostingRootDomain: getConfiguredHostingRootDomain(),
    });
  } catch (error) {
    console.error('Error reading website detail:', error);
    return res.status(500).json({ error: 'Failed to load website details' });
  }
});

app.patch(
  '/api/websites/:id',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    try {
      const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
      if (!access || !access.canEditFiles) {
        return res.status(403).json({ error: 'Insufficient permissions to modify this website' });
      }
      const existing = access.website;
      const {
        name,
        clientId,
        domain,
        liveUrl,
        repositoryUrl,
        hostingProvider,
        hostingType,
        hostingAccountId,
        category,
        expiresAt,
        monitoringIntervalMinutes,
        status,
        description,
        clientCanEdit,
        clientCanInviteCollaborators,
        hideSecrets,
      } = req.body ?? {};

      const validStatuses = ['active', 'pending', 'attention', 'archived', 'suspended'];
      const validProviders = [
        'managed_hosting',
        'github_pages',
        'custom_domain',
        'vercel',
        'netlify',
        'cpanel',
        'vps',
        'other',
      ];
      const validHostingTypes = ['managed', 'shared', 'vps', 'static', 'serverless'];
      const validCategories = ['business', 'ecommerce', 'saas', 'portfolio', 'landing', 'blog'];

      let nextClientId = existing.clientId;
      if (clientId !== undefined) {
        if (clientId === null || clientId === '') {
          nextClientId = null;
        } else {
          const found = await db
            .select()
            .from(clients)
            .where(and(eq(clients.id, String(clientId)), eq(clients.organizationId, req.auth!.organization.id)));
          if (found.length === 0) return res.status(400).json({ error: 'Invalid client assignment' });
          nextClientId = found[0].id;
        }
      }

      const [updated] = await db
        .update(websites)
        .set({
          name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 140) : existing.name,
          clientId: nextClientId,
          domain: typeof domain === 'string' ? domain.trim() || null : existing.domain,
          liveUrl:
            typeof liveUrl === 'string'
              ? liveUrl.trim() === ''
                ? null
                : normalizeHttpUrl(liveUrl) || existing.liveUrl
              : existing.liveUrl,
          repositoryUrl:
            typeof repositoryUrl === 'string'
              ? repositoryUrl.trim() === ''
                ? null
                : normalizeHttpUrl(repositoryUrl) || existing.repositoryUrl
              : existing.repositoryUrl,
          hostingProvider:
            typeof hostingProvider === 'string' && validProviders.includes(hostingProvider)
              ? hostingProvider
              : existing.hostingProvider,
          hostingType:
            typeof hostingType === 'string' && validHostingTypes.includes(hostingType)
              ? hostingType
              : existing.hostingType,
          hostingAccountId:
            hostingAccountId === null || hostingAccountId === ''
              ? null
              : typeof hostingAccountId === 'string' && isValidUuid(hostingAccountId)
              ? hostingAccountId
              : existing.hostingAccountId,
          category:
            typeof category === 'string' && validCategories.includes(category)
              ? category
              : existing.category,
          expiresAt:
            expiresAt === null || expiresAt === ''
              ? null
              : typeof expiresAt === 'string' && !Number.isNaN(Date.parse(expiresAt))
              ? new Date(expiresAt)
              : existing.expiresAt,
          monitoringIntervalMinutes:
            typeof monitoringIntervalMinutes === 'number' && Number.isFinite(monitoringIntervalMinutes)
              ? Math.max(5, Math.min(1440, Math.round(monitoringIntervalMinutes)))
              : existing.monitoringIntervalMinutes,
          status:
            typeof status === 'string' && validStatuses.includes(status) ? status : existing.status,
          description: typeof description === 'string' ? description.trim() : existing.description,
          clientCanEdit:
            typeof clientCanEdit === 'boolean' ? clientCanEdit : existing.clientCanEdit,
          clientCanInviteCollaborators:
            typeof clientCanInviteCollaborators === 'boolean'
              ? clientCanInviteCollaborators
              : existing.clientCanInviteCollaborators,
          hideSecrets:
            typeof hideSecrets === 'boolean' ? hideSecrets : existing.hideSecrets,
          updatedAt: new Date(),
        })
        .where(eq(websites.id, existing.id))
        .returning();

      const syncDeploymentProviders = [
        'managed_hosting',
        'github_pages',
        'vercel',
        'custom_domain',
        'other',
      ];
      if (
        updated.hostingProvider !== existing.hostingProvider &&
        syncDeploymentProviders.includes(updated.hostingProvider)
      ) {
        const nextBranch = updated.hostingProvider === 'github_pages' ? 'gh-pages' : 'main';
        await db
          .insert(deploymentConfigs)
          .values({
            websiteId: updated.id,
            provider: updated.hostingProvider,
            branch: nextBranch,
            customDomain: updated.domain,
          })
          .onConflictDoUpdate({
            target: deploymentConfigs.websiteId,
            set: {
              provider: updated.hostingProvider,
              ...(updated.hostingProvider === 'vercel' || updated.hostingProvider === 'managed_hosting'
                ? { branch: 'main' }
                : {}),
              updatedAt: new Date(),
            },
          });
      }

      let domainStatus: DomainDnsSnapshot | null = null;
      if (domain !== undefined) {
        if (updated.domain && updated.domain !== existing.domain) {
          domainStatus = await verifyAndPersistWebsiteDomain({
            websiteId: updated.id,
            domain: updated.domain,
            provider: updated.hostingProvider,
            targetHost: getTargetHostFromRequest(req),
          }).catch((err) => {
            console.error('Auto DNS verification error (website update):', err);
            return null;
          });
        } else if (!updated.domain) {
          await db
            .update(deploymentConfigs)
            .set({
              customDomain: null,
              domainVerified: false,
              domainVerificationResult: null,
              domainCheckedAt: null,
              domainDnsRecordsJson: null,
              updatedAt: new Date(),
            })
            .where(eq(deploymentConfigs.websiteId, updated.id));
        }
      }

      await logActivity({
        organizationId: req.auth!.organization.id,
        actorProfileId: req.auth!.profile.id,
        clientId: updated.clientId,
        websiteId: updated.id,
        action: 'website.updated',
        entityType: 'website',
        entityId: updated.id,
        details: {
          name: updated.name,
          status: updated.status,
          clientCanEdit: updated.clientCanEdit,
          clientCanInviteCollaborators: updated.clientCanInviteCollaborators,
          hideSecrets: updated.hideSecrets,
        },
      });

      return res.json({ ...updated, domainStatus });
    } catch (error) {
      console.error('Error updating website:', error);
      return res.status(500).json({ error: 'Failed to update website' });
    }
  }
);

// ============================================================================
// WEBSITE SECRETS VAULT & EXPOSURE PROTECTION ROUTES
// ============================================================================

app.get('/api/websites/:id/secrets', requireAuth, async (req: AuthRequest, res) => {
  try {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access) return res.status(404).json({ error: 'Website not found or access denied' });

    const rows = await db
      .select({
        id: websiteSecrets.id,
        websiteId: websiteSecrets.websiteId,
        keyName: websiteSecrets.keyName,
        category: websiteSecrets.category,
        maskedPreview: websiteSecrets.maskedPreview,
        description: websiteSecrets.description,
        sourcePath: websiteSecrets.sourcePath,
        createdAt: websiteSecrets.createdAt,
        updatedAt: websiteSecrets.updatedAt,
      })
      .from(websiteSecrets)
      .where(eq(websiteSecrets.websiteId, access.website.id))
      .orderBy(websiteSecrets.keyName);

    const isAgencyAdmin = ['super_admin', 'agency_admin'].includes(req.auth!.membership.role);
    const isAgencyStaff = req.auth!.membership.role === 'staff';
    const canManageSecrets = isAgencyAdmin || isAgencyStaff || access.canEditFiles;

    return res.json({
      hideSecrets: access.website.hideSecrets !== false,
      canManageSecrets,
      canRevealSecrets: isAgencyAdmin,
      secrets: rows,
    });
  } catch (error) {
    console.error('Error listing website secrets:', error);
    return res.status(500).json({ error: 'Failed to load website secrets.' });
  }
});

app.post(
  '/api/websites/:id/secrets',
  sensitiveActionRateLimitMiddleware,
  requireAuth,
  async (req: AuthRequest, res) => {
    try {
      const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
      if (!access) return res.status(404).json({ error: 'Website not found' });

      const isAgencyActor = ['super_admin', 'agency_admin', 'staff'].includes(req.auth!.membership.role);
      if (!isAgencyActor && !access.canEditFiles) {
        return res.status(403).json({ error: 'Insufficient permissions to store website secrets.' });
      }

      const rawKey = typeof req.body?.keyName === 'string' ? req.body.keyName.trim().toUpperCase() : '';
      const rawValue = typeof req.body?.value === 'string' ? req.body.value : '';
      const rawCategory = typeof req.body?.category === 'string' ? req.body.category.trim() : 'env';
      const rawDescription =
        typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 300) || null : null;

      if (!/^[A-Z][A-Z0-9_]{1,120}$/.test(rawKey)) {
        return res.status(400).json({
          error: 'Secret key name must use uppercase letters, numbers, and underscores (e.g. PAYSTACK_SECRET_KEY).',
        });
      }
      if (!rawValue.trim()) {
        return res.status(400).json({ error: 'Secret value cannot be empty.' });
      }
      if (rawValue.length > 32768) {
        return res.status(400).json({ error: 'Secret value exceeds 32 KB limit.' });
      }

      const validCategories: SecretCategory[] = ['env', 'api_key', 'database', 'certificate', 'other'];
      const category: SecretCategory = validCategories.includes(rawCategory as SecretCategory)
        ? (rawCategory as SecretCategory)
        : 'env';

      const encryptedValue = encryptSecret(rawValue);
      const maskedPreview = maskSecretValue(rawValue);

      const [saved] = await db
        .insert(websiteSecrets)
        .values({
          websiteId: access.website.id,
          organizationId: req.auth!.organization.id,
          keyName: rawKey,
          category,
          encryptedValue,
          maskedPreview,
          description: rawDescription,
          sourcePath: null,
          createdByProfileId: req.auth!.profile.id,
        })
        .onConflictDoUpdate({
          target: [websiteSecrets.websiteId, websiteSecrets.keyName],
          set: {
            category,
            encryptedValue,
            maskedPreview,
            description: rawDescription,
            updatedAt: new Date(),
          },
        })
        .returning({
          id: websiteSecrets.id,
          websiteId: websiteSecrets.websiteId,
          keyName: websiteSecrets.keyName,
          category: websiteSecrets.category,
          maskedPreview: websiteSecrets.maskedPreview,
          description: websiteSecrets.description,
          sourcePath: websiteSecrets.sourcePath,
          createdAt: websiteSecrets.createdAt,
          updatedAt: websiteSecrets.updatedAt,
        });

      await logActivity({
        organizationId: req.auth!.organization.id,
        actorProfileId: req.auth!.profile.id,
        clientId: access.website.clientId,
        websiteId: access.website.id,
        action: 'website.secret_saved',
        entityType: 'website_secret',
        entityId: saved.id,
        details: { keyName: saved.keyName, category: saved.category },
      });

      return res.status(201).json(saved);
    } catch (error) {
      console.error('Error saving website secret:', error);
      return res.status(500).json({ error: 'Failed to save website secret.' });
    }
  }
);

app.post(
  '/api/websites/:id/secrets/:secretId/reveal',
  sensitiveActionRateLimitMiddleware,
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin']),
  async (req: AuthRequest, res) => {
    try {
      const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
      if (!access) return res.status(404).json({ error: 'Website not found' });

      const secretId = String(req.params.secretId);
      if (!isValidUuid(secretId)) return res.status(400).json({ error: 'Invalid secret ID.' });

      const [secretRow] = await db
        .select()
        .from(websiteSecrets)
        .where(and(eq(websiteSecrets.id, secretId), eq(websiteSecrets.websiteId, access.website.id)));

      if (!secretRow) return res.status(404).json({ error: 'Secret not found.' });

      const plaintext = decryptSecret(secretRow.encryptedValue);
      await logActivity({
        organizationId: req.auth!.organization.id,
        actorProfileId: req.auth!.profile.id,
        clientId: access.website.clientId,
        websiteId: access.website.id,
        action: 'website.secret_revealed',
        entityType: 'website_secret',
        entityId: secretRow.id,
        details: { keyName: secretRow.keyName },
      });

      return res.json({
        id: secretRow.id,
        keyName: secretRow.keyName,
        value: plaintext,
      });
    } catch (error) {
      console.error('Error revealing website secret:', error);
      return res.status(500).json({ error: 'Failed to decrypt secret value.' });
    }
  }
);

app.delete('/api/websites/:id/secrets/:secretId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access) return res.status(404).json({ error: 'Website not found' });

    const isAgencyActor = ['super_admin', 'agency_admin', 'staff'].includes(req.auth!.membership.role);
    if (!isAgencyActor && !access.canEditFiles) {
      return res.status(403).json({ error: 'Insufficient permissions to delete website secrets.' });
    }

    const secretId = String(req.params.secretId);
    if (!isValidUuid(secretId)) return res.status(400).json({ error: 'Invalid secret ID.' });

    const [deleted] = await db
      .delete(websiteSecrets)
      .where(and(eq(websiteSecrets.id, secretId), eq(websiteSecrets.websiteId, access.website.id)))
      .returning({ id: websiteSecrets.id, keyName: websiteSecrets.keyName });

    if (!deleted) return res.status(404).json({ error: 'Secret not found.' });

    await logActivity({
      organizationId: req.auth!.organization.id,
      actorProfileId: req.auth!.profile.id,
      clientId: access.website.clientId,
      websiteId: access.website.id,
      action: 'website.secret_deleted',
      entityType: 'website_secret',
      entityId: deleted.id,
      details: { keyName: deleted.keyName },
    });

    return res.json({ ok: true });
  } catch (error) {
    console.error('Error deleting website secret:', error);
    return res.status(500).json({ error: 'Failed to delete secret.' });
  }
});

app.post('/api/websites/:id/secrets/scan', requireAuth, async (req: AuthRequest, res) => {
  try {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access) return res.status(404).json({ error: 'Website not found' });

    const files = await db
      .select({
        id: websiteFiles.id,
        path: websiteFiles.path,
        name: websiteFiles.name,
        content: websiteFiles.content,
      })
      .from(websiteFiles)
      .where(and(eq(websiteFiles.websiteId, access.website.id), eq(websiteFiles.isDirectory, false)))
      .orderBy(websiteFiles.path);

    const findings: Array<{
      fileId: string;
      filePath: string;
      ruleId: string;
      label: string;
      category: SecretCategory;
      severity: 'high' | 'critical';
      line: number;
      keyName: string | null;
      maskedPreview: string;
      isSensitiveFile: boolean;
    }> = [];

    for (const file of files) {
      const sensitiveFile = isSensitiveSecretFilePath(file.path);
      const fileFindings = scanTextForSecrets(file.content, file.path);
      if (fileFindings.length > 0) {
        for (const f of fileFindings) {
          findings.push({
            fileId: file.id,
            filePath: file.path,
            ruleId: f.ruleId,
            label: f.label,
            category: f.category,
            severity: f.severity,
            line: f.line,
            keyName: f.keyName,
            maskedPreview: f.maskedPreview,
            isSensitiveFile: sensitiveFile,
          });
        }
      } else if (sensitiveFile && file.content.trim() && !file.content.includes('[HIDDEN_SECRET]') && !file.content.includes('hidden by WebManager Pro')) {
        findings.push({
          fileId: file.id,
          filePath: file.path,
          ruleId: 'sensitive_file',
          label: 'Protected config / key file',
          category: 'certificate',
          severity: 'high',
          line: 1,
          keyName: null,
          maskedPreview: '••••••••',
          isSensitiveFile: true,
        });
      }
    }

    return res.json({
      scannedFilesCount: files.length,
      findingsCount: findings.length,
      findings,
    });
  } catch (error) {
    console.error('Error scanning website files for secrets:', error);
    return res.status(500).json({ error: 'Failed to scan website files for secrets.' });
  }
});

app.post(
  '/api/websites/:id/secrets/hide-all',
  sensitiveActionRateLimitMiddleware,
  requireAuth,
  async (req: AuthRequest, res) => {
    try {
      const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
      if (!access) return res.status(404).json({ error: 'Website not found' });

      const isAgencyActor = ['super_admin', 'agency_admin', 'staff'].includes(req.auth!.membership.role);
      if (!isAgencyActor && !access.canEditFiles) {
        return res.status(403).json({ error: 'Insufficient permissions to hide website secrets.' });
      }

      const files = await db
        .select()
        .from(websiteFiles)
        .where(and(eq(websiteFiles.websiteId, access.website.id), eq(websiteFiles.isDirectory, false)));

      let vaultedCount = 0;
      let redactedFilesCount = 0;
      let redactedSecretsCount = 0;
      const modifiedForSync: Array<{ path: string; name: string; content: string }> = [];

      for (const file of files) {
        if (!file.content || file.content.startsWith('data:')) continue;
        const sensitiveFile = isSensitiveSecretFilePath(file.path);

        if (sensitiveFile && /(^|\/)\.env(\.|$)/i.test(file.path)) {
          const envEntries = parseEnvEntries(file.content);
          for (const entry of envEntries) {
            await db
              .insert(websiteSecrets)
              .values({
                websiteId: access.website.id,
                organizationId: req.auth!.organization.id,
                keyName: entry.keyName,
                category: entry.category,
                encryptedValue: encryptSecret(entry.value),
                maskedPreview: maskSecretValue(entry.value),
                description: `Moved from ${file.path}`,
                sourcePath: file.path,
                createdByProfileId: req.auth!.profile.id,
              })
              .onConflictDoUpdate({
                target: [websiteSecrets.websiteId, websiteSecrets.keyName],
                set: {
                  category: entry.category,
                  encryptedValue: encryptSecret(entry.value),
                  maskedPreview: maskSecretValue(entry.value),
                  sourcePath: file.path,
                  updatedAt: new Date(),
                },
              });
            vaultedCount++;
          }
        }

        const scanned = scanTextForSecrets(file.content, file.path);
        for (const f of scanned) {
          if (!f.matchedText || f.matchedText === '[HIDDEN_SECRET]') continue;
          const baseKey = (f.keyName || f.ruleId.toUpperCase()).replace(/[^A-Z0-9_]/g, '_').slice(0, 80);
          const uniqueKey = baseKey || `SECRET_${Date.now()}`;
          await db
            .insert(websiteSecrets)
            .values({
              websiteId: access.website.id,
              organizationId: req.auth!.organization.id,
              keyName: uniqueKey,
              category: f.category,
              encryptedValue: encryptSecret(f.matchedText),
              maskedPreview: maskSecretValue(f.matchedText),
              description: `Moved from ${file.path}:${f.line}`,
              sourcePath: file.path,
              createdByProfileId: req.auth!.profile.id,
            })
            .onConflictDoUpdate({
              target: [websiteSecrets.websiteId, websiteSecrets.keyName],
              set: {
                encryptedValue: encryptSecret(f.matchedText),
                maskedPreview: maskSecretValue(f.matchedText),
                sourcePath: file.path,
                updatedAt: new Date(),
              },
            });
          vaultedCount++;
        }

        const { redactedContent, redactedCount } = redactSecretsInText(file.content, file.path);
        if (redactedCount > 0 || (sensitiveFile && file.isPublished)) {
          const nextContent = redactedCount > 0 ? redactedContent : file.content;
          await db
            .update(websiteFiles)
            .set({
              content: nextContent,
              sizeBytes: Buffer.byteLength(nextContent, 'utf8'),
              ...(sensitiveFile ? { isPublished: false, publishedContent: null } : {}),
              updatedByProfileId: req.auth!.profile.id,
              updatedAt: new Date(),
            })
            .where(eq(websiteFiles.id, file.id));
          if (redactedCount > 0) {
            redactedFilesCount++;
            redactedSecretsCount += redactedCount;
            if (!sensitiveFile) {
              modifiedForSync.push({ path: file.path, name: file.name, content: nextContent });
            }
          }
        }
      }

      if (!access.website.hideSecrets) {
        await db
          .update(websites)
          .set({ hideSecrets: true, updatedAt: new Date() })
          .where(eq(websites.id, access.website.id));
      }

      const sourceSync =
        modifiedForSync.length > 0
          ? await syncWebsiteChangesToSource({
              organizationId: req.auth!.organization.id,
              websiteId: access.website.id,
              actorProfileId: req.auth!.profile.id,
              commitMessage: `Mask ${redactedSecretsCount} exposed secret(s) via WebManager Pro Secret Protection`,
              upserts: modifiedForSync,
              hideSecretsOverride: true,
            })
          : undefined;

      await logActivity({
        organizationId: req.auth!.organization.id,
        actorProfileId: req.auth!.profile.id,
        clientId: access.website.clientId,
        websiteId: access.website.id,
        action: 'website.secrets_hidden',
        entityType: 'website',
        entityId: access.website.id,
        details: {
          vaultedCount,
          redactedFilesCount,
          redactedSecretsCount,
          ...(sourceSync ? { sourceSyncStatus: sourceSync.status } : {}),
        },
      });

      return res.json({
        ok: true,
        vaultedCount,
        redactedFilesCount,
        redactedSecretsCount,
        ...(sourceSync ? { sourceSync } : {}),
      });
    } catch (error) {
      console.error('Error hiding exposed website secrets:', error);
      return res.status(500).json({ error: 'Failed to hide exposed website secrets.' });
    }
  }
);

app.post('/api/websites/:id/collaborators', requireAuth, async (req: AuthRequest, res) => {
  try {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access) return res.status(404).json({ error: 'Website not found' });
    if (!access.canInviteCollaborators) {
      return res.status(403).json({ error: 'You do not have permission to invite collaborators to this website.' });
    }

    const { email, fullName, accessLevel } = req.body ?? {};
    if (
      typeof fullName !== 'string' ||
      !fullName.trim() ||
      typeof email !== 'string' ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
    ) {
      return res.status(400).json({ error: 'Collaborator name and valid email address are required.' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const isAgencyActor = ['super_admin', 'agency_admin', 'staff'].includes(req.auth!.membership.role);
    let safeLevel: 'viewer' | 'editor' | 'owner' = 'viewer';
    if (accessLevel === 'editor' && (isAgencyActor || access.website.clientCanEdit)) {
      safeLevel = 'editor';
    } else if (accessLevel === 'owner' && isAgencyActor) {
      safeLevel = 'owner';
    }

    // Check if an existing user in this organization already matches this email
    const [existingProfile] = await db
      .select()
      .from(profiles)
      .where(eq(profiles.email, normalizedEmail));

    if (existingProfile) {
      const [orgMembership] = await db
        .select()
        .from(organizationMembers)
        .where(
          and(
            eq(organizationMembers.organizationId, req.auth!.organization.id),
            eq(organizationMembers.profileId, existingProfile.id)
          )
        );
      if (orgMembership) {
        await db
          .insert(websiteMembers)
          .values({
            websiteId: access.website.id,
            profileId: existingProfile.id,
            accessLevel: safeLevel,
          })
          .onConflictDoUpdate({
            target: [websiteMembers.websiteId, websiteMembers.profileId],
            set: { accessLevel: safeLevel },
          });

        await logActivity({
          organizationId: req.auth!.organization.id,
          actorProfileId: req.auth!.profile.id,
          clientId: access.website.clientId,
          websiteId: access.website.id,
          action: 'website.collaborator_added',
          entityType: 'website',
          entityId: access.website.id,
          details: { email: normalizedEmail, accessLevel: safeLevel },
        });

        return res.status(201).json({
          mode: 'added',
          invitePath: null,
          emailSent: false,
        });
      }
    }

    const token = generateInviteToken();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const [invite] = await db
      .insert(invitations)
      .values({
        organizationId: req.auth!.organization.id,
        email: normalizedEmail,
        fullName: fullName.trim().slice(0, 120),
        role: 'client',
        clientId: access.website.clientId,
        websiteId: access.website.id,
        websiteAccessLevel: safeLevel,
        token,
        invitedByProfileId: req.auth!.profile.id,
        status: 'pending',
        expiresAt,
      })
      .returning();

    const portalTarget = await getPublicPortalBaseUrl(req);
    const invitePath = `/invite/${token}`;
    const fullInviteUrl = `${portalTarget.url}${invitePath}`;
    const emailResult = await sendTransactionalEmail({
      to: normalizedEmail,
      ...buildInviteEmailPayload({
        recipientName: invite.fullName,
        organizationName: req.auth!.organization.name,
        roleLabel: `Website ${safeLevel === 'viewer' ? 'Viewer' : 'Editor'}`,
        inviteUrl: fullInviteUrl,
        websiteName: access.website.name,
      }),
    });

    await logActivity({
      organizationId: req.auth!.organization.id,
      actorProfileId: req.auth!.profile.id,
      clientId: access.website.clientId,
      websiteId: access.website.id,
      action: 'website.collaborator_invited',
      entityType: 'invitation',
      entityId: invite.id,
      details: { email: normalizedEmail, accessLevel: safeLevel, emailSent: emailResult.sent },
    });

    return res.status(201).json({
      mode: 'invited',
      invitation: invite,
      invitePath,
      fullInviteUrl,
      sharedAppLive: portalTarget.sharedLive,
      emailSent: emailResult.sent,
      emailNotice:
        emailResult.sent && !portalTarget.sharedLive
          ? 'Sent with your Dev URL (click Share in Google AI Studio so external collaborators can open links).'
          : emailResult.reason,
    });
  } catch (error) {
    console.error('Error inviting website collaborator:', error);
    return res.status(500).json({ error: 'Failed to invite collaborator' });
  }
});

app.patch('/api/websites/:id/collaborators/:memberId', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (!isValidUuid(req.params.memberId)) {
      return res.status(400).json({ error: 'Invalid collaborator ID.' });
    }
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access || !access.canInviteCollaborators) {
      return res.status(403).json({ error: 'Insufficient permissions to manage collaborators.' });
    }
    const isAgencyActor = ['super_admin', 'agency_admin', 'staff'].includes(req.auth!.membership.role);
    const requestedLevel = req.body?.accessLevel;
    if (!['viewer', 'editor', 'owner'].includes(requestedLevel)) {
      return res.status(400).json({ error: 'Invalid access level.' });
    }
    if (requestedLevel === 'owner' && !isAgencyActor) {
      return res.status(403).json({ error: 'Only agency administrators can assign owner level.' });
    }
    if (requestedLevel === 'editor' && !isAgencyActor && !access.website.clientCanEdit) {
      return res.status(403).json({ error: 'Direct editing is disabled for client collaborators on this website.' });
    }

    const [updated] = await db
      .update(websiteMembers)
      .set({ accessLevel: requestedLevel })
      .where(
        and(
          eq(websiteMembers.id, String(req.params.memberId)),
          eq(websiteMembers.websiteId, access.website.id)
        )
      )
      .returning();

    if (!updated) return res.status(404).json({ error: 'Collaborator not found' });
    return res.json(updated);
  } catch (error) {
    console.error('Error updating collaborator:', error);
    return res.status(500).json({ error: 'Failed to update collaborator' });
  }
});

app.delete('/api/websites/:id/collaborators/:memberId', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (!isValidUuid(req.params.memberId)) {
      return res.status(400).json({ error: 'Invalid collaborator ID.' });
    }
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access || !access.canInviteCollaborators) {
      return res.status(403).json({ error: 'Insufficient permissions to remove collaborators.' });
    }
    await db
      .delete(websiteMembers)
      .where(
        and(
          eq(websiteMembers.id, String(req.params.memberId)),
          eq(websiteMembers.websiteId, access.website.id)
        )
      );
    return res.json({ ok: true });
  } catch (error) {
    console.error('Error removing collaborator:', error);
    return res.status(500).json({ error: 'Failed to remove collaborator' });
  }
});

app.delete(
  '/api/websites/:id',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin']),
  async (req: AuthRequest, res) => {
    try {
      const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
      if (!access) return res.status(404).json({ error: 'Website not found' });

      await db.delete(websites).where(eq(websites.id, access.website.id));
      await logActivity({
        organizationId: req.auth!.organization.id,
        actorProfileId: req.auth!.profile.id,
        action: 'website.deleted',
        entityType: 'website',
        entityId: access.website.id,
        details: { name: access.website.name },
      });
      return res.json({ ok: true });
    } catch (error) {
      console.error('Error deleting website:', error);
      return res.status(500).json({ error: 'Failed to delete website' });
    }
  }
);

// ============================================================================
// SOURCE CODE & FILE MANAGER ROUTES
// ============================================================================

app.get('/api/websites/:id/files', requireAuth, async (req: AuthRequest, res) => {
  try {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access) return res.status(404).json({ error: 'Website not found or access denied' });

    const omitCondition = sql<boolean>`(NOT ${websiteFiles.isDirectory} AND (${websiteFiles.sizeBytes} > 262144 OR (${websiteFiles.content} LIKE 'data:%' AND ${websiteFiles.sizeBytes} > 32768)))`;

    const files = await db
      .select({
        id: websiteFiles.id,
        websiteId: websiteFiles.websiteId,
        path: websiteFiles.path,
        name: websiteFiles.name,
        isDirectory: websiteFiles.isDirectory,
        mimeType: websiteFiles.mimeType,
        sizeBytes: websiteFiles.sizeBytes,
        isPublished: websiteFiles.isPublished,
        createdAt: websiteFiles.createdAt,
        updatedAt: websiteFiles.updatedAt,
        contentOmitted: omitCondition,
        content: sql<string>`CASE WHEN ${omitCondition} THEN '' ELSE ${websiteFiles.content} END`,
        hasUnpublishedChanges: sql<boolean>`(NOT ${websiteFiles.isDirectory} AND (NOT ${websiteFiles.isPublished} OR ${websiteFiles.content} IS DISTINCT FROM COALESCE(${websiteFiles.publishedContent}, '')))`,
      })
      .from(websiteFiles)
      .where(eq(websiteFiles.websiteId, access.website.id))
      .orderBy(websiteFiles.path);

    const hideSecretsEnabled = access.website.hideSecrets !== false;
    const isRestrictedReader =
      req.auth!.membership.role === 'client' ||
      access.accessLevel === 'viewer' ||
      req.query.masked === '1';

    return res.json({
      canEditFiles: access.canEditFiles,
      files: files.map((file) => {
        const sensitiveFile = !file.isDirectory && isSensitiveSecretFilePath(file.path);
        const findings = !file.isDirectory && !file.contentOmitted
          ? scanTextForSecrets(file.content, file.path)
          : [];
        let responseContent = file.content;
        let secretsMasked = false;

        if (hideSecretsEnabled && isRestrictedReader && !file.isDirectory && !file.contentOmitted) {
          if (sensitiveFile || findings.length > 0) {
            responseContent = redactSecretsInText(file.content, file.path).redactedContent;
            secretsMasked = true;
          }
        }

        return {
          ...file,
          content: responseContent,
          publishedContent: null,
          isSensitiveFile: sensitiveFile,
          secretCount: findings.length,
          secretsMasked,
        };
      }),
    });
  } catch (error) {
    console.error('Error listing website files:', error);
    return res.status(500).json({ error: 'Failed to list website files' });
  }
});

app.get('/api/websites/:id/files/export-zip', requireAuth, async (req: AuthRequest, res) => {
  try {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access) return res.status(404).json({ error: 'Website not found' });

    const files = await db
      .select({
        path: websiteFiles.path,
        name: websiteFiles.name,
        content: websiteFiles.content,
      })
      .from(websiteFiles)
      .where(and(eq(websiteFiles.websiteId, access.website.id), eq(websiteFiles.isDirectory, false)))
      .orderBy(websiteFiles.path);

    const hideSecretsEnabled = access.website.hideSecrets !== false;
    const isAgencyAdmin = ['super_admin', 'agency_admin'].includes(req.auth!.membership.role);
    const allowRawSecrets = isAgencyAdmin && req.query.includeSecrets === '1';

    const zip = new JSZip();
    let exportedCount = 0;
    for (const file of files) {
      const archivePath = String(file.path || file.name || '').replace(/^\/+/, '');
      if (!archivePath) continue;
      if (hideSecretsEnabled && !allowRawSecrets && isSensitiveSecretFilePath(archivePath)) {
        continue;
      }
      const rawContent = typeof file.content === 'string' ? file.content : '';
      if (isDataUrlPayload(rawContent) || isKnownBinaryExtension(file.name)) {
        let binaryBuf: Buffer | null = null;
        try {
          binaryBuf = decodeBinaryAssetBuffer(rawContent);
        } catch {
          binaryBuf = null;
        }
        if (binaryBuf) {
          zip.file(archivePath, binaryBuf);
          exportedCount += 1;
          continue;
        }
      }
      const safeContent =
        hideSecretsEnabled && !allowRawSecrets
          ? redactSecretsInText(rawContent, archivePath).redactedContent
          : rawContent;
      zip.file(archivePath, safeContent);
      exportedCount += 1;
    }

    if (exportedCount === 0) {
      zip.file(
        'README.txt',
        `No public workspace files were available to export for ${access.website.name}.\n`
      );
    }

    const zipBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const slug = access.website.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'website';
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${slug}-source.zip"`);
    res.setHeader('Content-Length', String(zipBuffer.length));
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).send(zipBuffer);
  } catch (error) {
    console.error('Error exporting website ZIP:', error);
    return res.status(500).json({ error: 'Failed to export website ZIP archive.' });
  }
});

app.get('/api/websites/:id/files/:fileId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access) return res.status(404).json({ error: 'Website not found or access denied' });

    const fileId = String(req.params.fileId);
    if (!isValidUuid(fileId)) return res.status(400).json({ error: 'Invalid file ID.' });
    const [file] = await db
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
        createdAt: websiteFiles.createdAt,
        updatedAt: websiteFiles.updatedAt,
        hasUnpublishedChanges: sql<boolean>`(NOT ${websiteFiles.isDirectory} AND (NOT ${websiteFiles.isPublished} OR ${websiteFiles.content} IS DISTINCT FROM COALESCE(${websiteFiles.publishedContent}, '')))`,
      })
      .from(websiteFiles)
      .where(and(eq(websiteFiles.id, fileId), eq(websiteFiles.websiteId, access.website.id)));

    if (!file) return res.status(404).json({ error: 'File not found' });

    const hideSecretsEnabled = access.website.hideSecrets !== false;
    const isRestrictedReader =
      req.auth!.membership.role === 'client' ||
      access.accessLevel === 'viewer' ||
      req.query.masked === '1';
    const sensitiveFile = !file.isDirectory && isSensitiveSecretFilePath(file.path);
    const findings = !file.isDirectory ? scanTextForSecrets(file.content, file.path) : [];
    let responseContent = file.content;
    let secretsMasked = false;

    if (hideSecretsEnabled && isRestrictedReader && !file.isDirectory && (sensitiveFile || findings.length > 0)) {
      responseContent = redactSecretsInText(file.content, file.path).redactedContent;
      secretsMasked = true;
    }

    return res.json({
      ...file,
      content: responseContent,
      contentOmitted: false,
      publishedContent: null,
      isSensitiveFile: sensitiveFile,
      secretCount: findings.length,
      secretsMasked,
    });
  } catch (error) {
    console.error('Error reading website file:', error);
    return res.status(500).json({ error: 'Failed to load website file' });
  }
});

app.post(
  '/api/websites/:id/files',
  express.json({ limit: '15mb' }),
  requireAuth,
  async (req: AuthRequest, res) => {
  try {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access) return res.status(404).json({ error: 'Website not found' });
    if (!access.canEditFiles) {
      return res.status(403).json({ error: 'Read-only access: cannot create files.' });
    }

    const { path: rawPath, isDirectory, content, overwrite } = req.body ?? {};
    const safePath = normalizeWebsitePath(rawPath);
    if (!safePath) {
      return res.status(400).json({ error: 'Invalid file or folder path.' });
    }
    const name = safePath.split('/').pop()!;
    const dirFlag = Boolean(isDirectory);

    if (!dirFlag && !isAllowedWebFile(name)) {
      if (isDangerousExecutableFilename(name)) {
        await recordSecurityEvent({
          organizationId: req.auth!.organization.id,
          actorProfileId: req.auth!.profile.id,
          ipAddress: getClientIp(req),
          userAgent: req.headers['user-agent'] || null,
          method: req.method,
          path: req.originalUrl,
          feature: 'files',
          eventType: 'upload.blocked_file',
          severity: 'high',
          actionTaken: 'blocked',
          reason: `Blocked upload of executable file "${name}".`,
          details: { path: safePath },
        });
      }
      return res.status(400).json({
        error: 'Executable binaries and system metadata files (.exe, .bat, .ps1, .DS_Store, Thumbs.db) are blocked.',
      });
    }

    const fileContent = dirFlag ? '' : typeof content === 'string' ? content : '';
    const isBinary = !dirFlag && (isDataUrlPayload(fileContent) || (fileContent.length > 0 && isKnownBinaryExtension(name)));
    const decodedBinary = isBinary ? decodeBinaryAssetBuffer(fileContent) : null;
    if (isBinary && !decodedBinary) {
      return res.status(400).json({ error: 'Binary upload must be a valid base64 payload.' });
    }
    const sizeBytes = isBinary && decodedBinary ? decodedBinary.length : Buffer.byteLength(fileContent, 'utf8');
    if (sizeBytes > MAX_FILE_SIZE_BYTES) {
      return res.status(400).json({ error: 'File exceeds the 5 MB upload size limit.' });
    }

    if (!dirFlag && access.website.guardianEnabled !== false) {
      const malCheck = scanSingleFileForMalware(safePath, fileContent);
      if (malCheck.blocked) {
        await recordSecurityEvent({
          organizationId: req.auth!.organization.id,
          actorProfileId: req.auth!.profile.id,
          ipAddress: getClientIp(req),
          userAgent: req.headers['user-agent'] || null,
          method: req.method,
          path: req.originalUrl,
          feature: 'files',
          eventType: 'malware.upload_blocked',
          severity: 'critical',
          actionTaken: 'blocked',
          reason: `Site Guardian blocked malicious content in "${safePath}": ${malCheck.findings[0]?.title || 'suspicious pattern'}.`,
          details: { websiteId: access.website.id, path: safePath, findings: malCheck.findings },
        });
        await db.insert(websiteSecurityScans).values({
          organizationId: req.auth!.organization.id,
          websiteId: access.website.id,
          triggerType: 'upload_guard',
          status: 'blocked',
          score: 35,
          malwareCount: malCheck.findings.length,
          breakageCount: 0,
          headerScore: 100,
          findingsJson: malCheck.findings,
          summary: `Blocked unsafe upload to "${safePath}".`,
        }).catch(() => {});
        return res.status(400).json({
          error: `Site Guardian blocked "${safePath}": ${malCheck.findings[0]?.title || 'suspicious code detected'}.`,
          securityBlocked: true,
          findings: malCheck.findings,
        });
      }
    }

    const existing = await db
      .select()
      .from(websiteFiles)
      .where(and(eq(websiteFiles.websiteId, access.website.id), eq(websiteFiles.path, safePath)));

    const previousBytes = existing[0]?.sizeBytes || 0;
    const additionalBytes = existing.length > 0 && overwrite && !dirFlag && !existing[0].isDirectory
      ? Math.max(0, sizeBytes - previousBytes)
      : existing.length === 0
      ? sizeBytes
      : 0;
    if (additionalBytes > 0) {
      const storageQuota = await checkWorkspaceStorageQuota(req.auth!.organization.id, additionalBytes);
      if (!storageQuota.allowed) {
        return res.status(402).json({
          error: `Workspace storage limit reached (${storageQuota.maxStorageMb} MB on ${storageQuota.planName} plan). Upgrade your plan in Billing or delete unused files.`,
        });
      }
    }

    if (existing.length > 0) {
      if (overwrite && !dirFlag && !existing[0].isDirectory) {
        const [replaced] = await db
          .update(websiteFiles)
          .set({
            content: fileContent,
            mimeType: inferMimeType(name),
            sizeBytes,
            isPublished: false,
            updatedByProfileId: req.auth!.profile.id,
            updatedAt: new Date(),
          })
          .where(eq(websiteFiles.id, existing[0].id))
          .returning();

        const sourceSync = await syncWebsiteChangesToSource({
          organizationId: req.auth!.organization.id,
          websiteId: access.website.id,
          actorProfileId: req.auth!.profile.id,
          commitMessage: `Update ${replaced.path} from WebManager Pro`,
          upserts: [{ path: replaced.path, name: replaced.name, content: replaced.content }],
        });

        await logActivity({
          organizationId: req.auth!.organization.id,
          actorProfileId: req.auth!.profile.id,
          websiteId: access.website.id,
          action: 'file.replaced',
          entityType: 'website_file',
          entityId: replaced.id,
          details: { path: safePath, sizeBytes, sourceSyncStatus: sourceSync.status },
        });

        return res.status(200).json({
          ...replaced,
          hasUnpublishedChanges: true,
          sourceSync,
        });
      }
      return res.status(409).json({ error: 'A file or folder already exists at that path.' });
    }

    const [created] = await db
      .insert(websiteFiles)
      .values({
        websiteId: access.website.id,
        path: safePath,
        name,
        isDirectory: dirFlag,
        mimeType: dirFlag ? 'inode/directory' : inferMimeType(name),
        content: fileContent,
        sizeBytes,
        isPublished: false,
        updatedByProfileId: req.auth!.profile.id,
      })
      .returning();

    const sourceSync = !created.isDirectory
      ? await syncWebsiteChangesToSource({
          organizationId: req.auth!.organization.id,
          websiteId: access.website.id,
          actorProfileId: req.auth!.profile.id,
          commitMessage: `Create ${created.path} from WebManager Pro`,
          upserts: [{ path: created.path, name: created.name, content: created.content }],
        })
      : undefined;

    await logActivity({
      organizationId: req.auth!.organization.id,
      actorProfileId: req.auth!.profile.id,
      websiteId: access.website.id,
      action: dirFlag ? 'file.folder_created' : 'file.created',
      entityType: 'website_file',
      entityId: created.id,
      details: { path: safePath, ...(sourceSync ? { sourceSyncStatus: sourceSync.status } : {}) },
    });

    return res.status(201).json({
      ...created,
      hasUnpublishedChanges: !created.isDirectory,
      ...(sourceSync ? { sourceSync } : {}),
    });
  } catch (error) {
    console.error('Error creating file:', error);
    return res.status(500).json({ error: 'Failed to create file' });
  }
});

app.put(
  '/api/websites/:id/files/:fileId',
  express.json({ limit: '15mb' }),
  requireAuth,
  async (req: AuthRequest, res) => {
  try {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access) return res.status(404).json({ error: 'Website not found' });
    if (!access.canEditFiles) {
      return res.status(403).json({ error: 'Read-only access: cannot save source changes.' });
    }

    const fileId = String(req.params.fileId);
    if (!isValidUuid(fileId)) return res.status(400).json({ error: 'Invalid file ID.' });
    const { content } = req.body ?? {};
    if (typeof content !== 'string') {
      return res.status(400).json({ error: 'File content must be a string.' });
    }
    const decodedBinary = isDataUrlPayload(content) ? decodeBinaryAssetBuffer(content) : null;
    const sizeBytes = decodedBinary ? decodedBinary.length : Buffer.byteLength(content, 'utf8');
    if (sizeBytes > MAX_FILE_SIZE_BYTES) {
      return res.status(400).json({ error: 'File exceeds the 5 MB limit.' });
    }

    const [existingFile] = await db
      .select({ id: websiteFiles.id, path: websiteFiles.path, sizeBytes: websiteFiles.sizeBytes })
      .from(websiteFiles)
      .where(and(eq(websiteFiles.id, fileId), eq(websiteFiles.websiteId, access.website.id)));
    if (!existingFile) return res.status(404).json({ error: 'File not found' });

    if (access.website.guardianEnabled !== false) {
      const malCheck = scanSingleFileForMalware(existingFile.path, content);
      if (malCheck.blocked) {
        await recordSecurityEvent({
          organizationId: req.auth!.organization.id,
          actorProfileId: req.auth!.profile.id,
          ipAddress: getClientIp(req),
          userAgent: req.headers['user-agent'] || null,
          method: req.method,
          path: req.originalUrl,
          feature: 'files',
          eventType: 'malware.save_blocked',
          severity: 'critical',
          actionTaken: 'blocked',
          reason: `Site Guardian blocked malicious edit to "${existingFile.path}": ${malCheck.findings[0]?.title || 'suspicious pattern'}.`,
          details: { websiteId: access.website.id, path: existingFile.path, findings: malCheck.findings },
        });
        await db.insert(websiteSecurityScans).values({
          organizationId: req.auth!.organization.id,
          websiteId: access.website.id,
          triggerType: 'upload_guard',
          status: 'blocked',
          score: 35,
          malwareCount: malCheck.findings.length,
          breakageCount: 0,
          headerScore: 100,
          findingsJson: malCheck.findings,
          summary: `Blocked unsafe edit in "${existingFile.path}".`,
        }).catch(() => {});
        return res.status(400).json({
          error: `Site Guardian blocked saving "${existingFile.path}": ${malCheck.findings[0]?.title || 'malicious pattern detected'}.`,
          securityBlocked: true,
          findings: malCheck.findings,
        });
      }
    }

    const deltaBytes = Math.max(0, sizeBytes - (existingFile.sizeBytes || 0));
    if (deltaBytes > 0) {
      const storageQuota = await checkWorkspaceStorageQuota(req.auth!.organization.id, deltaBytes);
      if (!storageQuota.allowed) {
        return res.status(402).json({
          error: `Workspace storage limit reached (${storageQuota.maxStorageMb} MB on ${storageQuota.planName} plan). Upgrade your plan in Billing or reduce file size.`,
        });
      }
    }

    const [updated] = await db
      .update(websiteFiles)
      .set({
        content,
        sizeBytes,
        isPublished: false,
        updatedByProfileId: req.auth!.profile.id,
        updatedAt: new Date(),
      })
      .where(and(eq(websiteFiles.id, fileId), eq(websiteFiles.websiteId, access.website.id)))
      .returning();

    if (!updated) return res.status(404).json({ error: 'File not found' });

    const sourceSync = await syncWebsiteChangesToSource({
      organizationId: req.auth!.organization.id,
      websiteId: access.website.id,
      actorProfileId: req.auth!.profile.id,
      commitMessage: `Update ${updated.path} from WebManager Pro`,
      upserts: [{ path: updated.path, name: updated.name, content: updated.content }],
    });

    await logActivity({
      organizationId: req.auth!.organization.id,
      actorProfileId: req.auth!.profile.id,
      websiteId: access.website.id,
      action: 'file.saved',
      entityType: 'website_file',
      entityId: updated.id,
      details: { path: updated.path, sizeBytes, sourceSyncStatus: sourceSync.status },
    });

    return res.json({
      ...updated,
      hasUnpublishedChanges: updated.content !== (updated.publishedContent ?? ''),
      sourceSync,
    });
  } catch (error) {
    console.error('Error saving file:', error);
    return res.status(500).json({ error: 'Failed to save file' });
  }
});

app.patch('/api/websites/:id/files/:fileId/rename', requireAuth, async (req: AuthRequest, res) => {
  try {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access || !access.canEditFiles) {
      return res.status(403).json({ error: 'Insufficient permissions to rename files.' });
    }

    const fileId = String(req.params.fileId);
    if (!isValidUuid(fileId)) return res.status(400).json({ error: 'Invalid file ID.' });
    const safeNewPath = normalizeWebsitePath(req.body?.newPath);
    if (!safeNewPath) return res.status(400).json({ error: 'Invalid target path.' });

    const rows = await db
      .select()
      .from(websiteFiles)
      .where(and(eq(websiteFiles.id, fileId), eq(websiteFiles.websiteId, access.website.id)));
    if (rows.length === 0) return res.status(404).json({ error: 'File not found' });

    const target = rows[0];
    const newName = safeNewPath.split('/').pop()!;
    if (!target.isDirectory && !isAllowedWebFile(newName)) {
      if (isDangerousExecutableFilename(newName)) {
        await recordSecurityEvent({
          organizationId: req.auth!.organization.id,
          actorProfileId: req.auth!.profile.id,
          ipAddress: getClientIp(req),
          userAgent: req.headers['user-agent'] || null,
          method: req.method,
          path: req.originalUrl,
          feature: 'files',
          eventType: 'upload.blocked_file',
          severity: 'high',
          actionTaken: 'blocked',
          reason: `Blocked renaming file to executable extension "${newName}".`,
          details: { from: target.path, to: safeNewPath },
        });
      }
      return res.status(400).json({ error: 'Executable extensions and system metadata filenames are not allowed.' });
    }

    if (safeNewPath === target.path) {
      return res.json({
        ...target,
        sourceSync: {
          attempted: false,
          status: 'unchanged',
          provider: null,
          message: 'File path is unchanged.',
        },
      });
    }

    const [updated] = await db
      .update(websiteFiles)
      .set({
        path: safeNewPath,
        name: newName,
        mimeType: target.isDirectory ? 'inode/directory' : inferMimeType(newName),
        isPublished: false,
        updatedByProfileId: req.auth!.profile.id,
        updatedAt: new Date(),
      })
      .where(eq(websiteFiles.id, target.id))
      .returning();

    const syncUpserts: Array<{ path: string; name: string; content: string }> = [];
    if (target.isDirectory) {
      const descendants = await db
        .select()
        .from(websiteFiles)
        .where(and(eq(websiteFiles.websiteId, access.website.id), like(websiteFiles.path, `${target.path}/%`)));
      const nowDate = new Date();
      for (const child of descendants) {
        const nextChildPath = `${safeNewPath}${child.path.slice(target.path.length)}`;
        await db
          .update(websiteFiles)
          .set({
            path: nextChildPath,
            isPublished: false,
            updatedByProfileId: req.auth!.profile.id,
            updatedAt: nowDate,
          })
          .where(eq(websiteFiles.id, child.id));
        if (!child.isDirectory) {
          syncUpserts.push({ path: nextChildPath, name: child.name, content: child.content });
        }
      }
    } else {
      syncUpserts.push({ path: updated.path, name: updated.name, content: updated.content });
    }

    const sourceSync = await syncWebsiteChangesToSource({
      organizationId: req.auth!.organization.id,
      websiteId: access.website.id,
      actorProfileId: req.auth!.profile.id,
      commitMessage: `Rename ${target.path} to ${safeNewPath} from WebManager Pro`,
      upserts: syncUpserts,
      deletes: [{ pathOrPrefix: target.path, isDirectoryPrefix: target.isDirectory }],
    });

    await logActivity({
      organizationId: req.auth!.organization.id,
      actorProfileId: req.auth!.profile.id,
      websiteId: access.website.id,
      action: 'file.renamed',
      entityType: 'website_file',
      entityId: target.id,
      details: { from: target.path, to: safeNewPath, sourceSyncStatus: sourceSync.status },
    });

    return res.json({ ...updated, sourceSync });
  } catch (error) {
    console.error('Error renaming file:', error);
    return res.status(500).json({ error: 'Failed to rename file (path may already exist)' });
  }
});

app.delete('/api/websites/:id/files/:fileId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access || !access.canEditFiles) {
      return res.status(403).json({ error: 'Insufficient permissions to delete files.' });
    }

    const fileId = String(req.params.fileId);
    if (!isValidUuid(fileId)) return res.status(400).json({ error: 'Invalid file ID.' });
    const rows = await db
      .select()
      .from(websiteFiles)
      .where(and(eq(websiteFiles.id, fileId), eq(websiteFiles.websiteId, access.website.id)));
    if (rows.length === 0) return res.status(404).json({ error: 'File not found' });

    const target = rows[0];
    if (target.isDirectory) {
      await db
        .delete(websiteFiles)
        .where(
          and(
            eq(websiteFiles.websiteId, access.website.id),
            or(eq(websiteFiles.id, target.id), like(websiteFiles.path, `${target.path}/%`))
          )
        );
    } else {
      await db.delete(websiteFiles).where(eq(websiteFiles.id, target.id));
    }

    const sourceSync = await syncWebsiteChangesToSource({
      organizationId: req.auth!.organization.id,
      websiteId: access.website.id,
      actorProfileId: req.auth!.profile.id,
      commitMessage: `Delete ${target.path} from WebManager Pro`,
      deletes: [{ pathOrPrefix: target.path, isDirectoryPrefix: target.isDirectory }],
    });

    await logActivity({
      organizationId: req.auth!.organization.id,
      actorProfileId: req.auth!.profile.id,
      websiteId: access.website.id,
      action: 'file.deleted',
      entityType: 'website_file',
      entityId: target.id,
      details: { path: target.path, sourceSyncStatus: sourceSync.status },
    });

    return res.json({ ok: true, sourceSync });
  } catch (error) {
    console.error('Error deleting file:', error);
    return res.status(500).json({ error: 'Failed to delete file' });
  }
});

app.get('/api/websites/:id/files/:fileId/download', requireAuth, async (req: AuthRequest, res) => {
  try {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access) return res.status(404).json({ error: 'Website not found' });

    const fileId = String(req.params.fileId);
    if (!isValidUuid(fileId)) return res.status(400).json({ error: 'Invalid file ID.' });
    const rows = await db
      .select({
        id: websiteFiles.id,
        name: websiteFiles.name,
        path: websiteFiles.path,
        mimeType: websiteFiles.mimeType,
        isDirectory: websiteFiles.isDirectory,
        content: websiteFiles.content,
      })
      .from(websiteFiles)
      .where(and(eq(websiteFiles.id, fileId), eq(websiteFiles.websiteId, access.website.id)));
    if (rows.length === 0 || rows[0].isDirectory) {
      return res.status(404).json({ error: 'File not found' });
    }

    const file = rows[0];
    const hideSecretsEnabled = access.website.hideSecrets !== false;
    const isAgencyAdmin = ['super_admin', 'agency_admin'].includes(req.auth!.membership.role);
    const allowRawSecrets = isAgencyAdmin && req.query.includeSecrets === '1';

    if (hideSecretsEnabled && !allowRawSecrets && isSensitiveSecretFilePath(file.path)) {
      return res.status(403).json({
        error: 'This file is protected by Website Secret Protection and cannot be downloaded directly.',
      });
    }

    const safeFilename = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const rawContent = typeof file.content === 'string' ? file.content : '';
    let binaryBuffer: Buffer | null = null;
    if (isDataUrlPayload(rawContent) || isKnownBinaryExtension(file.name)) {
      try {
        binaryBuffer = decodeBinaryAssetBuffer(rawContent);
      } catch {
        binaryBuffer = null;
      }
    }
    const safeTextContent =
      !binaryBuffer && hideSecretsEnabled && !allowRawSecrets
        ? redactSecretsInText(rawContent, file.path).redactedContent
        : rawContent;

    res.setHeader(
      'Content-Type',
      binaryBuffer ? file.mimeType || inferMimeType(file.name) : 'application/octet-stream'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
    res.setHeader('Cache-Control', 'no-store');
    return res.send(binaryBuffer ?? safeTextContent);
  } catch (error) {
    console.error('Error downloading file:', error);
    return res.status(500).json({ error: 'Failed to download file' });
  }
});

app.post(
  '/api/websites/:id/files/import-zip',
  sensitiveActionRateLimitMiddleware,
  express.json({ limit: '30mb' }),
  requireAuth,
  async (req: AuthRequest, res) => {
    try {
      const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
      if (!access) return res.status(404).json({ error: 'Website not found' });
      if (!access.canEditFiles) {
        return res.status(403).json({ error: 'Read-only access: cannot import files.' });
      }

      const { base64 } = req.body ?? {};
      if (typeof base64 !== 'string' || !base64.trim()) {
        return res.status(400).json({ error: 'ZIP archive payload is required.' });
      }

      const rawBase64 = base64.includes(',') ? base64.split(',').pop()! : base64;
      const zipBuffer = Buffer.from(rawBase64, 'base64');
      if (zipBuffer.length === 0 || zipBuffer.length > 20 * 1024 * 1024) {
        return res.status(400).json({ error: 'ZIP archive must be between 1 byte and 20 MB.' });
      }

      const archive = await JSZip.loadAsync(zipBuffer);
      const rawEntries = Object.values(archive.files).filter((entry) => {
        if (entry.dir) return false;
        const lower = entry.name.toLowerCase();
        if (
          lower.startsWith('__macosx/') ||
          lower.endsWith('/.ds_store') ||
          lower === '.ds_store' ||
          lower.endsWith('/thumbs.db')
        ) {
          return false;
        }
        return true;
      });

      if (rawEntries.length === 0) {
        return res.status(400).json({ error: 'No files were found inside the ZIP archive.' });
      }
      if (rawEntries.length > 200) {
        return res.status(400).json({ error: 'ZIP archive exceeds the 200-file import limit.' });
      }

      // Detect if every entry shares a single wrapper root directory (e.g., dist/index.html)
      const splitPaths = rawEntries.map((e) => e.name.replace(/\\/g, '/').replace(/^\/+/, '').split('/'));
      const firstSegment = splitPaths[0]?.[0];
      const stripWrapper =
        Boolean(firstSegment) &&
        splitPaths.every((parts) => parts.length > 1 && parts[0] === firstSegment);

      let totalUncompressedBytes = 0;
      let importedCount = 0;
      const skipped: string[] = [];
      const preparedFiles: Array<{
        safePath: string;
        fileName: string;
        mimeType: string;
        content: string;
        sizeBytes: number;
      }> = [];

      for (const entry of rawEntries) {
        const cleanRaw = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
        const candidateRaw = stripWrapper ? cleanRaw.slice(firstSegment.length + 1) : cleanRaw;
        const safePath = normalizeWebsitePath(candidateRaw);
        if (!safePath) {
          skipped.push(`${cleanRaw} (invalid path)`);
          continue;
        }
        const fileName = safePath.split('/').pop()!;
        if (!isAllowedWebFile(fileName)) {
          if (isDangerousExecutableFilename(fileName)) {
            await recordSecurityEvent({
              organizationId: req.auth!.organization.id,
              actorProfileId: req.auth!.profile.id,
              ipAddress: getClientIp(req),
              userAgent: req.headers['user-agent'] || null,
              method: req.method,
              path: req.originalUrl,
              feature: 'files',
              eventType: 'upload.blocked_file',
              severity: 'high',
              actionTaken: 'blocked',
              reason: `Blocked executable file "${safePath}" inside ZIP import.`,
            });
            skipped.push(`${safePath} (executable file blocked)`);
          } else {
            skipped.push(`${safePath} (system metadata ignored)`);
          }
          continue;
        }

        const fileBytes = await entry.async('nodebuffer');
        totalUncompressedBytes += fileBytes.length;
        if (totalUncompressedBytes > 40 * 1024 * 1024) {
          return res.status(400).json({ error: 'Uncompressed ZIP content exceeds 40 MB safety limit.' });
        }
        if (fileBytes.length > MAX_FILE_SIZE_BYTES) {
          skipped.push(`${safePath} (exceeds 5 MB per file)`);
          continue;
        }

        const binaryPayload = isBinaryBuffer(fileName, fileBytes);
        const mimeType = inferMimeType(fileName);
        const content = binaryPayload
          ? `data:${mimeType};base64,${fileBytes.toString('base64')}`
          : fileBytes.toString('utf8');
        if (!binaryPayload && access.website.guardianEnabled !== false) {
          const malCheck = scanSingleFileForMalware(safePath, content);
          if (malCheck.blocked) {
            await recordSecurityEvent({
              organizationId: req.auth!.organization.id,
              actorProfileId: req.auth!.profile.id,
              ipAddress: getClientIp(req),
              userAgent: req.headers['user-agent'] || null,
              method: req.method,
              path: req.originalUrl,
              feature: 'files',
              eventType: 'malware.zip_entry_blocked',
              severity: 'critical',
              actionTaken: 'blocked',
              reason: `Site Guardian blocked malicious ZIP entry "${safePath}": ${malCheck.findings[0]?.title || 'suspicious code'}.`,
            });
            skipped.push(`${safePath} (blocked by Site Guardian)`);
            continue;
          }
        }
        preparedFiles.push({
          safePath,
          fileName,
          mimeType,
          content,
          sizeBytes: fileBytes.length,
        });
      }

      if (preparedFiles.length > 0) {
        const incomingBytes = preparedFiles.reduce((sum, f) => sum + f.sizeBytes, 0);
        const storageQuota = await checkWorkspaceStorageQuota(req.auth!.organization.id, incomingBytes);
        if (!storageQuota.allowed) {
          return res.status(402).json({
            error: `ZIP import requires ${Math.ceil(incomingBytes / (1024 * 1024))} MB and exceeds your ${storageQuota.planName} plan storage limit (${storageQuota.maxStorageMb} MB).`,
          });
        }
      }

      const dedupedZipFiles = Array.from(
        new Map(preparedFiles.map((file) => [file.safePath, file])).values()
      );
      for (let i = 0; i < dedupedZipFiles.length; i += 20) {
        const chunk = dedupedZipFiles.slice(i, i + 20);
        await db
          .insert(websiteFiles)
          .values(
            chunk.map((file) => ({
              websiteId: access.website.id,
              path: file.safePath,
              name: file.fileName,
              isDirectory: false,
              mimeType: file.mimeType,
              content: file.content,
              sizeBytes: file.sizeBytes,
              isPublished: false,
              updatedByProfileId: req.auth!.profile.id,
            }))
          )
          .onConflictDoUpdate({
            target: [websiteFiles.websiteId, websiteFiles.path],
            set: {
              content: sql`excluded.content`,
              mimeType: sql`excluded.mime_type`,
              sizeBytes: sql`excluded.size_bytes`,
              isPublished: false,
              updatedByProfileId: sql`excluded.updated_by_profile_id`,
              updatedAt: new Date(),
            },
          });
        importedCount += chunk.length;
      }

      const sourceSync =
        dedupedZipFiles.length > 0
          ? await syncWebsiteChangesToSource({
              organizationId: req.auth!.organization.id,
              websiteId: access.website.id,
              actorProfileId: req.auth!.profile.id,
              commitMessage: `Import ${dedupedZipFiles.length} ZIP file(s) from WebManager Pro`,
              upserts: dedupedZipFiles.map((file) => ({
                path: file.safePath,
                name: file.fileName,
                content: file.content,
              })),
            })
          : undefined;

      await logActivity({
        organizationId: req.auth!.organization.id,
        actorProfileId: req.auth!.profile.id,
        clientId: access.website.clientId,
        websiteId: access.website.id,
        action: 'file.zip_imported',
        entityType: 'website',
        entityId: access.website.id,
        details: {
          importedCount,
          skippedCount: skipped.length,
          ...(sourceSync ? { sourceSyncStatus: sourceSync.status } : {}),
        },
      });

      return res.json({ importedCount, skipped, ...(sourceSync ? { sourceSync } : {}) });
    } catch (error) {
      console.error('Error importing ZIP archive:', error);
      return res.status(400).json({ error: 'Invalid or corrupted ZIP archive.' });
    }
  }
);

app.post(
  '/api/websites/:id/files/import-url',
  sensitiveActionRateLimitMiddleware,
  requireAuth,
  async (req: AuthRequest, res) => {
  try {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access) return res.status(404).json({ error: 'Website not found' });
    if (!access.canEditFiles) {
      return res.status(403).json({ error: 'Read-only access: cannot import files.' });
    }

    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const maxPages = Number(req.body?.maxPages) || 10;
    const includeExternalAssets = req.body?.includeExternalAssets !== false;

    const result = await importWebsiteFromUrl({
      rawUrl,
      maxPages,
      includeExternalAssets,
    });

    if (result.files.length === 0) {
      return res.status(400).json({ error: 'No importable pages or assets were found at that URL.' });
    }

    const incomingBytes = result.files.reduce((sum, f) => sum + (f.sizeBytes || 0), 0);
    if (incomingBytes > 0) {
      const storageQuota = await checkWorkspaceStorageQuota(req.auth!.organization.id, incomingBytes);
      if (!storageQuota.allowed) {
        return res.status(402).json({
          error: `URL import exceeds your ${storageQuota.planName} plan storage limit (${storageQuota.maxStorageMb} MB). Upgrade your plan in Billing.`,
        });
      }
    }

    const cleanUrlFiles: typeof result.files = [];
    for (const file of result.files) {
      if (access.website.guardianEnabled !== false) {
        const malCheck = scanSingleFileForMalware(file.path, file.content);
        if (malCheck.blocked) {
          await recordSecurityEvent({
            organizationId: req.auth!.organization.id,
            actorProfileId: req.auth!.profile.id,
            ipAddress: getClientIp(req),
            userAgent: req.headers['user-agent'] || null,
            method: req.method,
            path: req.originalUrl,
            feature: 'files',
            eventType: 'malware.url_import_blocked',
            severity: 'high',
            actionTaken: 'blocked',
            reason: `Site Guardian blocked suspicious imported file "${file.path}": ${malCheck.findings[0]?.title || 'unsafe pattern'}.`,
          });
          result.skipped.push(`${file.path} (blocked by Site Guardian)`);
          continue;
        }
      }
      cleanUrlFiles.push(file);
    }

    const dedupedUrlFiles = Array.from(
      new Map(cleanUrlFiles.map((file) => [file.path, file])).values()
    );
    for (let i = 0; i < dedupedUrlFiles.length; i += 20) {
      const chunk = dedupedUrlFiles.slice(i, i + 20);
      await db
        .insert(websiteFiles)
        .values(
          chunk.map((file) => ({
            websiteId: access.website.id,
            path: file.path,
            name: file.name,
            isDirectory: false,
            mimeType: file.mimeType,
            content: file.content,
            sizeBytes: file.sizeBytes,
            isPublished: false,
            updatedByProfileId: req.auth!.profile.id,
          }))
        )
        .onConflictDoUpdate({
          target: [websiteFiles.websiteId, websiteFiles.path],
          set: {
            content: sql`excluded.content`,
            mimeType: sql`excluded.mime_type`,
            sizeBytes: sql`excluded.size_bytes`,
            isPublished: false,
            updatedByProfileId: sql`excluded.updated_by_profile_id`,
            updatedAt: new Date(),
          },
        });
    }

    const sourceSync =
      dedupedUrlFiles.length > 0
        ? await syncWebsiteChangesToSource({
            organizationId: req.auth!.organization.id,
            websiteId: access.website.id,
            actorProfileId: req.auth!.profile.id,
            commitMessage: `Import ${dedupedUrlFiles.length} file(s) from ${result.finalEntryUrl} via WebManager Pro`,
            upserts: dedupedUrlFiles.map((file) => ({
              path: file.path,
              name: file.name,
              content: file.content,
            })),
          })
        : undefined;

    await logActivity({
      organizationId: req.auth!.organization.id,
      actorProfileId: req.auth!.profile.id,
      clientId: access.website.clientId,
      websiteId: access.website.id,
      action: 'file.url_imported',
      entityType: 'website',
      entityId: access.website.id,
      details: {
        entryUrl: result.finalEntryUrl,
        pagesImported: result.pagesImported,
        assetsImported: result.assetsImported,
        detectedStack: result.detectedStack,
        skippedCount: result.skipped.length,
        ...(sourceSync ? { sourceSyncStatus: sourceSync.status } : {}),
      },
    });

    return res.json({
      importedCount: result.files.length,
      pagesImported: result.pagesImported,
      assetsImported: result.assetsImported,
      detectedStack: result.detectedStack,
      finalEntryUrl: result.finalEntryUrl,
      skipped: result.skipped,
      ...(sourceSync ? { sourceSync } : {}),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to import website from URL.';
    if (/Private or reserved IP|Local, internal|Blocked non-public IP|Credentials in URL/i.test(message)) {
      await recordSsrfAttempt({
        req,
        organizationId: req.auth!.organization.id,
        actorProfileId: req.auth!.profile.id,
        targetUrl: typeof req.body?.url === 'string' ? req.body.url : '',
        reason: message,
      });
    }
    return res.status(400).json({ error: message });
  }
});

// ============================================================================
// GITHUB INTEGRATION ROUTES (Server-Side OAuth + Encrypted Token Storage)
// ============================================================================

async function handleGitHubRouteError(
  req: AuthRequest,
  res: express.Response,
  error: unknown,
  fallbackMessage: string
) {
  if (error instanceof GitHubApiError) {
    if (error.status === 401) {
      await clearGitHubConnection(req.auth!.organization.id, req.auth!.profile.id);
      return res.status(401).json({
        error: 'GitHub authorization expired or was revoked. Please click "Connect GitHub Account" to sign in again.',
        reconnectRequired: true,
      });
    }
    if (error.status >= 400 && error.status < 500) {
      return res.status(error.status).json({ error: error.message });
    }
  }
  console.error(fallbackMessage, error);
  return res.status(500).json({ error: error instanceof Error ? error.message : fallbackMessage });
}

app.get('/api/github/status', requireAuth, async (req: AuthRequest, res) => {
  try {
    const configured = isGitHubConfigured();
    const callbackUrl = getGitHubCallbackUrl(req);
    const decrypted = await getDecryptedGitHubToken(req.auth!.organization.id, req.auth!.profile.id);
    if (!decrypted) {
      return res.json({
        configured,
        connected: false,
        connection: null,
        callbackUrl,
      });
    }

    if (String(req.query.verify || '') === '1') {
      try {
        await githubApiFetch<{ id: number; login: string }>(decrypted.token, '/user', {
          signal: AbortSignal.timeout(2000),
        });
      } catch (verifyErr) {
        if (verifyErr instanceof GitHubApiError && verifyErr.status === 401) {
          await clearGitHubConnection(req.auth!.organization.id, req.auth!.profile.id);
          return res.json({
            configured,
            connected: false,
            connection: null,
            callbackUrl,
          });
        }
      }
    }

    const connRows = await db
      .select({
        id: githubConnections.id,
        githubLogin: githubConnections.githubLogin,
        scope: githubConnections.scope,
        updatedAt: githubConnections.updatedAt,
      })
      .from(githubConnections)
      .where(
        and(
          eq(githubConnections.organizationId, req.auth!.organization.id),
          eq(githubConnections.profileId, req.auth!.profile.id)
        )
      );

    return res.json({
      configured,
      connected: connRows.length > 0,
      connection: connRows[0] ?? null,
      callbackUrl,
    });
  } catch (error) {
    console.error('Error checking GitHub status:', error);
    return res.status(500).json({ error: 'Failed to check GitHub integration status' });
  }
});

app.get('/api/github/auth-url', requireAuth, async (req: AuthRequest, res) => {
  const callbackUrl = getGitHubCallbackUrl(req);
  if (!isGitHubConfigured()) {
    return res.status(400).json({
      error:
        'GitHub OAuth is not configured on this server. You can connect immediately below using a GitHub Personal Access Token, or add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.',
      callbackUrl,
    });
  }
  const scopeMode = req.auth!.membership.role === 'client' ? 'client' : 'agency';
  const returnTo = sanitizeReturnToPath(req.query.returnTo);
  const state = createGitHubOAuthState({
    organizationId: req.auth!.organization.id,
    profileId: req.auth!.profile.id,
    scope: scopeMode,
    callbackUrl,
    returnTo,
  });

  const params = new URLSearchParams({
    client_id: process.env.GITHUB_CLIENT_ID!,
    redirect_uri: callbackUrl,
    scope: 'repo read:user',
    state,
  });

  return res.json({
    url: `https://github.com/login/oauth/authorize?${params.toString()}`,
    callbackUrl,
  });
});

app.post(
  '/api/github/connect-token',
  sensitiveActionRateLimitMiddleware,
  requireAuth,
  async (req: AuthRequest, res) => {
  try {
    const rawToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!rawToken || rawToken.length < 10 || rawToken.length > 300 || /\s/.test(rawToken)) {
      return res.status(400).json({
        error: 'Enter a valid GitHub Personal Access Token (ghp_... or github_pat_...).',
      });
    }

    const ghRes = await fetch('https://api.github.com/user', {
      signal: AbortSignal.timeout(8000),
      headers: {
        Authorization: `Bearer ${rawToken}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'WebManager-Pro',
      },
    });

    if (!ghRes.ok) {
      return res.status(400).json({
        error:
          ghRes.status === 401
            ? 'GitHub rejected that token (invalid or expired). Generate a fresh token with "repo" access.'
            : `GitHub token verification failed (HTTP ${ghRes.status}).`,
      });
    }

    const ghUser = (await ghRes.json()) as { id?: number; login?: string };
    if (!ghUser?.id || !ghUser?.login) {
      return res.status(400).json({ error: 'Could not read GitHub user profile for that token.' });
    }

    const tokenScope = ghRes.headers.get('x-oauth-scopes') || 'pat';
    const scopeMode = req.auth!.membership.role === 'client' ? 'client' : 'agency';

    await saveGitHubConnection({
      organizationId: req.auth!.organization.id,
      profileId: req.auth!.profile.id,
      scope: scopeMode,
      githubUserId: String(ghUser.id),
      githubLogin: ghUser.login,
      accessToken: rawToken,
      tokenScope,
    });

    await logActivity({
      organizationId: req.auth!.organization.id,
      actorProfileId: req.auth!.profile.id,
      action: 'github.connected',
      entityType: 'github_connection',
      details: { githubLogin: ghUser.login, scope: scopeMode, method: 'personal_access_token' },
    });

    return res.json({
      connected: true,
      githubLogin: ghUser.login,
      scope: scopeMode,
    });
  } catch (error) {
    console.error('Error connecting GitHub via token:', error);
    return res.status(500).json({ error: 'Failed to verify and store GitHub token.' });
  }
});

const handleGitHubCallback = async (req: express.Request, res: express.Response) => {
  try {
    const ghError = typeof req.query.error === 'string' ? req.query.error : '';
    const ghErrorDesc = typeof req.query.error_description === 'string' ? req.query.error_description : '';
    if (ghError) {
      return res.status(400).send(
        `<!doctype html><html><body style="font-family:system-ui,sans-serif;padding:2rem;color:#0f172a;max-width:540px;margin:0 auto">` +
          `<h2>GitHub Authorization Error</h2>` +
          `<p>${escapeHtml(ghErrorDesc || ghError)}</p>` +
          `<p style="color:#475569;font-size:14px">Tip: If this mentions a redirect_uri mismatch, make sure the GitHub OAuth App callback URL matches this site URL, or connect using a GitHub Personal Access Token inside WebManager Pro Settings.</p>` +
          `<p><a href="/dashboard/settings">Return to Settings</a></p></body></html>`
      );
    }

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const parsedState = verifyGitHubOAuthState(state);

    if (!code || !parsedState || !isGitHubConfigured()) {
      return res
        .status(400)
        .send(
          '<!doctype html><html><body style="font-family:system-ui,sans-serif;padding:2rem;color:#0f172a"><h2>GitHub Authorization Expired</h2><p>Invalid or expired GitHub authorization request. Close this tab and try again, or connect with a Personal Access Token.</p></body></html>'
        );
    }

    const callbackUrl = parsedState.callbackUrl || getGitHubCallbackUrl(req);
    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: process.env.GITHUB_CLIENT_ID,
        client_secret: process.env.GITHUB_CLIENT_SECRET,
        code,
        redirect_uri: callbackUrl,
      }),
    });

    const tokenData = (await tokenRes.json()) as {
      access_token?: string;
      scope?: string;
      error?: string;
      error_description?: string;
    };

    if (!tokenData.access_token) {
      return res
        .status(400)
        .send(
          `<!doctype html><html><body style="font-family:system-ui,sans-serif;padding:2rem;color:#0f172a"><h2>GitHub Connection Failed</h2><p>${escapeHtml(
            tokenData.error_description || tokenData.error || 'No token returned from GitHub.'
          )}</p><p><a href="${escapeHtml(sanitizeReturnToPath(parsedState.returnTo))}">Return to WebManager Pro</a></p></body></html>`
        );
    }

    const ghUser = await githubApiFetch<{ id: number; login: string }>(tokenData.access_token, '/user');

    await saveGitHubConnection({
      organizationId: parsedState.organizationId,
      profileId: parsedState.profileId,
      scope: parsedState.scope,
      githubUserId: String(ghUser.id),
      githubLogin: ghUser.login,
      accessToken: tokenData.access_token,
      tokenScope: tokenData.scope,
    });

    await logActivity({
      organizationId: parsedState.organizationId,
      actorProfileId: parsedState.profileId,
      action: 'github.connected',
      entityType: 'github_connection',
      details: { githubLogin: ghUser.login, scope: parsedState.scope, method: 'oauth' },
    });

    const safeReturnTo = sanitizeReturnToPath(parsedState.returnTo);
    const sep = safeReturnTo.includes('?') ? '&' : '?';
    const redirectUrl = `${safeReturnTo}${sep}github=connected`;

    return res.send(`<!doctype html>
<html>
  <body style="font-family: system-ui, sans-serif; padding: 2rem; color: #0f172a;">
    <p>GitHub account <strong>@${escapeHtml(ghUser.login)}</strong> connected successfully. Redirecting...</p>
    <script>
      if (window.opener && !window.opener.closed) {
        try {
          window.opener.postMessage({ type: 'GITHUB_OAUTH_SUCCESS', login: ${JSON.stringify(ghUser.login)} }, window.location.origin);
        } catch (e) {}
        window.close();
      } else {
        window.location.href = ${JSON.stringify(redirectUrl)};
      }
    </script>
  </body>
</html>`);
  } catch (error) {
    console.error('GitHub OAuth callback error:', error);
    return res
      .status(500)
      .send('<!doctype html><html><body style="font-family:system-ui,sans-serif;padding:2rem;color:#0f172a"><p>GitHub connection failed. Please try connecting with a Personal Access Token.</p></body></html>');
  }
};

app.get(['/api/github/callback', '/api/github/callback/'], handleGitHubCallback);

app.delete('/api/github/disconnect', requireAuth, async (req: AuthRequest, res) => {
  try {
    await db
      .delete(githubConnections)
      .where(
        and(
          eq(githubConnections.organizationId, req.auth!.organization.id),
          eq(githubConnections.profileId, req.auth!.profile.id)
        )
      );
    return res.json({ ok: true });
  } catch (error) {
    console.error('Error disconnecting GitHub:', error);
    return res.status(500).json({ error: 'Failed to disconnect GitHub' });
  }
});

app.get('/api/github/repos', requireAuth, async (req: AuthRequest, res) => {
  try {
    const conn = await getDecryptedGitHubToken(req.auth!.organization.id, req.auth!.profile.id);
    if (!conn) {
      return res.status(400).json({ error: 'Connect your GitHub account first to browse repositories.' });
    }
    const repos = await githubApiFetch<
      Array<{
        id: number;
        name: string;
        full_name: string;
        private: boolean;
        html_url: string;
        default_branch: string;
        owner: { login: string };
      }>
    >(conn.token, '/user/repos?sort=updated&per_page=50');

    return res.json(
      repos.map((r) => ({
        id: r.id,
        name: r.name,
        fullName: r.full_name,
        owner: r.owner.login,
        isPrivate: r.private,
        htmlUrl: r.html_url,
        defaultBranch: r.default_branch,
      }))
    );
  } catch (error) {
    return handleGitHubRouteError(req, res, error, 'Failed to list GitHub repositories');
  }
});

app.post('/api/websites/:id/repository', requireAuth, async (req: AuthRequest, res) => {
  try {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access) return res.status(404).json({ error: 'Website not found' });

    const isAgencyStaff = ['super_admin', 'agency_admin', 'staff'].includes(req.auth!.membership.role);
    const { ownershipMode, repoOwner, repoName, defaultBranch, createNewRepo } = req.body ?? {};
    const mode = ownershipMode === 'client_owned' ? 'client_owned' : 'agency_managed';

    if (!isAgencyStaff && mode !== 'client_owned') {
      return res.status(403).json({ error: 'Clients can only connect client-owned repositories.' });
    }

    let finalOwner = typeof repoOwner === 'string' ? repoOwner.trim() : '';
    let finalName = typeof repoName === 'string' ? repoName.trim() : '';
    let finalBranch = typeof defaultBranch === 'string' && defaultBranch.trim() ? defaultBranch.trim() : 'main';

    if (createNewRepo) {
      const conn = await getDecryptedGitHubToken(req.auth!.organization.id, req.auth!.profile.id);
      if (!conn) {
        return res.status(400).json({ error: 'Connect GitHub before creating a new repository.' });
      }
      if (!isValidGitHubIdentifier(finalName)) {
        return res.status(400).json({ error: 'Enter a valid GitHub repository name (letters, numbers, ".", "_", "-").' });
      }
      const createdRepo = await githubApiFetch<{
        name: string;
        html_url: string;
        default_branch: string;
        owner: { login: string };
      }>(conn.token, '/user/repos', {
        method: 'POST',
        body: JSON.stringify({
          name: finalName,
          description: `Managed via WebManager Pro for ${access.website.name}`,
          private: false,
          auto_init: true,
        }),
      });
      finalOwner = createdRepo.owner.login;
      finalName = createdRepo.name;
      finalBranch = createdRepo.default_branch || 'main';
    }

    if (!finalOwner || !finalName) {
      return res.status(400).json({ error: 'Repository owner and name are required.' });
    }
    if (!isValidGitHubIdentifier(finalOwner) || !isValidGitHubIdentifier(finalName) || !isValidGitBranch(finalBranch)) {
      await recordSecurityEvent({
        organizationId: req.auth!.organization.id,
        actorProfileId: req.auth!.profile.id,
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
        method: req.method,
        path: req.originalUrl,
        feature: 'github',
        eventType: 'github.invalid_identifier',
        severity: 'medium',
        actionTaken: 'blocked',
        reason: 'Blocked invalid GitHub repository owner, name, or branch identifier.',
        details: { finalOwner, finalName, finalBranch },
      });
      return res.status(400).json({ error: 'Invalid GitHub repository owner, name, or branch.' });
    }

    const [repo] = await db
      .insert(websiteRepositories)
      .values({
        websiteId: access.website.id,
        ownershipMode: mode,
        provider: 'github',
        repoOwner: finalOwner,
        repoName: finalName,
        defaultBranch: finalBranch,
        connectedByProfileId: req.auth!.profile.id,
      })
      .onConflictDoUpdate({
        target: websiteRepositories.websiteId,
        set: {
          ownershipMode: mode,
          repoOwner: finalOwner,
          repoName: finalName,
          defaultBranch: finalBranch,
          connectedByProfileId: req.auth!.profile.id,
          updatedAt: new Date(),
        },
      })
      .returning();

    await db
      .update(websites)
      .set({
        repositoryUrl: `https://github.com/${finalOwner}/${finalName}`,
        updatedAt: new Date(),
      })
      .where(eq(websites.id, access.website.id));

    await logActivity({
      organizationId: req.auth!.organization.id,
      actorProfileId: req.auth!.profile.id,
      websiteId: access.website.id,
      action: 'repository.linked',
      entityType: 'website_repository',
      entityId: repo.id,
      details: { repo: `${finalOwner}/${finalName}`, ownershipMode: mode },
    });

    return res.json(sanitizeRepositoryRow(repo));
  } catch (error) {
    return handleGitHubRouteError(req, res, error, 'Failed to link repository');
  }
});

app.post(
  '/api/websites/:id/repository/webhook',
  sensitiveActionRateLimitMiddleware,
  requireAuth,
  async (req: AuthRequest, res) => {
    try {
      const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
      if (!access || !access.canEditFiles) {
        return res.status(403).json({ error: 'Insufficient permissions to configure repository webhooks.' });
      }
      const [repo] = await db
        .select()
        .from(websiteRepositories)
        .where(eq(websiteRepositories.websiteId, access.website.id))
        .limit(1);
      if (!repo) {
        return res.status(400).json({ error: 'Link a GitHub repository first before enabling auto-pull webhooks.' });
      }

      const rawSecret = `whsec_${crypto.randomBytes(24).toString('hex')}`;
      const [updated] = await db
        .update(websiteRepositories)
        .set({
          webhookEnabled: true,
          webhookSecretEncrypted: encryptSecret(rawSecret),
          updatedAt: new Date(),
        })
        .where(eq(websiteRepositories.id, repo.id))
        .returning();

      const appBase = (process.env.APP_URL?.trim() || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
      const webhookUrl = `${appBase}/api/webhooks/github/${access.website.id}`;

      await logActivity({
        organizationId: req.auth!.organization.id,
        actorProfileId: req.auth!.profile.id,
        websiteId: access.website.id,
        action: 'repository.webhook_configured',
        entityType: 'website_repository',
        entityId: repo.id,
        details: { repo: `${repo.repoOwner}/${repo.repoName}` },
      });

      return res.json({
        repository: sanitizeRepositoryRow(updated),
        webhookUrl,
        webhookSecret: rawSecret,
      });
    } catch (error) {
      console.error('Failed to configure GitHub webhook:', error);
      return res.status(500).json({ error: 'Failed to configure GitHub auto-pull webhook.' });
    }
  }
);

app.delete(
  '/api/websites/:id/repository/webhook',
  requireAuth,
  async (req: AuthRequest, res) => {
    try {
      const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
      if (!access || !access.canEditFiles) {
        return res.status(403).json({ error: 'Insufficient permissions to disable repository webhooks.' });
      }
      const [repo] = await db
        .select()
        .from(websiteRepositories)
        .where(eq(websiteRepositories.websiteId, access.website.id))
        .limit(1);
      if (!repo) return res.json({ ok: true });

      const [updated] = await db
        .update(websiteRepositories)
        .set({
          webhookEnabled: false,
          webhookSecretEncrypted: null,
          updatedAt: new Date(),
        })
        .where(eq(websiteRepositories.id, repo.id))
        .returning();

      return res.json({ ok: true, repository: sanitizeRepositoryRow(updated) });
    } catch (error) {
      console.error('Failed to disable GitHub webhook:', error);
      return res.status(500).json({ error: 'Failed to disable GitHub webhook.' });
    }
  }
);

app.post('/api/webhooks/github/:websiteId', publicRateLimitMiddleware, async (req, res) => {
  try {
    const websiteId = String(req.params.websiteId || '');
    if (!isValidUuid(websiteId)) {
      return res.status(400).json({ error: 'Invalid website identifier.' });
    }
    const rawBody = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}));
    const event = String(req.headers['x-github-event'] || 'push').trim().toLowerCase();
    const signatureHeader = String(req.headers['x-hub-signature-256'] || '').trim();

    const result = await processIncomingGitHubWebhook({
      websiteId,
      event,
      signatureHeader,
      rawBody,
    });
    return res.status(result.status).json(result.body);
  } catch (error) {
    console.error('Incoming GitHub webhook error:', error);
    return res.status(500).json({ error: 'Webhook processing failed.' });
  }
});

type PullJobStatus = {
  id: string;
  websiteId: string;
  status: 'running' | 'completed' | 'failed';
  stage: string;
  processedFiles: number;
  totalFiles: number;
  skippedCount: number;
  importedCount?: number;
  commitSha?: string;
  branch?: string;
  error?: string;
  errorStatus?: number;
  reconnectRequired?: boolean;
  updatedAt: number;
};

const activePullJobs = new Map<string, PullJobStatus>();

function pruneOldPullJobs() {
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [id, job] of activePullJobs.entries()) {
    if (job.updatedAt < cutoff && job.status !== 'running') {
      activePullJobs.delete(id);
    }
  }
}

app.get('/api/websites/:id/repository/pull/:jobId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access) return res.status(404).json({ error: 'Website not found' });

    const job = activePullJobs.get(String(req.params.jobId));
    if (!job || job.websiteId !== access.website.id) {
      return res.status(404).json({ error: 'Pull job not found or expired.' });
    }
    return res.json({
      jobId: job.id,
      status: job.status,
      stage: job.stage,
      processedFiles: job.processedFiles,
      totalFiles: job.totalFiles,
      skippedCount: job.skippedCount,
      importedCount: job.importedCount,
      commitSha: job.commitSha,
      branch: job.branch,
      error: job.error,
      reconnectRequired: job.reconnectRequired,
    });
  } catch (error) {
    console.error('Failed to read pull job status:', error);
    return res.status(500).json({ error: 'Failed to check pull progress.' });
  }
});

app.post(
  '/api/websites/:id/repository/pull',
  sensitiveActionRateLimitMiddleware,
  requireAuth,
  async (req: AuthRequest, res) => {
  try {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access || !access.canEditFiles) {
      return res.status(403).json({ error: 'Insufficient permissions to pull repository files.' });
    }

    const [repo] = await db
      .select()
      .from(websiteRepositories)
      .where(eq(websiteRepositories.websiteId, access.website.id));
    if (!repo) return res.status(400).json({ error: 'No GitHub repository is linked to this website.' });
    if (!isValidGitHubIdentifier(repo.repoOwner) || !isValidGitHubIdentifier(repo.repoName)) {
      return res.status(400).json({ error: 'Linked GitHub repository identifier is invalid.' });
    }

    const conn = await getDecryptedGitHubToken(req.auth!.organization.id, req.auth!.profile.id);
    if (!conn) return res.status(400).json({ error: 'Connect your GitHub account to pull repository files.' });

    const ownerEnc = encodeURIComponent(repo.repoOwner);
    const nameEnc = encodeURIComponent(repo.repoName);

    let resolved: { branch: string | undefined; isEmptyRepo: boolean; defaultBranch: string };
    try {
      resolved = await resolveGitHubTargetBranch(
        conn.token,
        repo.repoOwner,
        repo.repoName,
        repo.defaultBranch || 'main'
      );
    } catch (branchErr) {
      if (branchErr instanceof GitHubApiError && branchErr.status === 404) {
        return res.status(404).json({
          error: `Repository "${repo.repoOwner}/${repo.repoName}" was not found on GitHub or your account lacks access. If the repository has not been created yet, click "Create New Repo on GitHub".`,
        });
      }
      throw branchErr;
    }

    if (resolved.isEmptyRepo || !resolved.branch) {
      return res.status(400).json({
        error: `Repository "${repo.repoOwner}/${repo.repoName}" is empty and has no commits yet. Click "Commit Source Files to GitHub" first to push your starter files.`,
      });
    }

    const activeBranch = resolved.branch;
    const branchData = await githubApiFetch<{ commit: { sha: string } }>(
      conn.token,
      `/repos/${ownerEnc}/${nameEnc}/branches/${encodeURIComponent(activeBranch)}`,
      { signal: AbortSignal.timeout(15_000) }
    );

    pruneOldPullJobs();
    const jobId = crypto.randomUUID();
    const job: PullJobStatus = {
      id: jobId,
      websiteId: access.website.id,
      status: 'running',
      stage: 'Scanning repository file tree...',
      processedFiles: 0,
      totalFiles: 0,
      skippedCount: 0,
      branch: activeBranch,
      commitSha: branchData.commit.sha,
      updatedAt: Date.now(),
    };
    activePullJobs.set(jobId, job);

    const orgId = req.auth!.organization.id;
    const profileId = req.auth!.profile.id;

    const runPullJob = async () => {
      try {
        const isIgnoredRepoPath = (candidatePath: string): boolean => {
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
        };

        type TreeBlobItem = { path: string; safePath: string; name: string; sha: string; size: number };
        const treeData = await githubApiFetch<{
          tree: Array<{ path: string; type: string; sha: string; size?: number }>;
        }>(
          conn.token,
          `/repos/${ownerEnc}/${nameEnc}/git/trees/${branchData.commit.sha}?recursive=1`,
          { signal: AbortSignal.timeout(20_000) }
        );

        let skippedCount = 0;
        const candidateBlobs: TreeBlobItem[] = [];
        for (const item of treeData.tree) {
          if (item.type !== 'blob') continue;
          if (isIgnoredRepoPath(item.path)) continue;
          const safePath = normalizeWebsitePath(item.path);
          if (!safePath) {
            skippedCount += 1;
            continue;
          }
          const name = safePath.split('/').pop()!;
          if (!isAllowedWebFile(name)) {
            skippedCount += 1;
            continue;
          }
          const size = item.size || 0;
          if (size > MAX_FILE_SIZE_BYTES) {
            skippedCount += 1;
            continue;
          }
          candidateBlobs.push({ path: item.path, safePath, name, sha: item.sha, size });
        }

        const limitedBlobs = candidateBlobs.slice(0, 200);
        if (candidateBlobs.length > 200) {
          skippedCount += candidateBlobs.length - 200;
        }
        job.skippedCount = skippedCount;
        job.totalFiles = limitedBlobs.length;
        job.stage = `Downloading ${limitedBlobs.length} files from GitHub...`;
        job.updatedAt = Date.now();

        type PreparedPulledFile = {
          path: string;
          name: string;
          mimeType: string;
          content: string;
          sizeBytes: number;
        };

        const preparedFiles: PreparedPulledFile[] = [];
        const validPathMap = new Map<string, TreeBlobItem>();
        for (const b of limitedBlobs) {
          validPathMap.set(b.safePath, b);
        }

        let usedZipball = false;
        if (limitedBlobs.length > 0) {
          try {
            const zipRes = await fetch(
              `https://api.github.com/repos/${ownerEnc}/${nameEnc}/zipball/${encodeURIComponent(activeBranch)}`,
              {
                headers: {
                  Authorization: `Bearer ${conn.token}`,
                  Accept: 'application/vnd.github+json',
                  'X-GitHub-Api-Version': '2022-11-28',
                  'User-Agent': 'WebManager-Pro',
                },
                signal: AbortSignal.timeout(90_000),
              }
            );

            if (zipRes.ok) {
              const zipBuffer = Buffer.from(await zipRes.arrayBuffer());
              if (zipBuffer.length > 0 && zipBuffer.length <= 220 * 1024 * 1024) {
                job.stage = 'Extracting repository archive...';
                job.updatedAt = Date.now();
                const archive = await JSZip.loadAsync(zipBuffer);
                const rawEntries = Object.values(archive.files).filter((entry) => !entry.dir);
                const splitPaths = rawEntries.map((e) =>
                  e.name.replace(/\\/g, '/').replace(/^\/+/, '').split('/')
                );
                const firstSegment = splitPaths[0]?.[0];
                const stripWrapper =
                  Boolean(firstSegment) &&
                  splitPaths.every((parts) => parts.length > 1 && parts[0] === firstSegment);

                const matchedEntries: Array<{ entry: JSZip.JSZipObject; meta: TreeBlobItem }> = [];
                for (const entry of rawEntries) {
                  const cleanRaw = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
                  const candidateRaw = stripWrapper ? cleanRaw.slice(firstSegment.length + 1) : cleanRaw;
                  const safePath = normalizeWebsitePath(candidateRaw);
                  if (!safePath) continue;
                  const meta = validPathMap.get(safePath);
                  if (meta) {
                    matchedEntries.push({ entry, meta });
                  }
                }

                for (let i = 0; i < matchedEntries.length; i += 20) {
                  const batch = matchedEntries.slice(i, i + 20);
                  const resolvedBatch = await Promise.all(
                    batch.map(async ({ entry, meta }): Promise<PreparedPulledFile | null> => {
                      const decodedBytes = await entry.async('nodebuffer');
                      if (decodedBytes.length > MAX_FILE_SIZE_BYTES) return null;

                      const mimeType = inferMimeType(meta.name);
                      const binaryPayload = isBinaryBuffer(meta.name, decodedBytes);
                      const decoded = binaryPayload
                        ? `data:${mimeType};base64,${decodedBytes.toString('base64')}`
                        : decodedBytes.toString('utf8');

                      return {
                        path: meta.safePath,
                        name: meta.name,
                        mimeType,
                        content: decoded,
                        sizeBytes: decodedBytes.length,
                      };
                    })
                  );
                  for (const item of resolvedBatch) {
                    if (item) preparedFiles.push(item);
                  }
                }
                usedZipball = true;
              }
            }
          } catch {
            // Fall back to batched blob API below
          }
        } else {
          usedZipball = true;
        }

        if (!usedZipball && limitedBlobs.length > 0) {
          for (let i = 0; i < limitedBlobs.length; i += 10) {
            const batch = limitedBlobs.slice(i, i + 10);
            job.stage = `Downloading files (${Math.min(i + batch.length, limitedBlobs.length)}/${limitedBlobs.length})...`;
            job.updatedAt = Date.now();
            const batchResults = await Promise.all(
              batch.map(async (item): Promise<PreparedPulledFile | null> => {
                const fileJson = await githubApiFetch<{ content?: string; encoding?: string }>(
                  conn.token,
                  `/repos/${ownerEnc}/${nameEnc}/git/blobs/${item.sha}`,
                  { signal: AbortSignal.timeout(20_000) }
                );
                if (!fileJson.content || fileJson.encoding !== 'base64') return null;

                const mimeType = inferMimeType(item.name);
                const rawBase64 = fileJson.content.replace(/\s+/g, '');
                const decodedBytes = Buffer.from(rawBase64, 'base64');
                if (decodedBytes.length > MAX_FILE_SIZE_BYTES) return null;

                const binaryPayload = isBinaryBuffer(item.name, decodedBytes);
                const decoded = binaryPayload
                  ? `data:${mimeType};base64,${rawBase64}`
                  : decodedBytes.toString('utf8');

                return {
                  path: item.safePath,
                  name: item.name,
                  mimeType,
                  content: decoded,
                  sizeBytes: decodedBytes.length,
                };
              })
            );
            for (const f of batchResults) {
              if (f) preparedFiles.push(f);
            }
          }
        }

        // Batch multi-row SQL upserts bounded by row count (<= 15) and payload bytes (<= 3.5 MB)
        job.totalFiles = preparedFiles.length;
        let savedCount = 0;
        let sqlBatch: PreparedPulledFile[] = [];
        let sqlBatchChars = 0;
        const MAX_SQL_BATCH_ROWS = 15;
        const MAX_SQL_BATCH_CHARS = 3_500_000;

        const flushSqlBatch = async () => {
          if (sqlBatch.length === 0) return;
          const chunk = sqlBatch;
          sqlBatch = [];
          sqlBatchChars = 0;
          await db
            .insert(websiteFiles)
            .values(
              chunk.map((file) => ({
                websiteId: access.website.id,
                path: file.path,
                name: file.name,
                isDirectory: false,
                mimeType: file.mimeType,
                content: file.content,
                sizeBytes: file.sizeBytes,
                isPublished: false,
                updatedByProfileId: profileId,
              }))
            )
            .onConflictDoUpdate({
              target: [websiteFiles.websiteId, websiteFiles.path],
              set: {
                content: sql`excluded.content`,
                mimeType: sql`excluded.mime_type`,
                sizeBytes: sql`excluded.size_bytes`,
                isPublished: sql`excluded.is_published`,
                updatedByProfileId: sql`excluded.updated_by_profile_id`,
                updatedAt: sql`excluded.updated_at`,
              },
            });
          savedCount += chunk.length;
          job.processedFiles = savedCount;
          job.stage = `Saving workspace files (${savedCount}/${preparedFiles.length})...`;
          job.updatedAt = Date.now();
        };

        for (const file of preparedFiles) {
          const itemChars = file.content.length;
          if (
            sqlBatch.length > 0 &&
            (sqlBatch.length >= MAX_SQL_BATCH_ROWS || sqlBatchChars + itemChars > MAX_SQL_BATCH_CHARS)
          ) {
            await flushSqlBatch();
          }
          sqlBatch.push(file);
          sqlBatchChars += itemChars;
        }
        await flushSqlBatch();

        const importedCount = preparedFiles.length;
        await db
          .update(websiteRepositories)
          .set({
            defaultBranch: activeBranch,
            lastCommitSha: branchData.commit.sha,
            lastSyncedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(websiteRepositories.id, repo.id));

        await logActivity({
          organizationId: orgId,
          actorProfileId: profileId,
          websiteId: access.website.id,
          action: 'repository.pulled',
          entityType: 'website_repository',
          entityId: repo.id,
          details: { importedCount, skippedCount, commitSha: branchData.commit.sha, branch: activeBranch },
        });

        job.status = 'completed';
        job.stage = 'Completed';
        job.importedCount = importedCount;
        job.processedFiles = importedCount;
        job.commitSha = branchData.commit.sha;
        job.branch = activeBranch;
        job.updatedAt = Date.now();
      } catch (err) {
        if (err instanceof GitHubApiError) {
          if (err.status === 401) {
            await clearGitHubConnection(orgId, profileId);
            job.error =
              'GitHub authorization expired or was revoked. Please click "Connect GitHub Account" to sign in again.';
            job.errorStatus = 401;
            job.reconnectRequired = true;
          } else {
            job.error = err.message;
            job.errorStatus = err.status >= 400 && err.status < 500 ? err.status : 500;
          }
        } else {
          console.error('Failed to pull files from GitHub:', err);
          job.error = err instanceof Error ? err.message : 'Failed to pull files from GitHub';
          job.errorStatus = 500;
        }
        job.status = 'failed';
        job.updatedAt = Date.now();
      }
    };

    const jobPromise = runPullJob();
    await Promise.race([
      jobPromise,
      new Promise<void>((resolve) => setTimeout(resolve, 2500)),
    ]);

    const current = activePullJobs.get(jobId)!;
    if (current.status === 'completed') {
      return res.json({
        status: 'completed',
        importedCount: current.importedCount ?? 0,
        skippedCount: current.skippedCount,
        commitSha: current.commitSha,
        branch: current.branch,
      });
    }
    if (current.status === 'failed') {
      return res.status(current.errorStatus || 500).json({
        error: current.error || 'Failed to pull files from GitHub',
        reconnectRequired: current.reconnectRequired,
      });
    }

    return res.status(202).json({
      status: 'running',
      jobId: current.id,
      stage: current.stage,
      processedFiles: current.processedFiles,
      totalFiles: current.totalFiles,
      skippedCount: current.skippedCount,
    });
  } catch (error) {
    return handleGitHubRouteError(req, res, error, 'Failed to pull files from GitHub');
  }
});

app.post(
  '/api/websites/:id/repository/commit',
  sensitiveActionRateLimitMiddleware,
  requireAuth,
  async (req: AuthRequest, res) => {
  try {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access || !access.canEditFiles) {
      return res.status(403).json({ error: 'Insufficient permissions to commit changes.' });
    }
    const commitMessage =
      typeof req.body?.message === 'string' && req.body.message.trim()
        ? req.body.message.trim().slice(0, 200)
        : `Update ${access.website.name} source files via WebManager Pro`;

    const [repo] = await db
      .select()
      .from(websiteRepositories)
      .where(eq(websiteRepositories.websiteId, access.website.id));
    if (!repo) return res.status(400).json({ error: 'No GitHub repository linked.' });
    if (!isValidGitHubIdentifier(repo.repoOwner) || !isValidGitHubIdentifier(repo.repoName)) {
      return res.status(400).json({ error: 'Linked GitHub repository identifier is invalid.' });
    }

    const conn = await getDecryptedGitHubToken(req.auth!.organization.id, req.auth!.profile.id);
    if (!conn) return res.status(400).json({ error: 'Connect your GitHub account to commit source changes.' });

    const files = await db
      .select()
      .from(websiteFiles)
      .where(and(eq(websiteFiles.websiteId, access.website.id), eq(websiteFiles.isDirectory, false)));

    const hideSecretsEnabled = access.website.hideSecrets !== false;
    const filesToCommit = hideSecretsEnabled
      ? files.filter((f) => !isSensitiveSecretFilePath(f.path))
      : files;
    const skippedSecretFiles = files.length - filesToCommit.length;

    if (filesToCommit.length === 0) {
      return res.status(400).json({
        error:
          skippedSecretFiles > 0
            ? 'All files in this workspace are protected secret files and were skipped from GitHub commit.'
            : 'No source files to commit.',
      });
    }

    let redactedSecretCount = 0;
    const preparedFiles = filesToCommit.map((file) => {
      let commitContent = file.content;
      if (hideSecretsEnabled && !isDataUrlPayload(file.content) && !isKnownBinaryExtension(file.name)) {
        const sanitized = redactSecretsInText(file.content, file.path);
        commitContent = sanitized.redactedContent;
        redactedSecretCount += sanitized.redactedCount;
      }
      return {
        path: file.path,
        base64Content: toGitHubBase64Content(file.name, commitContent),
      };
    });

    const singleCommit = await pushFilesAsSingleCommit({
      token: conn.token,
      owner: repo.repoOwner,
      repoName: repo.repoName,
      requestedBranch: repo.defaultBranch || 'main',
      commitMessage,
      files: preparedFiles,
    });
    const activeBranch = singleCommit.branch;
    const lastSha = singleCommit.commitSha;

    await db
      .update(websiteRepositories)
      .set({
        defaultBranch: activeBranch || repo.defaultBranch,
        lastCommitSha: lastSha,
        lastSyncedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(websiteRepositories.id, repo.id));

    await logActivity({
      organizationId: req.auth!.organization.id,
      actorProfileId: req.auth!.profile.id,
      websiteId: access.website.id,
      action: 'repository.committed',
      entityType: 'website_repository',
      entityId: repo.id,
      details: {
        message: commitMessage,
        commitSha: lastSha,
        fileCount: filesToCommit.length,
        skippedSecretFiles,
        redactedSecretCount,
      },
    });

    return res.json({
      commitSha: lastSha,
      committedFiles: filesToCommit.length,
      skippedSecretFiles,
      redactedSecretCount,
    });
  } catch (error) {
    return handleGitHubRouteError(req, res, error, 'Failed to commit changes to GitHub');
  }
});

// ============================================================================
// PUBLISHING & DEPLOYMENT ROUTES (No Fake Deployments)
// ============================================================================

app.get('/api/websites/:id/deployments', requireAuth, async (req: AuthRequest, res) => {
  try {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access) return res.status(404).json({ error: 'Website not found' });

    const [configRows, historyRows] = await Promise.all([
      db.select().from(deploymentConfigs).where(eq(deploymentConfigs.websiteId, access.website.id)),
      db
        .select({
          id: deployments.id,
          websiteId: deployments.websiteId,
          triggeredByProfileId: deployments.triggeredByProfileId,
          provider: deployments.provider,
          status: deployments.status,
          commitSha: deployments.commitSha,
          liveUrl: deployments.liveUrl,
          logOutput: deployments.logOutput,
          errorMessage: deployments.errorMessage,
          createdAt: deployments.createdAt,
          completedAt: deployments.completedAt,
          snapshotFileCount: sql<number>`coalesce(jsonb_array_length(${deployments.snapshotFilesJson}), 0)`,
        })
        .from(deployments)
        .where(eq(deployments.websiteId, access.website.id))
        .orderBy(desc(deployments.createdAt))
        .limit(25),
    ]);

    return res.json({
      config: configRows[0] ?? null,
      deployments: historyRows.map((row) => ({
        ...row,
        hasSnapshot: Number(row.snapshotFileCount || 0) > 0,
        snapshotFileCount: Number(row.snapshotFileCount || 0),
      })),
    });
  } catch (error) {
    console.error('Error reading deployments:', error);
    return res.status(500).json({ error: 'Failed to load deployment history' });
  }
});

app.put(
  '/api/websites/:id/deployment-config',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    try {
      const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
      if (!access) return res.status(404).json({ error: 'Website not found' });

      const { provider, branch, buildCommand, outputDir, customDomain, autoDeploy } = req.body ?? {};
      const validProvider = ['managed_hosting', 'github_pages', 'vercel', 'custom_domain', 'other'].includes(provider)
        ? provider
        : 'managed_hosting';
      const defaultBranch = validProvider === 'github_pages' ? 'gh-pages' : 'main';

      const [config] = await db
        .insert(deploymentConfigs)
        .values({
          websiteId: access.website.id,
          provider: validProvider,
          branch: typeof branch === 'string' && branch.trim() ? branch.trim() : defaultBranch,
          buildCommand: typeof buildCommand === 'string' ? buildCommand.trim() : '',
          outputDir: typeof outputDir === 'string' && outputDir.trim() ? outputDir.trim() : '/',
          customDomain: typeof customDomain === 'string' ? customDomain.trim() || null : null,
          autoDeploy: Boolean(autoDeploy),
        })
        .onConflictDoUpdate({
          target: deploymentConfigs.websiteId,
          set: {
            provider: validProvider,
            branch: typeof branch === 'string' && branch.trim() ? branch.trim() : defaultBranch,
            buildCommand: typeof buildCommand === 'string' ? buildCommand.trim() : '',
            outputDir: typeof outputDir === 'string' && outputDir.trim() ? outputDir.trim() : '/',
            customDomain: typeof customDomain === 'string' ? customDomain.trim() || null : null,
            autoDeploy: Boolean(autoDeploy),
            updatedAt: new Date(),
          },
        })
        .returning();

      const normalizedCustomDomain =
        typeof customDomain === 'string' ? customDomain.trim() || null : null;

      await db
        .update(websites)
        .set({
          hostingProvider: validProvider,
          ...(customDomain !== undefined ? { domain: normalizedCustomDomain } : {}),
          updatedAt: new Date(),
        })
        .where(eq(websites.id, access.website.id));

      let updatedConfig = config;
      if (normalizedCustomDomain) {
        await verifyAndPersistWebsiteDomain({
          websiteId: access.website.id,
          domain: normalizedCustomDomain,
          provider: validProvider,
          branch: config.branch,
          targetHost: getTargetHostFromRequest(req),
        }).catch((err) => {
          console.error('Auto DNS verification error (deployment config):', err);
          return null;
        });
        const [refreshed] = await db
          .select()
          .from(deploymentConfigs)
          .where(eq(deploymentConfigs.websiteId, access.website.id));
        if (refreshed) updatedConfig = refreshed;
      }

      return res.json(updatedConfig);
    } catch (error) {
      console.error('Error saving deployment config:', error);
      return res.status(500).json({ error: 'Failed to save deployment settings' });
    }
  }
);

app.post(
  '/api/websites/:id/publish',
  sensitiveActionRateLimitMiddleware,
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
    if (!access) return res.status(404).json({ error: 'Website not found' });
    if (!hasStaffPermission(req.auth!, 'publishWebsites')) {
      return res.status(403).json({ error: 'Insufficient permissions to publish websites.' });
    }

    const website = access.website;
    const requestedProvider =
      typeof req.body?.provider === 'string' &&
      ['managed_hosting', 'github_pages', 'vercel', 'custom_domain', 'other'].includes(req.body.provider)
        ? req.body.provider
        : null;

    if (requestedProvider) {
      const requestedBranch =
        typeof req.body?.branch === 'string' && req.body.branch.trim()
          ? req.body.branch.trim()
          : requestedProvider === 'github_pages'
          ? 'gh-pages'
          : 'main';
      const requestedDomain =
        typeof req.body?.customDomain === 'string' ? req.body.customDomain.trim() || null : undefined;

      await db
        .insert(deploymentConfigs)
        .values({
          websiteId: website.id,
          provider: requestedProvider,
          branch: requestedBranch,
          customDomain: requestedDomain ?? website.domain,
          autoDeploy: Boolean(req.body?.autoDeploy),
        })
        .onConflictDoUpdate({
          target: deploymentConfigs.websiteId,
          set: {
            provider: requestedProvider,
            branch: requestedBranch,
            ...(requestedDomain !== undefined ? { customDomain: requestedDomain } : {}),
            ...(req.body?.autoDeploy !== undefined ? { autoDeploy: Boolean(req.body?.autoDeploy) } : {}),
            updatedAt: new Date(),
          },
        });

      await db
        .update(websites)
        .set({ hostingProvider: requestedProvider, updatedAt: new Date() })
        .where(eq(websites.id, website.id));
    }

    const [config] = await db
      .select()
      .from(deploymentConfigs)
      .where(eq(deploymentConfigs.websiteId, website.id));
    const provider = requestedProvider || config?.provider || website.hostingProvider || 'managed_hosting';

    // Create initial 'publishing' record
    const [deployment] = await db
      .insert(deployments)
      .values({
        websiteId: website.id,
        triggeredByProfileId: req.auth!.profile.id,
        provider,
        status: 'publishing',
        logOutput: `Starting ${provider} deployment for ${website.name}...\n`,
      })
      .returning();

    const isGitBackedProvider = provider === 'github_pages' || provider === 'vercel';
    const [repo] = isGitBackedProvider
      ? await db
          .select()
          .from(websiteRepositories)
          .where(eq(websiteRepositories.websiteId, website.id))
      : [];
    const conn = isGitBackedProvider
      ? await getDecryptedGitHubToken(req.auth!.organization.id, req.auth!.profile.id)
      : null;
    const canPublishToGitHub =
      isGitBackedProvider && isGitHubConfigured() && Boolean(conn) && Boolean(repo);

    const hostingRootDomain = getConfiguredHostingRootDomain();
    const isInternalManagedUrl = (rawUrl: string | null | undefined): boolean => {
      const normalized = normalizeHttpUrl(rawUrl);
      if (!normalized) return false;
      try {
        const parsed = new URL(normalized);
        if (parsed.pathname.startsWith('/s/')) return true;
        if (hostingRootDomain && parsed.hostname.endsWith(`.${hostingRootDomain}`)) return true;
        return false;
      } catch {
        return false;
      }
    };
    const resolveExternalVercelUrl = (): string | null => {
      const customHost = normalizeDomainHostname(config?.customDomain || website.domain);
      const existingExternal = !isInternalManagedUrl(website.liveUrl)
        ? normalizeHttpUrl(website.liveUrl)
        : null;
      if (config?.customDomain) {
        const cleanCfgDomain = normalizeDomainHostname(config.customDomain);
        if (cleanCfgDomain) return `https://${cleanCfgDomain}/`;
      }
      if (existingExternal) return existingExternal;
      if (customHost) return `https://${customHost}/`;
      return null;
    };

    try {
      const prePublishFiles = await db
        .select()
        .from(websiteFiles)
        .where(and(eq(websiteFiles.websiteId, website.id), eq(websiteFiles.isDirectory, false)));

      const guardianPreCheck = await runPrePublishGuardianCheck({
        website,
        files: prePublishFiles,
        hostingProvider: provider,
        actorProfileId: req.auth!.profile.id,
        ipAddress: getClientIp(req),
      });

      if (!guardianPreCheck.allowed) {
        const blockMsg = guardianPreCheck.summary;
        const blockerDetails = guardianPreCheck.findings
          .filter((f) => f.blocked)
          .map((f) => `  - [${f.severity.toUpperCase()}] ${f.title}: ${f.description}`)
          .join('\n');
        const [failed] = await db
          .update(deployments)
          .set({
            status: 'failed',
            errorMessage: blockMsg,
            logOutput: deployment.logOutput + `Site Guardian Blocked Publish:\n${blockerDetails}\n`,
            completedAt: new Date(),
          })
          .where(eq(deployments.id, deployment.id))
          .returning();

        return res.status(website.isQuarantined ? 403 : 400).json({
          error: blockMsg,
          guardian: guardianPreCheck,
          deployment: failed,
        });
      }

      if (provider === 'vercel') {
        const files = await db
          .select()
          .from(websiteFiles)
          .where(and(eq(websiteFiles.websiteId, website.id), eq(websiteFiles.isDirectory, false)));

        const hideSecretsEnabled = website.hideSecrets !== false;
        const sensitiveGhFiles = hideSecretsEnabled
          ? files.filter((f) => isSensitiveSecretFilePath(f.path))
          : [];
        const publishableGhRaw = hideSecretsEnabled
          ? files.filter((f) => !isSensitiveSecretFilePath(f.path))
          : files;

        let commitSha: string | null = repo?.lastCommitSha || null;
        let logText = deployment.logOutput;
        let snapshotPayload: Array<{
          path: string;
          name: string;
          mimeType: string;
          content: string;
          sizeBytes: number;
        }> = [];

        if (canPublishToGitHub && conn && repo && publishableGhRaw.length > 0) {
          for (const sf of sensitiveGhFiles) {
            if (sf.isPublished || sf.publishedContent !== null) {
              await db
                .update(websiteFiles)
                .set({ isPublished: false, publishedContent: null, updatedAt: new Date() })
                .where(eq(websiteFiles.id, sf.id));
            }
          }

          let ghRedactedCount = 0;
          const filesForGh = publishableGhRaw.map((f) => {
            if (!hideSecretsEnabled || isDataUrlPayload(f.content) || isKnownBinaryExtension(f.name)) {
              return f;
            }
            const { redactedContent, redactedCount } = redactSecretsInText(f.content, f.path);
            ghRedactedCount += redactedCount;
            return {
              ...f,
              content: redactedContent,
              sizeBytes: Buffer.byteLength(redactedContent, 'utf8'),
            };
          });

          const requestedBranch = (config?.branch || repo.defaultBranch || 'main').trim();
          const singleCommit = await pushFilesAsSingleCommit({
            token: conn.token,
            owner: repo.repoOwner,
            repoName: repo.repoName,
            requestedBranch,
            commitMessage: `Publish ${website.name} (${filesForGh.length} files) via WebManager Pro`,
            files: filesForGh.map((file) => ({
              path: file.path,
              base64Content: toGitHubBase64Content(file.name, file.content),
            })),
          });

          const effectiveBranch = singleCommit.branch;
          commitSha = singleCommit.commitSha;
          logText +=
            (singleCommit.createdNewCommit
              ? `Pushed ${singleCommit.changedFiles} changed file(s) (out of ${singleCommit.totalFiles}) to ${repo.repoOwner}/${repo.repoName}@${effectiveBranch} in 1 single commit (${commitSha.slice(0, 7)}).\n`
              : `All ${singleCommit.totalFiles} file(s) already matched ${repo.repoOwner}/${repo.repoName}@${effectiveBranch} (${commitSha.slice(0, 7)}) — 0 new commits needed.\n`) +
            (sensitiveGhFiles.length > 0 || ghRedactedCount > 0
              ? `Secret Protection: Skipped ${sensitiveGhFiles.length} secret file(s) and masked ${ghRedactedCount} inline secret(s).\n`
              : '') +
            `Vercel Git integration will automatically build and deploy ${repo.repoOwner}/${repo.repoName}@${effectiveBranch}.\n`;

          await db
            .update(websiteRepositories)
            .set({
              defaultBranch: effectiveBranch,
              lastCommitSha: commitSha,
              lastSyncedAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(websiteRepositories.id, repo.id));

          if (config && config.branch !== effectiveBranch) {
            await db
              .update(deploymentConfigs)
              .set({ branch: effectiveBranch, updatedAt: new Date() })
              .where(eq(deploymentConfigs.id, config.id));
          }

          for (const file of filesForGh) {
            if (!file.isPublished || file.publishedContent !== file.content) {
              await db
                .update(websiteFiles)
                .set({ isPublished: true, publishedContent: file.content, updatedAt: new Date() })
                .where(eq(websiteFiles.id, file.id));
            }
          }

          snapshotPayload = filesForGh.map((f) => ({
            path: f.path,
            name: f.name,
            mimeType: f.mimeType,
            content: f.content,
            sizeBytes: f.sizeBytes,
          }));
        }

        const vercelLiveUrl = resolveExternalVercelUrl();
        if (!vercelLiveUrl && !(canPublishToGitHub && publishableGhRaw.length > 0)) {
          const message =
            'Set your Vercel Live Website URL (for example, https://your-app.vercel.app/) in Overview, or link and connect your GitHub repository so Publish Now can push commits to trigger Vercel.';
          const [failed] = await db
            .update(deployments)
            .set({
              status: 'failed',
              errorMessage: message,
              logOutput: logText + `Blocked: ${message}\n`,
              completedAt: new Date(),
            })
            .where(eq(deployments.id, deployment.id))
            .returning();

          return res.status(400).json({ error: message, deployment: failed });
        }

        if (!(canPublishToGitHub && publishableGhRaw.length > 0)) {
          const syncReason = !repo
            ? 'No GitHub repository linked in WebManager Pro; keeping external Vercel deployment URL active without overwriting with static /s/ hosting.'
            : !conn
            ? 'GitHub account is not connected for this user; keeping external Vercel deployment URL active without overwriting with static /s/ hosting.'
            : 'Workspace has no editable source files queued for commit; keeping external Vercel deployment URL active.';
          logText += `${syncReason}\n`;
        }

        if (vercelLiveUrl) {
          logText += `Vercel live URL active at ${vercelLiveUrl}\n`;
        } else {
          logText += 'Tip: Add your Vercel Live Website URL (e.g. https://your-app.vercel.app/) in Overview so Open Live Site and Uptime Monitor point directly to it.\n';
        }

        const [completed] = await db
          .update(deployments)
          .set({
            provider: 'vercel',
            status: 'published',
            commitSha,
            liveUrl: vercelLiveUrl,
            logOutput: logText,
            snapshotFilesJson: snapshotPayload,
            completedAt: new Date(),
          })
          .where(eq(deployments.id, deployment.id))
          .returning();

        await db
          .update(websites)
          .set({
            status: 'active',
            hostingProvider: 'vercel',
            ...(vercelLiveUrl ? { liveUrl: vercelLiveUrl } : {}),
            lastPublishedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(websites.id, website.id));

        await logActivity({
          organizationId: req.auth!.organization.id,
          actorProfileId: req.auth!.profile.id,
          clientId: website.clientId,
          websiteId: website.id,
          action: 'website.published',
          entityType: 'deployment',
          entityId: completed.id,
          details: {
            provider: 'vercel',
            liveUrl: vercelLiveUrl,
            commitSha,
            fileCount: snapshotPayload.length,
          },
        });

        await captureVerifiedSiteBaseline(website.id).catch(() => {});

        return res.json({
          deployment: {
            ...completed,
            snapshotFilesJson: undefined,
            hasSnapshot: snapshotPayload.length > 0,
            snapshotFileCount: snapshotPayload.length,
          },
        });
      }

      if (!canPublishToGitHub) {
        const fallbackReason =
          provider === 'github_pages'
            ? !isGitHubConfigured()
              ? 'GitHub OAuth is not configured on this server; published directly to WebManager Hosted instead.'
              : !conn
              ? 'GitHub account is not connected for this user; published directly to WebManager Hosted instead.'
              : 'No GitHub repository is linked to this website; published directly to WebManager Hosted instead.'
            : null;

        const files = await db
          .select()
          .from(websiteFiles)
          .where(and(eq(websiteFiles.websiteId, website.id), eq(websiteFiles.isDirectory, false)));

        const hideSecretsEnabled = website.hideSecrets !== false;
        const sensitiveFiles = hideSecretsEnabled
          ? files.filter((f) => isSensitiveSecretFilePath(f.path))
          : [];
        const publishableRaw = hideSecretsEnabled
          ? files.filter((f) => !isSensitiveSecretFilePath(f.path))
          : files;

        if (publishableRaw.length === 0) {
          const message =
            sensitiveFiles.length > 0
              ? 'Only protected secret files exist in this workspace. Add public files such as index.html before publishing.'
              : 'Add at least an index.html file in Source & Files before publishing.';
          const [failed] = await db
            .update(deployments)
            .set({
              status: 'failed',
              errorMessage: message,
              logOutput: deployment.logOutput + `Blocked: ${message}\n`,
              completedAt: new Date(),
            })
            .where(eq(deployments.id, deployment.id))
            .returning();

          return res.status(400).json({ error: message, deployment: failed });
        }

        // Ensure protected secret files are never marked published
        for (const sf of sensitiveFiles) {
          if (sf.isPublished || sf.publishedContent !== null) {
            await db
              .update(websiteFiles)
              .set({ isPublished: false, publishedContent: null, updatedAt: new Date() })
              .where(eq(websiteFiles.id, sf.id));
          }
        }

        let redactedSecretsTotal = 0;
        const sortedFiles = [...publishableRaw]
          .sort((a, b) => a.path.localeCompare(b.path))
          .map((f) => {
            if (!hideSecretsEnabled || isDataUrlPayload(f.content) || isKnownBinaryExtension(f.name)) {
              return f;
            }
            const { redactedContent, redactedCount } = redactSecretsInText(f.content, f.path);
            redactedSecretsTotal += redactedCount;
            return {
              ...f,
              content: redactedContent,
              sizeBytes: Buffer.byteLength(redactedContent, 'utf8'),
            };
          });

        const hasher = crypto.createHash('sha256');
        for (const f of sortedFiles) {
          hasher.update(`${f.path}\0${f.content}\0`);
        }
        const snapshotSha = hasher.digest('hex');

        for (const file of sortedFiles) {
          if (!file.isPublished || file.publishedContent !== file.content) {
            await db
              .update(websiteFiles)
              .set({ isPublished: true, publishedContent: file.content, updatedAt: new Date() })
              .where(eq(websiteFiles.id, file.id));
          }
        }

        const rawBase = process.env.APP_URL?.trim() || `${req.protocol}://${req.get('host')}`;
        const appBaseUrl = rawBase.replace(/\/+$/, '');
        const shortSlug = await getUniqueWebsiteShortSlug(website);
        const verifiedDomain =
          config?.domainVerified && (config?.customDomain || website.domain)
            ? normalizeDomainHostname(config?.customDomain || website.domain)
            : null;
        const hostedUrl =
          provider === 'custom_domain' && verifiedDomain
            ? `https://${verifiedDomain}/`
            : hostingRootDomain
            ? `https://${shortSlug}.${hostingRootDomain}/`
            : `${appBaseUrl}/s/${shortSlug}/`;

        const previewList = sortedFiles
          .slice(0, 12)
          .map((f) => `  - ${f.path} (${f.sizeBytes} bytes)`)
          .join('\n');
        const extraLine =
          sortedFiles.length > 12 ? `\n  ...and ${sortedFiles.length - 12} more file(s)` : '';
        const secretProtectionNote =
          sensitiveFiles.length > 0 || redactedSecretsTotal > 0
            ? `\nSecret Protection: Excluded ${sensitiveFiles.length} secret file(s) and masked ${redactedSecretsTotal} inline secret(s) before publishing.\n`
            : '';

        const effectiveProvider = provider === 'github_pages' ? 'managed_hosting' : provider;
        const logText =
          deployment.logOutput +
          (fallbackReason ? `Note: ${fallbackReason}\n` : '') +
          `Snapshotted ${sortedFiles.length} file(s) from database workspace (snapshot ${snapshotSha.slice(0, 7)}):\n` +
          previewList +
          extraLine +
          secretProtectionNote +
          `\nPublished live at ${hostedUrl}\n`;

        const snapshotPayload = sortedFiles.map((f) => ({
          path: f.path,
          name: f.name,
          mimeType: f.mimeType,
          content: f.content,
          sizeBytes: f.sizeBytes,
        }));

        const [completed] = await db
          .update(deployments)
          .set({
            provider: effectiveProvider,
            status: 'published',
            commitSha: snapshotSha,
            liveUrl: hostedUrl,
            logOutput: logText,
            snapshotFilesJson: snapshotPayload,
            completedAt: new Date(),
          })
          .where(eq(deployments.id, deployment.id))
          .returning();

        await db
          .update(websites)
          .set({
            status: 'active',
            hostingProvider: effectiveProvider,
            liveUrl: hostedUrl,
            lastPublishedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(websites.id, website.id));

        if (req.body?.notifyClient === true && website.clientId) {
          const [client] = await db.select().from(clients).where(eq(clients.id, website.clientId));
          if (client) {
            await sendTransactionalEmail({
              to: client.email,
              subject: `${website.name} has been published`,
              text: `Hello ${client.fullName},\n\nYour website ${website.name} has been updated and published.\nLive URL: ${hostedUrl}\n`,
              html: `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a"><h2>Website Published</h2><p>Hello ${escapeHtml(client.fullName)},</p><p><strong>${escapeHtml(website.name)}</strong> is now live at <a href="${escapeHtml(hostedUrl)}">${escapeHtml(hostedUrl)}</a>.</p></div>`,
            });
          }
        }

        await logActivity({
          organizationId: req.auth!.organization.id,
          actorProfileId: req.auth!.profile.id,
          clientId: website.clientId,
          websiteId: website.id,
          action: 'website.published',
          entityType: 'deployment',
          entityId: completed.id,
          details: {
            provider: effectiveProvider,
            liveUrl: hostedUrl,
            snapshotSha,
            fileCount: sortedFiles.length,
          },
        });

        const postVerify = await verifyPublishedSiteAndAutoRollback({
          websiteId: website.id,
          currentDeploymentId: completed.id,
          hostedUrl,
          isInternalManagedHost: true,
        });

        return res.json({
          deployment: {
            ...completed,
            snapshotFilesJson: undefined,
            hasSnapshot: snapshotPayload.length > 0,
            snapshotFileCount: snapshotPayload.length,
          },
          guardian: {
            preCheck: guardianPreCheck,
            postVerify,
          },
        });
      }

      if (!conn || !repo) {
        throw new Error('GitHub connection or repository is missing.');
      }

      const files = await db
        .select()
        .from(websiteFiles)
        .where(and(eq(websiteFiles.websiteId, website.id), eq(websiteFiles.isDirectory, false)));

      const hideSecretsEnabled = website.hideSecrets !== false;
      const sensitiveGhFiles = hideSecretsEnabled
        ? files.filter((f) => isSensitiveSecretFilePath(f.path))
        : [];
      const publishableGhRaw = hideSecretsEnabled
        ? files.filter((f) => !isSensitiveSecretFilePath(f.path))
        : files;

      for (const sf of sensitiveGhFiles) {
        if (sf.isPublished || sf.publishedContent !== null) {
          await db
            .update(websiteFiles)
            .set({ isPublished: false, publishedContent: null, updatedAt: new Date() })
            .where(eq(websiteFiles.id, sf.id));
        }
      }

      let ghRedactedCount = 0;
      const filesForGh = publishableGhRaw.map((f) => {
        if (!hideSecretsEnabled || isDataUrlPayload(f.content) || isKnownBinaryExtension(f.name)) {
          return f;
        }
        const { redactedContent, redactedCount } = redactSecretsInText(f.content, f.path);
        ghRedactedCount += redactedCount;
        return {
          ...f,
          content: redactedContent,
          sizeBytes: Buffer.byteLength(redactedContent, 'utf8'),
        };
      });

      const requestedBranch = (config?.branch || repo.defaultBranch || 'main').trim();
      const singleCommit = await pushFilesAsSingleCommit({
        token: conn.token,
        owner: repo.repoOwner,
        repoName: repo.repoName,
        requestedBranch,
        commitMessage: `Publish ${website.name} (${filesForGh.length} files) via WebManager Pro`,
        files: filesForGh.map((file) => ({
          path: file.path,
          base64Content: toGitHubBase64Content(file.name, file.content),
        })),
      });

      const effectiveBranch = singleCommit.branch;
      const lastSha = singleCommit.commitSha;
      let logText =
        deployment.logOutput +
        (singleCommit.createdNewCommit
          ? `Pushed ${singleCommit.changedFiles} changed file(s) (out of ${singleCommit.totalFiles}) to ${repo.repoOwner}/${repo.repoName}@${effectiveBranch} in 1 single commit (${lastSha.slice(0, 7)}).\n`
          : `All ${singleCommit.totalFiles} file(s) already matched ${repo.repoOwner}/${repo.repoName}@${effectiveBranch} (${lastSha.slice(0, 7)}) — 0 new commits needed.\n`) +
        (sensitiveGhFiles.length > 0 || ghRedactedCount > 0
          ? `Secret Protection: Skipped ${sensitiveGhFiles.length} secret file(s) and masked ${ghRedactedCount} inline secret(s).\n`
          : '');

      await db
        .update(websiteRepositories)
        .set({
          defaultBranch: effectiveBranch,
          lastCommitSha: lastSha,
          lastSyncedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(websiteRepositories.id, repo.id));

      if (config && config.branch !== effectiveBranch) {
        await db
          .update(deploymentConfigs)
          .set({ branch: effectiveBranch, updatedAt: new Date() })
          .where(eq(deploymentConfigs.id, config.id));
      }

      // Enable or verify GitHub Pages
      let pagesUrl = `https://${repo.repoOwner}.github.io/${repo.repoName}/`;
      try {
        const pagesInfo = await githubApiFetch<{ html_url?: string }>(
          conn.token,
          `/repos/${repo.repoOwner}/${repo.repoName}/pages`
        );
        if (pagesInfo.html_url) pagesUrl = pagesInfo.html_url;
      } catch {
        try {
          const createdPages = await githubApiFetch<{ html_url?: string }>(
            conn.token,
            `/repos/${repo.repoOwner}/${repo.repoName}/pages`,
            {
              method: 'POST',
              body: JSON.stringify({ source: { branch: effectiveBranch, path: '/' } }),
            }
          );
          if (createdPages.html_url) pagesUrl = createdPages.html_url;
        } catch (pagesErr) {
          if (pagesErr instanceof GitHubApiError && (pagesErr.status === 422 || pagesErr.status === 403)) {
            throw new GitHubApiError(
              400,
              `Files were pushed to ${repo.repoOwner}/${repo.repoName}@${effectiveBranch}, but GitHub Pages could not be enabled (private repos require a paid GitHub plan). Make the repo Public on GitHub or switch Hosting Provider to "WebManager Hosted (Instant Live URL)".`
            );
          }
          throw pagesErr;
        }
      }

      logText += `GitHub Pages active at ${pagesUrl} (commit ${lastSha.slice(0, 7)})\n`;

      // Mark all published files with sanitized snapshot (skip rows already matching)
      for (const file of filesForGh) {
        if (!file.isPublished || file.publishedContent !== file.content) {
          await db
            .update(websiteFiles)
            .set({ isPublished: true, publishedContent: file.content, updatedAt: new Date() })
            .where(eq(websiteFiles.id, file.id));
        }
      }

      const snapshotPayload = filesForGh.map((f) => ({
        path: f.path,
        name: f.name,
        mimeType: f.mimeType,
        content: f.content,
        sizeBytes: f.sizeBytes,
      }));

      const [completed] = await db
        .update(deployments)
        .set({
          status: 'published',
          commitSha: lastSha,
          liveUrl: pagesUrl,
          logOutput: logText,
          snapshotFilesJson: snapshotPayload,
          completedAt: new Date(),
        })
        .where(eq(deployments.id, deployment.id))
        .returning();

      await db
        .update(websites)
        .set({
          status: 'active',
          liveUrl: pagesUrl,
          lastPublishedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(websites.id, website.id));

      await logActivity({
        organizationId: req.auth!.organization.id,
        actorProfileId: req.auth!.profile.id,
        clientId: website.clientId,
        websiteId: website.id,
        action: 'website.published',
        entityType: 'deployment',
        entityId: completed.id,
        details: { liveUrl: pagesUrl, commitSha: lastSha },
      });

      await captureVerifiedSiteBaseline(website.id).catch(() => {});

      return res.json({
        deployment: {
          ...completed,
          snapshotFilesJson: undefined,
          hasSnapshot: snapshotPayload.length > 0,
          snapshotFileCount: snapshotPayload.length,
        },
      });
    } catch (error) {
      const isGhAuthError = error instanceof GitHubApiError && error.status === 401;
      if (isGhAuthError) {
        await clearGitHubConnection(req.auth!.organization.id, req.auth!.profile.id);
      }
      const msg = isGhAuthError
        ? 'GitHub authorization expired or was revoked. Please reconnect your GitHub account and publish again.'
        : error instanceof Error
        ? error.message
        : 'Deployment failed';
      const [failed] = await db
        .update(deployments)
        .set({
          status: 'failed',
          errorMessage: msg,
          logOutput: deployment.logOutput + `Error: ${msg}\n`,
          completedAt: new Date(),
        })
        .where(eq(deployments.id, deployment.id))
        .returning();
      const statusCode =
        isGhAuthError
          ? 401
          : error instanceof GitHubApiError && error.status >= 400 && error.status < 500
          ? error.status
          : 500;
      return res.status(statusCode).json({
        error: msg,
        deployment: failed,
        ...(isGhAuthError ? { reconnectRequired: true } : {}),
      });
    }
  }
);

app.post(
  '/api/websites/:id/deployments/:deploymentId/rollback',
  sensitiveActionRateLimitMiddleware,
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    try {
      const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
      if (!access) return res.status(404).json({ error: 'Website not found' });
      if (!hasStaffPermission(req.auth!, 'publishWebsites')) {
        return res.status(403).json({ error: 'Insufficient permissions to rollback deployments.' });
      }

      const targetId = String(req.params.deploymentId);
      if (!isValidUuid(targetId)) {
        return res.status(400).json({ error: 'Invalid deployment ID.' });
      }
      const [targetDep] = await db
        .select()
        .from(deployments)
        .where(and(eq(deployments.id, targetId), eq(deployments.websiteId, access.website.id)));

      if (!targetDep) return res.status(404).json({ error: 'Deployment snapshot not found.' });
      const snapshot = targetDep.snapshotFilesJson || [];
      if (snapshot.length === 0) {
        return res.status(400).json({ error: 'This deployment does not contain a restorable file snapshot.' });
      }

      const hideSecretsEnabled = access.website.hideSecrets !== false;
      const sanitizedSnapshot = hideSecretsEnabled
        ? snapshot
            .filter((f) => !isSensitiveSecretFilePath(f.path))
            .map((f) => {
              if (isDataUrlPayload(f.content) || isKnownBinaryExtension(f.name)) return f;
              const { redactedContent } = redactSecretsInText(f.content, f.path);
              return {
                ...f,
                content: redactedContent,
                sizeBytes: Buffer.byteLength(redactedContent, 'utf8'),
              };
            })
        : snapshot;

      const existingBeforeRollback = await db
        .select({ path: websiteFiles.path })
        .from(websiteFiles)
        .where(and(eq(websiteFiles.websiteId, access.website.id), eq(websiteFiles.isDirectory, false)));

      // Remove existing non-directory files and restore snapshot cleanly
      await db
        .delete(websiteFiles)
        .where(and(eq(websiteFiles.websiteId, access.website.id), eq(websiteFiles.isDirectory, false)));

      for (const file of sanitizedSnapshot) {
        await db.insert(websiteFiles).values({
          websiteId: access.website.id,
          path: file.path,
          name: file.name,
          isDirectory: false,
          mimeType: file.mimeType,
          content: file.content,
          publishedContent: file.content,
          isPublished: true,
          sizeBytes: file.sizeBytes,
          updatedByProfileId: req.auth!.profile.id,
        });
      }

      const shortSha = (targetDep.commitSha || targetDep.id).slice(0, 7);
      const restoredPathSet = new Set(sanitizedSnapshot.map((f) => f.path));
      const deletedAfterRollback = existingBeforeRollback
        .filter((f) => !restoredPathSet.has(f.path))
        .map((f) => ({ pathOrPrefix: f.path, isDirectoryPrefix: false }));
      const sourceSync = await syncWebsiteChangesToSource({
        organizationId: req.auth!.organization.id,
        websiteId: access.website.id,
        actorProfileId: req.auth!.profile.id,
        commitMessage: `Rollback ${access.website.name} to snapshot ${shortSha} via WebManager Pro`,
        upserts: sanitizedSnapshot.map((f) => ({ path: f.path, name: f.name, content: f.content })),
        deletes: deletedAfterRollback,
        hideSecretsOverride: hideSecretsEnabled,
      });

      const shortSlug = await getUniqueWebsiteShortSlug(access.website);
      const isExternalVercel =
        access.website.hostingProvider === 'vercel' &&
        Boolean(access.website.liveUrl) &&
        !access.website.liveUrl!.includes('/s/');
      const hostedUrl = isExternalVercel
        ? access.website.liveUrl!
        : `${getBaseUrl(req)}/s/${shortSlug}/`;
      const [rollbackDep] = await db
        .insert(deployments)
        .values({
          websiteId: access.website.id,
          triggeredByProfileId: req.auth!.profile.id,
          provider: isExternalVercel ? 'vercel' : 'managed_hosting',
          status: 'published',
          commitSha: targetDep.commitSha,
          liveUrl: hostedUrl,
          logOutput: `Rolled back ${sanitizedSnapshot.length} file(s) to snapshot ${shortSha}.\nRestored live snapshot at ${hostedUrl}\n${sourceSync.attempted ? `${sourceSync.message}\n` : ''}`,
          snapshotFilesJson: sanitizedSnapshot,
          completedAt: new Date(),
        })
        .returning();

      await db
        .update(websites)
        .set({
          status: 'active',
          liveUrl: hostedUrl,
          lastPublishedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(websites.id, access.website.id));

      await logActivity({
        organizationId: req.auth!.organization.id,
        actorProfileId: req.auth!.profile.id,
        clientId: access.website.clientId,
        websiteId: access.website.id,
        action: 'deployment.rollback',
        entityType: 'deployment',
        entityId: rollbackDep.id,
        details: {
          restoredFromDeploymentId: targetDep.id,
          fileCount: snapshot.length,
          sourceSyncStatus: sourceSync.status,
        },
      });

      return res.json({
        deployment: {
          ...rollbackDep,
          snapshotFilesJson: undefined,
          hasSnapshot: true,
          snapshotFileCount: snapshot.length,
        },
        sourceSync,
      });
    } catch (error) {
      console.error('Error rolling back deployment:', error);
      return res.status(500).json({ error: 'Failed to rollback deployment snapshot' });
    }
  }
);

app.post(
  '/api/websites/:id/verify-domain',
  sensitiveActionRateLimitMiddleware,
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    try {
      const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
      if (!access) return res.status(404).json({ error: 'Website not found' });

      const [[config], [repo]] = await Promise.all([
        db
          .select()
          .from(deploymentConfigs)
          .where(eq(deploymentConfigs.websiteId, access.website.id)),
        db
          .select()
          .from(websiteRepositories)
          .where(eq(websiteRepositories.websiteId, access.website.id)),
      ]);

      const rawInput = String(
        req.body?.domain || config?.customDomain || access.website.domain || ''
      );
      const rawDomain = normalizeDomainHostname(rawInput);

      if (!rawDomain) {
        return res
          .status(400)
          .json({ error: 'Enter a valid domain name (for example, pestokil.co.ke).' });
      }

      const extraTargets =
        (config?.provider || access.website.hostingProvider) === 'github_pages' && repo?.repoOwner
          ? [`${repo.repoOwner.toLowerCase()}.github.io`]
          : [];

      const snapshot = await verifyAndPersistWebsiteDomain({
        websiteId: access.website.id,
        domain: rawDomain,
        provider: config?.provider || access.website.hostingProvider || 'managed_hosting',
        branch: config?.branch || 'main',
        targetHost: getTargetHostFromRequest(req),
        extraTargets,
      });

      if (!snapshot) {
        return res.status(400).json({ error: 'Enter a valid domain name.' });
      }

      if (!access.website.domain || req.body?.domain) {
        await db
          .update(websites)
          .set({ domain: rawDomain, updatedAt: new Date() })
          .where(eq(websites.id, access.website.id));
      }

      return res.json({
        verified: snapshot.verified,
        hasDnsRecords: snapshot.cnameRecords.length > 0 || snapshot.aRecords.length > 0,
        propagationStatus: snapshot.propagationStatus,
        hostname: snapshot.hostname,
        targetHost: snapshot.targetHost,
        acceptedTargets: snapshot.acceptedTargets,
        cnameRecords: snapshot.cnameRecords,
        aRecords: snapshot.aRecords,
        message: snapshot.message,
        checkedAt: snapshot.checkedAt,
      });
    } catch (error) {
      console.error('Domain DNS verification failed:', error);
      return res.status(500).json({ error: 'DNS lookup failed' });
    }
  }
);

app.post(
  '/api/websites/:id/dns-propagation',
  sensitiveActionRateLimitMiddleware,
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    try {
      const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
      if (!access) return res.status(404).json({ error: 'Website not found' });

      const [[config], [repo]] = await Promise.all([
        db
          .select()
          .from(deploymentConfigs)
          .where(eq(deploymentConfigs.websiteId, access.website.id)),
        db
          .select()
          .from(websiteRepositories)
          .where(eq(websiteRepositories.websiteId, access.website.id)),
      ]);

      const rawInput = String(
        req.body?.domain || config?.customDomain || access.website.domain || ''
      );
      const rawDomain = normalizeDomainHostname(rawInput);

      if (!rawDomain) {
        return res
          .status(400)
          .json({ error: 'Enter a valid domain name (for example, pestokil.co.ke).' });
      }

      const extraTargets =
        (config?.provider || access.website.hostingProvider) === 'github_pages' && repo?.repoOwner
          ? [`${repo.repoOwner.toLowerCase()}.github.io`]
          : [];

      const snapshot = await verifyAndPersistGlobalWebsiteDomain({
        websiteId: access.website.id,
        domain: rawDomain,
        provider: config?.provider || access.website.hostingProvider || 'managed_hosting',
        branch: config?.branch || 'main',
        targetHost: getTargetHostFromRequest(req),
        extraTargets,
      });

      if (!snapshot) {
        return res.status(400).json({ error: 'Enter a valid domain name.' });
      }

      return res.json({
        verified: snapshot.verified,
        hasDnsRecords: snapshot.cnameRecords.length > 0 || snapshot.aRecords.length > 0,
        propagationStatus: snapshot.propagationStatus,
        hostname: snapshot.hostname,
        targetHost: snapshot.targetHost,
        acceptedTargets: snapshot.acceptedTargets,
        cnameRecords: snapshot.cnameRecords,
        aRecords: snapshot.aRecords,
        message: snapshot.message,
        checkedAt: snapshot.checkedAt,
        globalResolvers: snapshot.globalResolvers || [],
      });
    } catch (error) {
      console.error('Global DNS propagation lookup failed:', error);
      return res.status(500).json({ error: 'Global DNS lookup failed' });
    }
  }
);

// ============================================================================
// STAFF MANAGEMENT & INVITATIONS
// ============================================================================

app.get(
  '/api/staff',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin']),
  async (req: AuthRequest, res) => {
    try {
      const orgId = req.auth!.organization.id;
      const [members, orgInvites] = await Promise.all([
        db
          .select({
            memberId: organizationMembers.id,
            role: organizationMembers.role,
            permissions: organizationMembers.permissionsJson,
            status: organizationMembers.status,
            createdAt: organizationMembers.createdAt,
            profileId: profiles.id,
            fullName: profiles.fullName,
            email: profiles.email,
            lastLoginAt: profiles.lastLoginAt,
          })
          .from(organizationMembers)
          .innerJoin(profiles, eq(organizationMembers.profileId, profiles.id))
          .where(eq(organizationMembers.organizationId, orgId))
          .orderBy(desc(organizationMembers.createdAt)),
        db
          .select()
          .from(invitations)
          .where(eq(invitations.organizationId, orgId))
          .orderBy(desc(invitations.createdAt)),
      ]);

      return res.json({
        members: members.filter((m) => m.role !== 'client'),
        invitations: orgInvites,
      });
    } catch (error) {
      console.error('Error fetching staff:', error);
      return res.status(500).json({ error: 'Failed to load staff roster' });
    }
  }
);

app.post(
  '/api/staff/invite',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin']),
  async (req: AuthRequest, res) => {
    try {
      const { email, fullName, role } = req.body ?? {};
      const allowedInviteRoles = [
        'agency_admin',
        'developer',
        'hosting_manager',
        'billing_manager',
        'support_staff',
        'staff',
      ];
      if (
        typeof fullName !== 'string' ||
        !fullName.trim() ||
        typeof email !== 'string' ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
        !allowedInviteRoles.includes(role)
      ) {
        return res.status(400).json({ error: 'Valid name, email, and staff role are required.' });
      }

      const seatQuota = await checkWorkspaceQuota(req.auth!.organization.id, 'staff');
      if (!seatQuota.allowed) {
        return res.status(402).json({
          error: `Your ${seatQuota.planName} plan allows up to ${seatQuota.limit} team seats. Upgrade your plan to invite more members.`,
          upgradeRequired: true,
          ...seatQuota,
        });
      }

      const token = generateInviteToken();
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      const [invite] = await db
        .insert(invitations)
        .values({
          organizationId: req.auth!.organization.id,
          email: email.trim().toLowerCase(),
          fullName: fullName.trim().slice(0, 120),
          role,
          token,
          invitedByProfileId: req.auth!.profile.id,
          status: 'pending',
          expiresAt,
        })
        .returning();

      const portalTarget = await getPublicPortalBaseUrl(req);
      const invitePath = `/invite/${token}`;
      const fullInviteUrl = `${portalTarget.url}${invitePath}`;
      const emailResult = await sendTransactionalEmail({
        to: invite.email,
        ...buildInviteEmailPayload({
          recipientName: invite.fullName,
          organizationName: req.auth!.organization.name,
          roleLabel: invite.role === 'agency_admin' ? 'Agency Administrator' : 'Staff Member',
          inviteUrl: fullInviteUrl,
        }),
      });

      await logActivity({
        organizationId: req.auth!.organization.id,
        actorProfileId: req.auth!.profile.id,
        action: 'staff.invited',
        entityType: 'invitation',
        entityId: invite.id,
        details: { email: invite.email, role: invite.role, emailSent: emailResult.sent },
      });

      return res.status(201).json({
        invitation: invite,
        invitePath,
        fullInviteUrl,
        sharedAppLive: portalTarget.sharedLive,
        emailSent: emailResult.sent,
        emailNotice:
          emailResult.sent && !portalTarget.sharedLive
            ? 'Sent with your Dev URL (click Share in Google AI Studio so staff members can open links).'
            : emailResult.reason,
      });
    } catch (error) {
      console.error('Error inviting staff:', error);
      return res.status(500).json({ error: 'Failed to invite staff member' });
    }
  }
);

app.patch(
  '/api/staff/:memberId',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin']),
  async (req: AuthRequest, res) => {
    try {
      const memberId = String(req.params.memberId);
      if (!isValidUuid(memberId)) {
        return res.status(400).json({ error: 'Invalid staff member ID.' });
      }
      const orgId = req.auth!.organization.id;
      const rows = await db
        .select()
        .from(organizationMembers)
        .where(and(eq(organizationMembers.id, memberId), eq(organizationMembers.organizationId, orgId)));
      if (rows.length === 0) return res.status(404).json({ error: 'Member not found' });

      const target = rows[0];
      if (target.role === 'super_admin' && req.auth!.membership.role !== 'super_admin') {
        return res.status(403).json({ error: 'Only a Super Administrator can modify another Super Administrator.' });
      }
      if (target.profileId === req.auth!.profile.id && req.body?.status === 'suspended') {
        return res.status(400).json({ error: 'You cannot suspend your own account.' });
      }

      const { role, status, permissions } = req.body ?? {};
      const nextRole =
        typeof role === 'string' && ['agency_admin', 'staff'].includes(role) ? role : target.role;
      const nextStatus =
        typeof status === 'string' && ['active', 'suspended'].includes(status) ? status : target.status;

      const ALLOWED_PERM_KEYS = [
        'manageClients',
        'manageWebsites',
        'manageStaff',
        'publishWebsites',
        'manageBilling',
      ] as const;
      let nextPermissions = target.permissionsJson;
      if (permissions && typeof permissions === 'object' && !Array.isArray(permissions)) {
        const sanitizedPerms: Record<string, boolean> = {};
        for (const key of ALLOWED_PERM_KEYS) {
          if (typeof (permissions as Record<string, unknown>)[key] === 'boolean') {
            sanitizedPerms[key] = Boolean((permissions as Record<string, unknown>)[key]);
          }
        }
        nextPermissions = { ...(target.permissionsJson || {}), ...sanitizedPerms };
      }

      const [updated] = await db
        .update(organizationMembers)
        .set({
          role: nextRole,
          status: nextStatus,
          permissionsJson: nextPermissions,
          updatedAt: new Date(),
        })
        .where(eq(organizationMembers.id, memberId))
        .returning();

      await db
        .update(profiles)
        .set({ role: nextRole, updatedAt: new Date() })
        .where(eq(profiles.id, target.profileId));

      await logActivity({
        organizationId: orgId,
        actorProfileId: req.auth!.profile.id,
        action: 'staff.permissions_updated',
        entityType: 'organization_member',
        entityId: updated.id,
        details: { role: nextRole, status: nextStatus },
      });

      return res.json(updated);
    } catch (error) {
      console.error('Error updating staff member:', error);
      return res.status(500).json({ error: 'Failed to update staff member' });
    }
  }
);

app.delete(
  '/api/invitations/:id',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin']),
  async (req: AuthRequest, res) => {
    try {
      const invitationId = String(req.params.id);
      if (!isValidUuid(invitationId)) {
        return res.status(400).json({ error: 'Invalid invitation ID.' });
      }
      await db
        .update(invitations)
        .set({ status: 'revoked' })
        .where(
          and(
            eq(invitations.id, invitationId),
            eq(invitations.organizationId, req.auth!.organization.id)
          )
        );
      return res.json({ ok: true });
    } catch (error) {
      console.error('Error revoking invitation:', error);
      return res.status(500).json({ error: 'Failed to revoke invitation' });
    }
  }
);

// ============================================================================
// CHANGE REQUESTS (WITH FILE/IMAGE ATTACHMENTS), UPTIME & SSL, AND INVOICING
// ============================================================================

const MAX_ATTACHMENTS_PER_REQUEST = 5;
const MAX_ATTACHMENT_BYTES = 3 * 1024 * 1024; // 3 MB per attachment
const ALLOWED_ATTACHMENT_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/zip',
  'application/x-zip-compressed',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

type StoredAttachment = {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  dataUrl: string;
};

function sanitizeAttachmentsInput(raw: unknown): StoredAttachment[] {
  if (!Array.isArray(raw)) return [];
  if (raw.length > MAX_ATTACHMENTS_PER_REQUEST) {
    throw new Error(`Maximum ${MAX_ATTACHMENTS_PER_REQUEST} attachments allowed per request.`);
  }
  const parsed: StoredAttachment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const rawName = typeof obj.name === 'string' ? obj.name.trim() : '';
    const dataUrl = typeof obj.dataUrl === 'string' ? obj.dataUrl.trim() : '';
    if (!rawName || !dataUrl) continue;

    const cleanName = path.basename(rawName).replace(/[^\w.\-() ]+/g, '_').slice(0, 120) || 'attachment';
    const match = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
    if (!match) {
      throw new Error(`Attachment "${cleanName}" must be a valid base64 data URL.`);
    }
    const mimeType = match[1].toLowerCase();
    if (!ALLOWED_ATTACHMENT_MIMES.has(mimeType)) {
      throw new Error(
        `Unsupported file type for "${cleanName}". Allowed: PNG, JPG, WEBP, GIF, PDF, TXT, CSV, DOC/DOCX, ZIP.`
      );
    }
    const decoded = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    if (decoded.byteLength === 0 || decoded.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new Error(`Attachment "${cleanName}" exceeds the 3 MB per-file limit.`);
    }
    parsed.push({
      id: crypto.randomUUID(),
      name: cleanName,
      mimeType,
      sizeBytes: decoded.byteLength,
      dataUrl: `data:${mimeType};base64,${decoded.toString('base64')}`,
    });
  }
  return parsed;
}

function formatChangeRequestForClient<T extends { attachmentsJson?: StoredAttachment[] | null }>(row: T) {
  const { attachmentsJson, ...rest } = row;
  const list = Array.isArray(attachmentsJson) ? attachmentsJson : [];
  return {
    ...rest,
    attachments: list.map((att) => ({
      id: att.id,
      name: att.name,
      mimeType: att.mimeType,
      sizeBytes: att.sizeBytes,
      isImage: att.mimeType.startsWith('image/'),
    })),
  };
}

app.get('/api/change-requests', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { organization, membership, clientRecord } = req.auth!;
    if (['super_admin', 'agency_admin', 'staff'].includes(membership.role)) {
      const rows = await db
        .select({
          request: changeRequests,
          websiteName: websites.name,
          clientBusiness: clients.businessName,
        })
        .from(changeRequests)
        .innerJoin(websites, eq(changeRequests.websiteId, websites.id))
        .leftJoin(clients, eq(changeRequests.clientId, clients.id))
        .where(eq(websites.organizationId, organization.id))
        .orderBy(desc(changeRequests.createdAt));

      return res.json(
        rows.map((r) => ({
          ...formatChangeRequestForClient(r.request),
          websiteName: r.websiteName,
          clientBusiness: r.clientBusiness || 'Agency Internal',
        }))
      );
    }

    const memberRows = await db
      .select({ websiteId: websiteMembers.websiteId })
      .from(websiteMembers)
      .where(eq(websiteMembers.profileId, req.auth!.profile.id));
    const memberSiteIds = memberRows.map((m) => m.websiteId);

    if (!clientRecord && memberSiteIds.length === 0) return res.json([]);
    const conditions = [];
    if (clientRecord) conditions.push(eq(changeRequests.clientId, clientRecord.id));
    if (memberSiteIds.length > 0) conditions.push(inArray(changeRequests.websiteId, memberSiteIds));

    const rows = await db
      .select({
        request: changeRequests,
        websiteName: websites.name,
      })
      .from(changeRequests)
      .innerJoin(websites, eq(changeRequests.websiteId, websites.id))
      .where(or(...conditions))
      .orderBy(desc(changeRequests.createdAt));

    return res.json(
      rows.map((r) => ({
        ...formatChangeRequestForClient(r.request),
        websiteName: r.websiteName,
      }))
    );
  } catch (error) {
    console.error('Error loading change requests:', error);
    return res.status(500).json({ error: 'Failed to load change requests' });
  }
});

app.post(
  '/api/change-requests',
  express.json({ limit: '22mb' }),
  requireAuth,
  async (req: AuthRequest, res) => {
    try {
      const { websiteId, title, description, priority, attachments, autoFix } = req.body ?? {};
      if (
        typeof websiteId !== 'string' ||
        typeof title !== 'string' ||
        !title.trim() ||
        typeof description !== 'string' ||
        !description.trim()
      ) {
        return res.status(400).json({ error: 'Website, title, and description are required.' });
      }

      const access = await verifyWebsiteAccess(req.auth!, websiteId);
      if (!access) return res.status(403).json({ error: 'Website access denied.' });

      const resolvedClientId = req.auth!.clientRecord?.id || access.website.clientId || null;
      const isOrgAdminOrStaff = ['super_admin', 'agency_admin', 'staff'].includes(
        req.auth!.membership.role
      );
      if (!resolvedClientId && !isOrgAdminOrStaff) {
        return res.status(400).json({
          error: 'This website must be assigned to a client before submitting change requests.',
        });
      }

      let safeAttachments: StoredAttachment[] = [];
      try {
        safeAttachments = sanitizeAttachmentsInput(attachments);
      } catch (attErr) {
        return res.status(400).json({
          error: attErr instanceof Error ? attErr.message : 'Invalid attachment.',
        });
      }

      const safePriority = ['low', 'normal', 'high', 'urgent'].includes(priority)
        ? priority
        : 'normal';
      const [created] = await db
        .insert(changeRequests)
        .values({
          websiteId: access.website.id,
          clientId: resolvedClientId,
          submittedByProfileId: req.auth!.profile.id,
          title: title.trim().slice(0, 180),
          description: description.trim().slice(0, 4000),
          priority: safePriority,
          status: 'open',
          attachmentsJson: safeAttachments,
        })
        .returning();

      await logActivity({
        organizationId: req.auth!.organization.id,
        actorProfileId: req.auth!.profile.id,
        clientId: resolvedClientId,
        websiteId: access.website.id,
        action: 'change_request.created',
        entityType: 'change_request',
        entityId: created.id,
        details: {
          title: created.title,
          priority: created.priority,
          attachmentCount: safeAttachments.length,
        },
      });

      if (autoFix === true) {
        try {
          const autoFixResult = await resolveChangeRequestAutomatically({
            requestId: created.id,
            organizationId: req.auth!.organization.id,
            actorProfileId: req.auth!.profile.id,
            publishAfterFix: true,
          });
          const [refreshed] = await db
            .select()
            .from(changeRequests)
            .where(eq(changeRequests.id, created.id))
            .limit(1);
          return res.status(201).json({
            ...formatChangeRequestForClient(refreshed || created),
            autoFixResult,
          });
        } catch (autoErr) {
          console.warn('Auto-fix during change-request submission failed:', autoErr);
          const autoFixError =
            autoErr instanceof Error
              ? autoErr.message
              : 'Automated fix encountered an unexpected error.';
          await createNotification({
            organizationId: req.auth!.organization.id,
            clientId: resolvedClientId,
            type: 'system',
            severity: 'warning',
            title: `Change Request: ${created.title}`,
            message: `Saved for manual review on ${access.website.name} (auto-fix note: ${autoFixError}).`,
            linkPath: '/dashboard/requests',
          });
          return res.status(201).json({
            ...formatChangeRequestForClient(created),
            autoFixError,
          });
        }
      }

      await createNotification({
        organizationId: req.auth!.organization.id,
        clientId: resolvedClientId,
        type: 'system',
        severity: safePriority === 'urgent' || safePriority === 'high' ? 'warning' : 'info',
        title: `New change request: ${created.title}`,
        message: `${req.auth!.profile.fullName} requested changes on ${access.website.name} (${safePriority} priority).`,
        linkPath: '/dashboard/requests',
      });

      return res.status(201).json(formatChangeRequestForClient(created));
    } catch (error) {
      console.error('Error submitting change request:', error);
      return res.status(500).json({ error: 'Failed to submit change request' });
    }
  }
);

app.get(
  '/api/change-requests/:id/attachments/:attachmentId',
  requireAuth,
  async (req: AuthRequest, res) => {
    try {
      const requestId = String(req.params.id);
      if (!isValidUuid(requestId)) return res.status(400).json({ error: 'Invalid change request ID.' });
      const attachmentId = String(req.params.attachmentId);

      const rows = await db
        .select({ request: changeRequests, orgId: websites.organizationId })
        .from(changeRequests)
        .innerJoin(websites, eq(changeRequests.websiteId, websites.id))
        .where(eq(changeRequests.id, requestId));

      if (rows.length === 0) {
        return res.status(404).json({ error: 'Change request not found' });
      }

      const access = await verifyWebsiteAccess(req.auth!, rows[0].request.websiteId);
      const isOwnClient =
        Boolean(req.auth!.clientRecord) &&
        req.auth!.clientRecord!.id === rows[0].request.clientId;
      if (!access && !isOwnClient) {
        await recordUnauthorizedAccess({
          req,
          organizationId: req.auth!.organization.id,
          actorProfileId: req.auth!.profile.id,
          reason: 'Attempted unauthorized access to change request attachment.',
        });
        return res.status(403).json({ error: 'Access denied' });
      }

      const attachments = Array.isArray(rows[0].request.attachmentsJson)
        ? rows[0].request.attachmentsJson
        : [];
      const found = attachments.find((a) => a.id === attachmentId);
      if (!found) {
        return res.status(404).json({ error: 'Attachment not found' });
      }

      const match = /^data:([^;]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(found.dataUrl);
      if (!match) {
        return res.status(400).json({ error: 'Corrupt attachment data' });
      }
      const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
      const safeDownloadName = found.name.replace(/"/g, '_');

      res.setHeader('Content-Type', found.mimeType || 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Content-Disposition',
        `${req.query.inline === '1' && found.mimeType.startsWith('image/') ? 'inline' : 'attachment'}; filename="${safeDownloadName}"`
      );
      return res.send(buffer);
    } catch (error) {
      console.error('Error serving attachment:', error);
      return res.status(500).json({ error: 'Failed to load attachment' });
    }
  }
);

app.patch(
  '/api/change-requests/:id',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    try {
      const requestId = String(req.params.id);
      if (!isValidUuid(requestId)) return res.status(400).json({ error: 'Invalid change request ID.' });
      const rows = await db
        .select({ request: changeRequests, orgId: websites.organizationId, websiteName: websites.name })
        .from(changeRequests)
        .innerJoin(websites, eq(changeRequests.websiteId, websites.id))
        .where(and(eq(changeRequests.id, requestId), eq(websites.organizationId, req.auth!.organization.id)));

      if (rows.length === 0) return res.status(404).json({ error: 'Change request not found' });

      const { status, adminResponse } = req.body ?? {};
      const validStatuses = ['open', 'in_review', 'in_progress', 'resolved', 'closed'];
      const [updated] = await db
        .update(changeRequests)
        .set({
          status: validStatuses.includes(status) ? status : rows[0].request.status,
          adminResponse:
            typeof adminResponse === 'string' ? adminResponse.trim() : rows[0].request.adminResponse,
          updatedAt: new Date(),
        })
        .where(eq(changeRequests.id, requestId))
        .returning();

      const [clientRow] = updated.clientId
        ? await db.select().from(clients).where(eq(clients.id, updated.clientId))
        : [undefined];
      if (clientRow && (status || adminResponse)) {
        await sendTransactionalEmail({
          to: clientRow.email,
          subject: `Update on your change request: ${updated.title}`,
          text: `Hello ${clientRow.fullName},\n\nYour request "${updated.title}" for ${rows[0].websiteName} is now "${updated.status}".\n${updated.adminResponse ? `\nAgency Note: ${updated.adminResponse}\n` : ''}`,
          html: `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a"><h2>Change Request Updated</h2><p>Hello ${escapeHtml(clientRow.fullName)},</p><p>Your request <strong>${escapeHtml(updated.title)}</strong> for ${escapeHtml(rows[0].websiteName)} is now <strong>${escapeHtml(updated.status.replace('_', ' '))}</strong>.</p>${updated.adminResponse ? `<p style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px">${escapeHtml(updated.adminResponse)}</p>` : ''}</div>`,
        });
      }

      if (status || adminResponse) {
        await createNotification({
          organizationId: req.auth!.organization.id,
          clientId: updated.clientId,
          type: 'system',
          severity: updated.status === 'resolved' ? 'success' : 'info',
          title: `Request updated: ${updated.title}`,
          message: `Status is now "${updated.status.replace('_', ' ')}" on ${rows[0].websiteName}.`,
          linkPath: '/portal/requests',
        });
      }

      await logActivity({
        organizationId: req.auth!.organization.id,
        actorProfileId: req.auth!.profile.id,
        clientId: updated.clientId,
        websiteId: updated.websiteId,
        action: 'change_request.updated',
        entityType: 'change_request',
        entityId: updated.id,
        details: { status: updated.status },
      });

      return res.json(formatChangeRequestForClient(updated));
    } catch (error) {
      console.error('Error updating change request:', error);
      return res.status(500).json({ error: 'Failed to update change request' });
    }
  }
);

// ============================================================================
// WEBSITE UPTIME & SSL CERTIFICATE MONITORING
// ============================================================================

app.get('/api/websites/:id/uptime', requireAuth, async (req: AuthRequest, res) => {
  try {
    const websiteId = String(req.params.id);
    const access = await verifyWebsiteAccess(req.auth!, websiteId);
    if (!access) return res.status(403).json({ error: 'Website access denied.' });

    const checks = await db
      .select()
      .from(uptimeChecks)
      .where(eq(uptimeChecks.websiteId, websiteId))
      .orderBy(desc(uptimeChecks.checkedAt))
      .limit(25);

    const targetUrl = normalizeMonitorTarget(access.website.liveUrl, access.website.domain);
    return res.json({
      targetUrl,
      latest: checks[0] || null,
      checks,
    });
  } catch (error) {
    console.error('Error loading uptime history:', error);
    return res.status(500).json({ error: 'Failed to load uptime history.' });
  }
});

app.post(
  '/api/websites/:id/uptime/check',
  sensitiveActionRateLimitMiddleware,
  requireAuth,
  async (req: AuthRequest, res) => {
  try {
    const websiteId = String(req.params.id);
    const access = await verifyWebsiteAccess(req.auth!, websiteId);
    if (!access) return res.status(403).json({ error: 'Website access denied.' });

    const result = await runUptimeCheckForWebsite(websiteId);

    await logActivity({
      organizationId: req.auth!.organization.id,
      actorProfileId: req.auth!.profile.id,
      clientId: access.website.clientId,
      websiteId,
      action: 'website.uptime_checked',
      entityType: 'website',
      entityId: websiteId,
      details: {
        isUp: result.check.isUp,
        httpStatus: result.check.httpStatus,
        responseTimeMs: result.check.responseTimeMs,
        sslDaysRemaining: result.check.sslDaysRemaining,
      },
    });

    return res.json(result);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Uptime check failed.';
    if (/Private or reserved IP|Local, internal|Blocked non-public IP|Credentials in URL/i.test(msg)) {
      await recordSsrfAttempt({
        req,
        organizationId: req.auth!.organization.id,
        actorProfileId: req.auth!.profile.id,
        targetUrl: accessLabelFallback(req.params.id),
        reason: msg,
      });
    }
    return res.status(400).json({ error: msg });
  }
});

function accessLabelFallback(id: unknown): string {
  return typeof id === 'string' ? `website:${id}` : 'website:unknown';
}

app.post(
  '/api/admin/uptime/check-all',
  sensitiveActionRateLimitMiddleware,
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    try {
      const orgId = req.auth!.organization.id;
      const orgSites = await db
        .select()
        .from(websites)
        .where(and(eq(websites.organizationId, orgId), eq(websites.status, 'active')))
        .orderBy(desc(websites.updatedAt))
        .limit(25);

      const monitorable = orgSites.filter((s) => normalizeMonitorTarget(s.liveUrl, s.domain));
      let checked = 0;
      let up = 0;
      let down = 0;
      const errors: Array<{ websiteId: string; name: string; error: string }> = [];

      const concurrency = 3;
      for (let i = 0; i < monitorable.length; i += concurrency) {
        const batch = monitorable.slice(i, i + concurrency);
        const results = await Promise.allSettled(
          batch.map((site) => runUptimeCheckForWebsite(site.id))
        );
        results.forEach((r, idx) => {
          const site = batch[idx];
          if (r.status === 'fulfilled') {
            checked++;
            if (r.value.check.isUp) up++;
            else down++;
          } else {
            errors.push({
              websiteId: site.id,
              name: site.name,
              error: r.reason instanceof Error ? r.reason.message : 'Check failed',
            });
          }
        });
      }

      return res.json({
        totalEligible: monitorable.length,
        checked,
        up,
        down,
        errors,
      });
    } catch (error) {
      console.error('Error checking all websites:', error);
      return res.status(500).json({ error: 'Failed to run workspace health checks.' });
    }
  }
);

// ============================================================================
// INVOICING & RETAINER PAYMENT TRACKING
// ============================================================================

function formatMoneyText(amountCents: number, currency: string): string {
  const amount = (amountCents / 100).toFixed(2);
  return `${currency.toUpperCase()} ${amount}`;
}

app.get('/api/invoices', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { organization, membership, clientRecord } = req.auth!;
    const filterClientId = typeof req.query.clientId === 'string' ? req.query.clientId.trim() : '';

    if (['super_admin', 'agency_admin', 'staff'].includes(membership.role)) {
      const condition = filterClientId
        ? and(eq(invoices.organizationId, organization.id), eq(invoices.clientId, filterClientId))
        : eq(invoices.organizationId, organization.id);

      const rows = await db
        .select({
          invoice: invoices,
          clientBusinessName: clients.businessName,
          clientFullName: clients.fullName,
          clientEmail: clients.email,
        })
        .from(invoices)
        .innerJoin(clients, eq(invoices.clientId, clients.id))
        .where(condition)
        .orderBy(desc(invoices.createdAt));

      return res.json(
        rows.map((r) => ({
          ...r.invoice,
          clientBusinessName: r.clientBusinessName,
          clientFullName: r.clientFullName,
          clientEmail: r.clientEmail,
        }))
      );
    }

    if (!clientRecord) {
      return res.json([]);
    }

    const rows = await db
      .select({
        invoice: invoices,
        clientBusinessName: clients.businessName,
        clientFullName: clients.fullName,
        clientEmail: clients.email,
      })
      .from(invoices)
      .innerJoin(clients, eq(invoices.clientId, clients.id))
      .where(
        and(
          eq(invoices.organizationId, organization.id),
          eq(invoices.clientId, clientRecord.id)
        )
      )
      .orderBy(desc(invoices.createdAt));

    return res.json(
      rows.map((r) => ({
        ...r.invoice,
        clientBusinessName: r.clientBusinessName,
        clientFullName: r.clientFullName,
        clientEmail: r.clientEmail,
      }))
    );
  } catch (error) {
    console.error('Error loading invoices:', error);
    return res.status(500).json({ error: 'Failed to load invoices.' });
  }
});

app.post(
  '/api/clients/:id/invoices',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    try {
      const clientId = String(req.params.id);
      if (!isValidUuid(clientId)) return res.status(400).json({ error: 'Invalid client ID.' });
      const orgId = req.auth!.organization.id;

      const [clientRow] = await db
        .select()
        .from(clients)
        .where(and(eq(clients.id, clientId), eq(clients.organizationId, orgId)));
      if (!clientRow) {
        return res.status(404).json({ error: 'Client not found.' });
      }

      const {
        billingPeriod,
        description,
        subtotalCents,
        taxBasisPoints,
        discountCents,
        amountCents,
        currency,
        dueDate,
        notes,
        sendEmail,
      } = req.body ?? {};

      const safeSubtotal =
        typeof subtotalCents === 'number' && Number.isFinite(subtotalCents) && subtotalCents > 0
          ? Math.round(subtotalCents)
          : Math.round(Number(amountCents));
      const safeTaxBp =
        typeof taxBasisPoints === 'number' && Number.isFinite(taxBasisPoints)
          ? Math.max(0, Math.min(5000, Math.round(taxBasisPoints)))
          : 0;
      const safeDiscount =
        typeof discountCents === 'number' && Number.isFinite(discountCents)
          ? Math.max(0, Math.round(discountCents))
          : 0;
      const computedTaxCents = Math.round((Math.max(0, safeSubtotal - safeDiscount) * safeTaxBp) / 10000);
      const computedTotal = Math.max(0, safeSubtotal - safeDiscount + computedTaxCents);

      const parsedAmount =
        typeof subtotalCents === 'number' ? computedTotal : Number(amountCents);
      if (
        !Number.isFinite(parsedAmount) ||
        Math.round(parsedAmount) <= 0 ||
        Math.round(parsedAmount) > 100_000_000_00
      ) {
        return res.status(400).json({ error: 'Invoice amount must be between 0.01 and 100,000,000.00.' });
      }

      const safePeriod =
        typeof billingPeriod === 'string' && billingPeriod.trim()
          ? billingPeriod.trim().slice(0, 80)
          : new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      const safeDescription =
        typeof description === 'string' && description.trim()
          ? description.trim().slice(0, 400)
          : `${clientRow.retainerPlan || 'Monthly Website Retainer'} (${safePeriod})`;
      const safeCurrency =
        typeof currency === 'string' && /^[A-Z]{3}$/i.test(currency.trim())
          ? currency.trim().toUpperCase()
          : (clientRow.currency || req.auth!.organization.currency || 'KES').toUpperCase();

      let parsedDueDate: Date | null = null;
      if (typeof dueDate === 'string' && dueDate.trim()) {
        const dt = new Date(dueDate.trim());
        if (!Number.isNaN(dt.getTime())) parsedDueDate = dt;
      }

      const existingCountRows = await db
        .select({ id: invoices.id })
        .from(invoices)
        .where(eq(invoices.organizationId, orgId));
      const seq = String(existingCountRows.length + 1).padStart(3, '0');
      const ym = new Date().toISOString().slice(0, 7).replace('-', '');
      const invoiceNumber = `INV-${ym}-${seq}`;

      const [created] = await db
        .insert(invoices)
        .values({
          organizationId: orgId,
          clientId: clientRow.id,
          invoiceNumber,
          billingPeriod: safePeriod,
          description: safeDescription,
          subtotalCents: Math.max(0, safeSubtotal),
          taxBasisPoints: safeTaxBp,
          taxCents: computedTaxCents,
          discountCents: safeDiscount,
          amountCents: Math.round(parsedAmount),
          amountPaidCents: 0,
          currency: safeCurrency,
          status: 'pending',
          dueDate: parsedDueDate,
          paymentToken: crypto.randomBytes(16).toString('hex'),
          notes: typeof notes === 'string' && notes.trim() ? notes.trim().slice(0, 1000) : null,
          createdByProfileId: req.auth!.profile.id,
        })
        .returning();

      let emailSent = false;
      if (sendEmail) {
        const emailResult = await sendTransactionalEmail({
          to: clientRow.email,
          subject: `${req.auth!.organization.name}: Invoice ${created.invoiceNumber} (${safePeriod})`,
          text: `Hello ${clientRow.fullName},\n\nA new retainer invoice ${created.invoiceNumber} has been issued for ${clientRow.businessName}.\nAmount: ${formatMoneyText(created.amountCents, created.currency)}\nDescription: ${created.description}${created.dueDate ? `\nDue Date: ${new Date(created.dueDate).toLocaleDateString()}` : ''}\n\nSign in to your client portal to view and print your invoice.`,
          html: `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a"><h2>New Retainer Invoice</h2><p>Hello ${escapeHtml(clientRow.fullName)},</p><p>Invoice <strong>${escapeHtml(created.invoiceNumber)}</strong> has been issued for <strong>${escapeHtml(clientRow.businessName)}</strong>.</p><div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:14px;margin:16px 0"><p style="margin:0 0 6px"><strong>Period:</strong> ${escapeHtml(created.billingPeriod)}</p><p style="margin:0 0 6px"><strong>Amount:</strong> ${escapeHtml(formatMoneyText(created.amountCents, created.currency))}</p><p style="margin:0"><strong>Description:</strong> ${escapeHtml(created.description)}</p>${created.dueDate ? `<p style="margin:6px 0 0"><strong>Due Date:</strong> ${escapeHtml(new Date(created.dueDate).toLocaleDateString())}</p>` : ''}</div><p style="font-size:13px;color:#475569">Sign in to your WebManager Pro client portal to download or print your invoice.</p></div>`,
        });
        emailSent = emailResult.sent;
      }

      await logActivity({
        organizationId: orgId,
        actorProfileId: req.auth!.profile.id,
        clientId: clientRow.id,
        action: 'invoice.created',
        entityType: 'invoice',
        entityId: created.id,
        details: {
          invoiceNumber: created.invoiceNumber,
          amountCents: created.amountCents,
          currency: created.currency,
          emailSent,
        },
      });

      return res.status(201).json({
        ...created,
        clientBusinessName: clientRow.businessName,
        clientFullName: clientRow.fullName,
        clientEmail: clientRow.email,
        emailSent,
      });
    } catch (error) {
      console.error('Error creating invoice:', error);
      return res.status(500).json({ error: 'Failed to create invoice.' });
    }
  }
);

app.patch(
  '/api/invoices/:invoiceId',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    try {
      const invoiceId = String(req.params.invoiceId);
      if (!isValidUuid(invoiceId)) return res.status(400).json({ error: 'Invalid invoice ID.' });
      const orgId = req.auth!.organization.id;

      const [existing] = await db
        .select()
        .from(invoices)
        .where(and(eq(invoices.id, invoiceId), eq(invoices.organizationId, orgId)));
      if (!existing) {
        return res.status(404).json({ error: 'Invoice not found.' });
      }

      const { status, paymentMethod, notes } = req.body ?? {};
      const validStatuses = ['pending', 'paid', 'overdue', 'void'];
      const nextStatus = validStatuses.includes(status) ? status : existing.status;

      let nextPaidAt = existing.paidAt;
      if (nextStatus === 'paid' && !nextPaidAt) {
        nextPaidAt = new Date();
      } else if (nextStatus !== 'paid') {
        nextPaidAt = null;
      }

      const [updated] = await db
        .update(invoices)
        .set({
          status: nextStatus,
          amountPaidCents: nextStatus === 'paid' ? existing.amountCents : existing.amountPaidCents,
          paidAt: nextPaidAt,
          paymentMethod:
            typeof paymentMethod === 'string'
              ? paymentMethod.trim().slice(0, 80) || null
              : existing.paymentMethod,
          notes:
            typeof notes === 'string' ? notes.trim().slice(0, 1000) || null : existing.notes,
          updatedAt: new Date(),
        })
        .where(eq(invoices.id, invoiceId))
        .returning();

      await logActivity({
        organizationId: orgId,
        actorProfileId: req.auth!.profile.id,
        clientId: updated.clientId,
        action: nextStatus === 'paid' ? 'invoice.paid' : 'invoice.updated',
        entityType: 'invoice',
        entityId: updated.id,
        details: {
          invoiceNumber: updated.invoiceNumber,
          status: updated.status,
          paymentMethod: updated.paymentMethod,
        },
      });

      if (nextStatus === 'paid') {
        await reactivateClientAfterPaymentIfClear(updated.clientId, orgId);
      }

      return res.json(updated);
    } catch (error) {
      console.error('Error updating invoice:', error);
      return res.status(500).json({ error: 'Failed to update invoice.' });
    }
  }
);

app.post(
  '/api/invoices/:invoiceId/send',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  async (req: AuthRequest, res) => {
    try {
      const invoiceId = String(req.params.invoiceId);
      if (!isValidUuid(invoiceId)) return res.status(400).json({ error: 'Invalid invoice ID.' });
      const orgId = req.auth!.organization.id;

      const rows = await db
        .select({ invoice: invoices, client: clients })
        .from(invoices)
        .innerJoin(clients, eq(invoices.clientId, clients.id))
        .where(and(eq(invoices.id, invoiceId), eq(invoices.organizationId, orgId)));

      if (rows.length === 0) {
        return res.status(404).json({ error: 'Invoice not found.' });
      }

      const { invoice: inv, client } = rows[0];
      const emailResult = await sendTransactionalEmail({
        to: client.email,
        subject: `${req.auth!.organization.name}: Invoice ${inv.invoiceNumber} (${inv.status === 'paid' ? 'Receipt' : inv.billingPeriod})`,
        text: `Hello ${client.fullName},\n\nInvoice ${inv.invoiceNumber} for ${client.businessName} (${inv.status.toUpperCase()}).\nAmount: ${formatMoneyText(inv.amountCents, inv.currency)}\nDescription: ${inv.description}${inv.dueDate ? `\nDue Date: ${new Date(inv.dueDate).toLocaleDateString()}` : ''}`,
        html: `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a"><h2>${inv.status === 'paid' ? 'Payment Receipt' : 'Retainer Invoice'} · ${escapeHtml(inv.invoiceNumber)}</h2><p>Hello ${escapeHtml(client.fullName)},</p><div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:14px;margin:16px 0"><p style="margin:0 0 6px"><strong>Client:</strong> ${escapeHtml(client.businessName)}</p><p style="margin:0 0 6px"><strong>Period:</strong> ${escapeHtml(inv.billingPeriod)}</p><p style="margin:0 0 6px"><strong>Amount:</strong> ${escapeHtml(formatMoneyText(inv.amountCents, inv.currency))}</p><p style="margin:0 0 6px"><strong>Status:</strong> ${escapeHtml(inv.status.toUpperCase())}</p><p style="margin:0"><strong>Description:</strong> ${escapeHtml(inv.description)}</p></div></div>`,
      });

      if (!emailResult.sent) {
        return res.status(400).json({ error: emailResult.reason || 'Email delivery failed.' });
      }

      return res.json({ sent: true, recipient: client.email });
    } catch (error) {
      console.error('Error emailing invoice:', error);
      return res.status(500).json({ error: 'Failed to send invoice email.' });
    }
  }
);

app.get(
  '/api/email/status',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin', 'staff']),
  (_req, res) => {
    return res.json(getEmailServiceStatus());
  }
);

app.post(
  '/api/email/test',
  sensitiveActionRateLimitMiddleware,
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin']),
  async (req: AuthRequest, res) => {
    const requestedTo = typeof req.body?.to === 'string' ? req.body.to.trim() : '';
    const recipient = requestedTo && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(requestedTo)
      ? requestedTo
      : req.auth!.profile.email;

    const result = await sendTransactionalEmail({
      to: recipient,
      subject: `${req.auth!.organization.name}: Test Email Configuration`,
      text: 'Your WebManager Pro transactional email delivery is active.',
      html: `<div style="font-family:system-ui,sans-serif;padding:20px;color:#0f172a"><h3>Email Delivery Verified</h3><p>Your ${escapeHtml(req.auth!.organization.name)} workspace is ready to deliver client invites, change request replies, and publish alerts.</p></div>`,
    });
    if (!result.sent) {
      return res.status(400).json({ error: result.reason || 'Email delivery failed.' });
    }
    return res.json({ ...result, recipient });
  }
);

app.get('/api/activity', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { organization, membership, clientRecord } = req.auth!;
    if (['super_admin', 'agency_admin', 'staff'].includes(membership.role)) {
      const logs = await db
        .select({
          log: activityLogs,
          actorName: profiles.fullName,
          actorEmail: profiles.email,
        })
        .from(activityLogs)
        .leftJoin(profiles, eq(activityLogs.actorProfileId, profiles.id))
        .where(eq(activityLogs.organizationId, organization.id))
        .orderBy(desc(activityLogs.createdAt))
        .limit(100);

      return res.json(
        logs.map((r) => ({
          ...r.log,
          actorName: r.actorName || 'System',
          actorEmail: r.actorEmail || null,
        }))
      );
    }

    if (!clientRecord) return res.json([]);
    const logs = await db
      .select({
        log: activityLogs,
        actorName: profiles.fullName,
      })
      .from(activityLogs)
      .leftJoin(profiles, eq(activityLogs.actorProfileId, profiles.id))
      .where(
        and(
          eq(activityLogs.organizationId, organization.id),
          eq(activityLogs.clientId, clientRecord.id)
        )
      )
      .orderBy(desc(activityLogs.createdAt))
      .limit(50);

    return res.json(
      logs.map((r) => ({
        ...r.log,
        actorName: r.actorName || 'Agency',
      }))
    );
  } catch (error) {
    console.error('Error fetching activity logs:', error);
    return res.status(500).json({ error: 'Failed to load activity logs' });
  }
});

// ============================================================================
// SECURITY CENTER & BLOCK MANAGEMENT ROUTES (Admin Only)
// ============================================================================

app.get(
  '/api/security/overview',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin']),
  async (req: AuthRequest, res) => {
    try {
      const orgId = req.auth!.organization.id;
      const now = new Date();
      const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

      const [blocks, events, orgMembers] = await Promise.all([
        db
          .select()
          .from(securityBlocks)
          .where(or(eq(securityBlocks.organizationId, orgId), isNull(securityBlocks.organizationId)))
          .orderBy(desc(securityBlocks.updatedAt))
          .limit(100),
        db
          .select({
            event: securityEvents,
            actorName: profiles.fullName,
            actorEmail: profiles.email,
          })
          .from(securityEvents)
          .leftJoin(profiles, eq(securityEvents.actorProfileId, profiles.id))
          .where(or(eq(securityEvents.organizationId, orgId), isNull(securityEvents.organizationId)))
          .orderBy(desc(securityEvents.createdAt))
          .limit(100),
        db
          .select({
            memberId: organizationMembers.id,
            role: organizationMembers.role,
            memberStatus: organizationMembers.status,
            profileId: profiles.id,
            fullName: profiles.fullName,
            email: profiles.email,
            profileStatus: profiles.status,
            failedLoginAttempts: profiles.failedLoginAttempts,
            lockedUntil: profiles.lockedUntil,
            lastLoginAt: profiles.lastLoginAt,
          })
          .from(organizationMembers)
          .innerJoin(profiles, eq(organizationMembers.profileId, profiles.id))
          .where(eq(organizationMembers.organizationId, orgId))
          .orderBy(desc(profiles.updatedAt)),
      ]);

      const activeBlocks = blocks.filter(
        (b) => b.isActive && (!b.expiresAt || b.expiresAt.getTime() > now.getTime())
      );

      const events24h = events.filter((e) => e.event.createdAt >= since24h);
      const blocked24hCount = events24h.filter((e) => e.event.actionTaken === 'blocked').length;
      const highAlerts24hCount = events24h.filter(
        (e) => e.event.severity === 'high' || e.event.severity === 'critical'
      ).length;

      const lockedProfiles = orgMembers.filter(
        (m) =>
          (m.lockedUntil && m.lockedUntil.getTime() > now.getTime()) ||
          m.profileStatus === 'suspended' ||
          m.memberStatus === 'suspended' ||
          m.failedLoginAttempts > 0
      );

      return res.json({
        metrics: {
          activeBlocksCount: activeBlocks.length,
          blocked24hCount,
          highAlerts24hCount,
          lockedAccountsCount: lockedProfiles.filter(
            (m) =>
              (m.lockedUntil && m.lockedUntil.getTime() > now.getTime()) ||
              m.profileStatus === 'suspended' ||
              m.memberStatus === 'suspended'
          ).length,
        },
        blocks,
        events: events.map((r) => ({
          ...r.event,
          actorName: r.actorName || null,
          actorEmail: r.actorEmail || null,
        })),
        lockedProfiles,
      });
    } catch (error) {
      console.error('Error loading security overview:', error);
      return res.status(500).json({ error: 'Failed to load security overview.' });
    }
  }
);

app.post(
  '/api/security/blocks',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin']),
  async (req: AuthRequest, res) => {
    try {
      const { blockType, targetValue, reason, durationMinutes, severity } = req.body ?? {};
      if (!['ip', 'profile', 'email'].includes(blockType)) {
        return res.status(400).json({ error: 'Block type must be ip, email, or profile.' });
      }
      if (typeof targetValue !== 'string' || !targetValue.trim()) {
        return res.status(400).json({ error: 'Target IP, email, or account ID is required.' });
      }
      const trimmedTarget = targetValue.trim().toLowerCase();
      if (blockType === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedTarget)) {
        return res.status(400).json({ error: 'Enter a valid email address to block.' });
      }
      if (blockType === 'profile' && !isValidUuid(trimmedTarget)) {
        return res.status(400).json({ error: 'Enter a valid user account ID to block.' });
      }
      if (blockType === 'ip' && !/^[0-9a-fA-F:.]{3,64}$/.test(trimmedTarget)) {
        return res.status(400).json({ error: 'Enter a valid IPv4 or IPv6 address to block.' });
      }

      const callerIp = getClientIp(req).toLowerCase();
      if (
        (blockType === 'profile' && trimmedTarget === req.auth!.profile.id.toLowerCase()) ||
        (blockType === 'email' && trimmedTarget === req.auth!.profile.email.toLowerCase()) ||
        (blockType === 'ip' && trimmedTarget === callerIp)
      ) {
        return res.status(400).json({ error: 'You cannot block your own active session, email, or IP address.' });
      }

      const cleanReason =
        typeof reason === 'string' && reason.trim()
          ? reason.trim().slice(0, 350)
          : 'Manually blocked by agency administrator';
      const parsedDuration =
        durationMinutes === null || durationMinutes === undefined || durationMinutes === ''
          ? null
          : Number.isFinite(Number(durationMinutes)) && Number(durationMinutes) > 0
          ? Math.min(Math.round(Number(durationMinutes)), 525_600)
          : null;
      const safeSeverity = ['low', 'medium', 'high', 'critical'].includes(severity) ? severity : 'high';

      const block = await createOrExtendBlock({
        organizationId: req.auth!.organization.id,
        blockType,
        targetValue: trimmedTarget,
        reason: cleanReason,
        severity: safeSeverity,
        autoBlocked: false,
        durationMinutes: parsedDuration,
        createdByProfileId: req.auth!.profile.id,
      });

      await recordSecurityEvent({
        organizationId: req.auth!.organization.id,
        actorProfileId: req.auth!.profile.id,
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
        method: req.method,
        path: req.originalUrl,
        feature: 'security',
        eventType: 'security.manual_block_created',
        severity: safeSeverity,
        actionTaken: 'blocked',
        reason: `Manually blocked ${blockType} (${trimmedTarget}): ${cleanReason}`,
        details: { blockId: block.id, durationMinutes: parsedDuration },
      });

      await logActivity({
        organizationId: req.auth!.organization.id,
        actorProfileId: req.auth!.profile.id,
        action: 'security.block_created',
        entityType: 'security_block',
        entityId: block.id,
        details: { blockType, targetValue: trimmedTarget, durationMinutes: parsedDuration },
      });

      return res.status(201).json(block);
    } catch (error) {
      console.error('Error creating security block:', error);
      return res.status(500).json({ error: 'Failed to create security block.' });
    }
  }
);

app.delete(
  '/api/security/blocks/:blockId',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin']),
  async (req: AuthRequest, res) => {
    try {
      const blockId = String(req.params.blockId);
      if (!isValidUuid(blockId)) {
        return res.status(400).json({ error: 'Invalid block ID.' });
      }
      const lifted = await liftSecurityBlock(blockId, req.auth!.organization.id);
      if (!lifted) {
        return res.status(404).json({ error: 'Security block not found.' });
      }

      await recordSecurityEvent({
        organizationId: req.auth!.organization.id,
        actorProfileId: req.auth!.profile.id,
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
        method: req.method,
        path: req.originalUrl,
        feature: 'security',
        eventType: 'security.block_lifted',
        severity: 'low',
        actionTaken: 'logged',
        reason: `Lifted security block ${blockId}.`,
      });

      await logActivity({
        organizationId: req.auth!.organization.id,
        actorProfileId: req.auth!.profile.id,
        action: 'security.block_lifted',
        entityType: 'security_block',
        entityId: blockId,
      });

      return res.json({ ok: true });
    } catch (error) {
      console.error('Error lifting security block:', error);
      return res.status(500).json({ error: 'Failed to lift security block.' });
    }
  }
);

app.post(
  '/api/security/profiles/:profileId/unlock',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin']),
  async (req: AuthRequest, res) => {
    try {
      const targetProfileId = String(req.params.profileId);
      if (!isValidUuid(targetProfileId)) {
        return res.status(400).json({ error: 'Invalid profile ID.' });
      }
      const orgId = req.auth!.organization.id;
      const [member] = await db
        .select()
        .from(organizationMembers)
        .where(
          and(
            eq(organizationMembers.organizationId, orgId),
            eq(organizationMembers.profileId, targetProfileId)
          )
        );
      if (!member) {
        return res.status(404).json({ error: 'Account not found in your organization.' });
      }

      await db
        .update(profiles)
        .set({ failedLoginAttempts: 0, lockedUntil: null, updatedAt: new Date() })
        .where(eq(profiles.id, targetProfileId));

      await recordSecurityEvent({
        organizationId: orgId,
        actorProfileId: req.auth!.profile.id,
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
        method: req.method,
        path: req.originalUrl,
        feature: 'security',
        eventType: 'security.account_unlocked',
        severity: 'low',
        actionTaken: 'logged',
        reason: `Cleared login lockout for profile ${targetProfileId}.`,
      });

      return res.json({ ok: true });
    } catch (error) {
      console.error('Error unlocking account:', error);
      return res.status(500).json({ error: 'Failed to unlock account.' });
    }
  }
);

app.post(
  '/api/security/profiles/:profileId/revoke-sessions',
  requireAuth,
  requireOrgRole(['super_admin', 'agency_admin']),
  async (req: AuthRequest, res) => {
    try {
      const targetProfileId = String(req.params.profileId);
      if (!isValidUuid(targetProfileId)) {
        return res.status(400).json({ error: 'Invalid profile ID.' });
      }
      const orgId = req.auth!.organization.id;
      const [member] = await db
        .select()
        .from(organizationMembers)
        .where(
          and(
            eq(organizationMembers.organizationId, orgId),
            eq(organizationMembers.profileId, targetProfileId)
          )
        );
      if (!member) {
        return res.status(404).json({ error: 'Account not found in your organization.' });
      }
      if (member.role === 'super_admin' && req.auth!.membership.role !== 'super_admin') {
        return res.status(403).json({ error: 'Only a Super Administrator can revoke sessions for another Super Administrator.' });
      }

      await db
        .update(profiles)
        .set({ tokenValidAfter: new Date(), updatedAt: new Date() })
        .where(eq(profiles.id, targetProfileId));

      await recordSecurityEvent({
        organizationId: orgId,
        actorProfileId: req.auth!.profile.id,
        ipAddress: getClientIp(req),
        userAgent: req.headers['user-agent'] || null,
        method: req.method,
        path: req.originalUrl,
        feature: 'security',
        eventType: 'security.sessions_revoked',
        severity: 'medium',
        actionTaken: 'logged',
        reason: `Revoked active sessions for profile ${targetProfileId}.`,
      });

      await logActivity({
        organizationId: orgId,
        actorProfileId: req.auth!.profile.id,
        action: 'security.sessions_revoked',
        entityType: 'profile',
        entityId: targetProfileId,
      });

      return res.json({ ok: true });
    } catch (error) {
      console.error('Error revoking sessions:', error);
      return res.status(500).json({ error: 'Failed to revoke sessions.' });
    }
  }
);

// ============================================================================
// PUBLIC SANDBOXED HOSTED SITES (/sites/:websiteId/*)
// Registered before Vite middleware / SPA fallback so published snapshots resolve directly.
// ============================================================================

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHORT_HEX_PREFIX_REGEX = /^[0-9a-f]{6,12}$/i;

function toWebsiteSlugBase(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'site';
}

async function getUniqueWebsiteShortSlug(site: { id: string; name: string }): Promise<string> {
  const base = toWebsiteSlugBase(site.name);
  const allSites = await db.select({ id: websites.id, name: websites.name }).from(websites);
  const collisions = allSites.filter((w) => w.id !== site.id && toWebsiteSlugBase(w.name) === base);
  if (collisions.length === 0) return base;
  return `${base}-${site.id.slice(0, 4).toLowerCase()}`;
}

async function resolveWebsiteIdFromKey(rawKey: string): Promise<{ websiteId: string; mountPrefix: string } | null> {
  const key = decodeURIComponent(rawKey || '').trim().toLowerCase().replace(/^\/+|\/+$/g, '');
  if (!key) return null;
  if (UUID_REGEX.test(key)) {
    return { websiteId: key, mountPrefix: `/s/${key}` };
  }
  const allSites = await db.select({ id: websites.id, name: websites.name }).from(websites);
  for (const site of allSites) {
    const base = toWebsiteSlugBase(site.name);
    const disambiguated = `${base}-${site.id.slice(0, 4).toLowerCase()}`;
    if (key === disambiguated) {
      return { websiteId: site.id, mountPrefix: `/s/${key}` };
    }
  }
  const baseMatches = allSites.filter((site) => toWebsiteSlugBase(site.name) === key);
  if (baseMatches.length >= 1) {
    return { websiteId: baseMatches[0].id, mountPrefix: `/s/${key}` };
  }
  if (SHORT_HEX_PREFIX_REGEX.test(key)) {
    const prefixMatches = allSites.filter((site) => site.id.toLowerCase().startsWith(key));
    if (prefixMatches.length === 1) {
      return { websiteId: prefixMatches[0].id, mountPrefix: `/s/${key}` };
    }
  }
  return null;
}

function getConfiguredHostingRootDomain(): string | null {
  const raw = (process.env.HOSTING_ROOT_DOMAIN || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^\*\./, '')
    .replace(/^\.+|\.+$/g, '')
    .split('/')[0]
    .split(':')[0];
  return raw && raw.includes('.') ? raw : null;
}

function applyHostedSiteSecurityHeaders(res: express.Response, isDedicatedOrigin = false) {
  if (!isDedicatedOrigin) {
    // Strict sandbox without allow-same-origin isolates third-party client HTML/JS
    // on shared /s/ or /sites/ origins so it cannot access WebManager Pro auth state or APIs.
    res.setHeader('Content-Security-Policy', 'sandbox allow-scripts allow-forms allow-popups');
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
}

function sendHostedNotFound(res: express.Response, message: string, isDedicatedOrigin = false) {
  applyHostedSiteSecurityHeaders(res, isDedicatedOrigin);
  return res
    .status(404)
    .type('text/html; charset=utf-8')
    .send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>Site Not Found</title>` +
        `<style>body{font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px}` +
        `.card{max-width:460px;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:32px}` +
        `h1{font-size:20px;margin:0 0 8px}p{font-size:14px;color:#475569;margin:0;line-height:1.5}</style></head>` +
        `<body><div class="card"><h1>Site Unavailable</h1><p>${message}</p></div></body></html>`
    );
}

function escapeHostedHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function detectUnbuiltSourceEntry(html: string): string | null {
  const match = html.match(
    /<script\b[^>]*src=["']((?!https?:\/\/|\/\/|data:|blob:)[^"']+\.(?:tsx|jsx|ts)(?:[?#][^"']*)?)["'][^>]*>/i
  );
  return match?.[1] || null;
}

function rewriteHostedRootRelativePath(rawPath: string, mountPrefix: string): string {
  if (!mountPrefix) return rawPath;
  if (!rawPath.startsWith('/') || rawPath.startsWith('//')) return rawPath;
  if (rawPath.startsWith(`${mountPrefix}/`) || rawPath === mountPrefix) return rawPath;
  if (rawPath.startsWith('/api/')) return rawPath;
  return `${mountPrefix}${rawPath}`;
}

function rewriteHostedCssUrls(css: string, mountPrefix: string): string {
  return css.replace(/url\(\s*(['"]?)(\/(?!\/)[^)'"]+)\1\s*\)/gi, (_full, quote: string, relPath: string) => {
    const rewritten = rewriteHostedRootRelativePath(relPath, mountPrefix);
    return `url(${quote}${rewritten}${quote})`;
  });
}

function rewriteHostedHtmlPaths(html: string, mountPrefix: string): string {
  let out = html.replace(
    /(\s(?:src|href|poster|action)=)(["'])(\/(?!\/)[^"']*)\2/gi,
    (_full, prefix: string, quote: string, relPath: string) => {
      return `${prefix}${quote}${rewriteHostedRootRelativePath(relPath, mountPrefix)}${quote}`;
    }
  );
  out = out.replace(/(\ssrcset=)(["'])([^"']+)\2/gi, (_full, prefix: string, quote: string, val: string) => {
    const rewritten = val
      .split(',')
      .map((part) => {
        const trimmed = part.trim();
        if (!trimmed) return trimmed;
        const tokens = trimmed.split(/\s+/);
        tokens[0] = rewriteHostedRootRelativePath(tokens[0], mountPrefix);
        return tokens.join(' ');
      })
      .join(', ');
    return `${prefix}${quote}${rewritten}${quote}`;
  });
  return rewriteHostedCssUrls(out, mountPrefix);
}

async function handleServeHostedSite(
  res: express.Response,
  websiteId: string,
  rawWildcard: string,
  mountPrefix = `/sites/${websiteId}`,
  isDedicatedOrigin = false
) {
  try {
    if (!UUID_REGEX.test(websiteId)) {
      return sendHostedNotFound(res, 'This hosted website address is invalid.', isDedicatedOrigin);
    }

    const [siteRow] = await db
      .select({
        id: websites.id,
        name: websites.name,
        status: websites.status,
        hideSecrets: websites.hideSecrets,
        isQuarantined: websites.isQuarantined,
        quarantineReason: websites.quarantineReason,
        guardianEnabled: websites.guardianEnabled,
        autoRestoreEnabled: websites.autoRestoreEnabled,
        lastPublishedAt: websites.lastPublishedAt,
        orgStatus: organizations.status,
        clientStatus: clients.status,
      })
      .from(websites)
      .innerJoin(organizations, eq(websites.organizationId, organizations.id))
      .leftJoin(clients, eq(websites.clientId, clients.id))
      .where(eq(websites.id, websiteId));

    if (!siteRow) {
      return sendHostedNotFound(res, 'No website was found at this address.', isDedicatedOrigin);
    }
    if (siteRow.isQuarantined) {
      applyHostedSiteSecurityHeaders(res, isDedicatedOrigin);
      return res
        .status(503)
        .type('text/html; charset=utf-8')
        .send(
          `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>Website Quarantined</title>` +
            `<style>body{font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px}` +
            `.card{max-width:480px;background:#fff;border:1px solid #fecaca;border-radius:12px;padding:32px}` +
            `h1{font-size:20px;margin:0 0 8px;color:#991b1b}p{font-size:14px;color:#475569;margin:0;line-height:1.5}</style></head>` +
            `<body><div class="card"><h1>Site Temporarily Quarantined</h1><p>${escapeHostedHtml(siteRow.quarantineReason || 'This website was automatically quarantined by Site Guardian to protect visitors from detected unsafe content.')}</p></div></body></html>`
        );
    }
    if (siteRow.status === 'archived') {
      return sendHostedNotFound(res, 'This website is currently archived and offline.', isDedicatedOrigin);
    }
    if (siteRow.status === 'suspended') {
      applyHostedSiteSecurityHeaders(res, isDedicatedOrigin);
      return res
        .status(503)
        .type('text/html; charset=utf-8')
        .send(
          `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>Website Suspended</title>` +
            `<style>body{font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px}` +
            `.card{max-width:460px;background:#fff;border:1px solid #fecaca;border-radius:12px;padding:32px}` +
            `h1{font-size:20px;margin:0 0 8px;color:#991b1b}p{font-size:14px;color:#475569;margin:0;line-height:1.5}</style></head>` +
            `<body><div class="card"><h1>Website Suspended</h1><p>This website has been suspended by the workspace administrator or platform security team. Contact your site administrator for assistance.</p></div></body></html>`
        );
    }
    if (siteRow.orgStatus === 'suspended') {
      applyHostedSiteSecurityHeaders(res, isDedicatedOrigin);
      return res
        .status(503)
        .type('text/html; charset=utf-8')
        .send(
          `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>Service Temporarily Paused</title>` +
            `<style>body{font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px}` +
            `.card{max-width:460px;background:#fff;border:1px solid #fecaca;border-radius:12px;padding:32px}` +
            `h1{font-size:20px;margin:0 0 8px;color:#991b1b}p{font-size:14px;color:#475569;margin:0;line-height:1.5}</style></head>` +
            `<body><div class="card"><h1>Service Temporarily Paused</h1><p>This website is temporarily offline because the agency workspace subscription is suspended pending payment renewal.</p></div></body></html>`
        );
    }
    if (siteRow.clientStatus === 'suspended') {
      applyHostedSiteSecurityHeaders(res, isDedicatedOrigin);
      return res
        .status(503)
        .type('text/html; charset=utf-8')
        .send(
          `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>Account Suspended — Payment Required</title>` +
            `<style>body{font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px}` +
            `.card{max-width:460px;background:#fff;border:1px solid #fecaca;border-radius:12px;padding:32px}` +
            `h1{font-size:20px;margin:0 0 8px;color:#991b1b}p{font-size:14px;color:#475569;margin:0;line-height:1.5}</style></head>` +
            `<body><div class="card"><h1>Service Temporarily Paused</h1><p>This website is paused due to an overdue invoice. Once the open balance is paid via Paystack in the client portal, service resumes automatically.</p></div></body></html>`
        );
    }
    const site = siteRow;

    const trimmed = decodeURIComponent(rawWildcard || '').trim();
    let candidatePaths: string[] = [];
    let normalizedSubpath = '';
    if (!trimmed || trimmed === '/') {
      candidatePaths = ['index.html'];
    } else {
      const normalized = normalizeWebsitePath(trimmed);
      if (!normalized) {
        return sendHostedNotFound(res, 'The requested file path is invalid.', isDedicatedOrigin);
      }
      normalizedSubpath = normalized;
      candidatePaths = [normalized, `${normalized}/index.html`];
    }

    if (site.hideSecrets !== false && candidatePaths.some((p) => isSensitiveSecretFilePath(p))) {
      return sendHostedNotFound(
        res,
        'This resource contains protected configuration and is hidden from public access.',
        isDedicatedOrigin
      );
    }

    let matches = await db
      .select({
        path: websiteFiles.path,
        mimeType: websiteFiles.mimeType,
        publishedContent: websiteFiles.publishedContent,
      })
      .from(websiteFiles)
      .where(
        and(
          eq(websiteFiles.websiteId, websiteId),
          eq(websiteFiles.isDirectory, false),
          eq(websiteFiles.isPublished, true),
          inArray(websiteFiles.path, candidatePaths)
        )
      );

    let matched =
      matches.find((m) => m.path === candidatePaths[0]) ||
      (candidatePaths[1] ? matches.find((m) => m.path === candidatePaths[1]) : undefined);

    // Self-Healing Circuit: if published files were broken/wiped or injected, restore normal state on the spot
    const isBrokenServe =
      Boolean(site.lastPublishedAt) &&
      (!matched ||
        matched.publishedContent === null ||
        (matched.path.toLowerCase() === 'index.html' && matched.publishedContent.trim().length < 15) ||
        scanSingleFileForMalware(matched.path, matched.publishedContent).blocked);

    if (
      isBrokenServe &&
      site.guardianEnabled !== false &&
      site.autoRestoreEnabled !== false
    ) {
      const reason = !matched || matched.publishedContent === null
        ? `Published resource "${candidatePaths[0]}" was missing or wiped`
        : `Published file "${matched.path}" failed live integrity verification`;
      const healed = await healHostedSiteBeforeServe(websiteId, reason).catch(() => false);
      if (healed) {
        matches = await db
          .select({
            path: websiteFiles.path,
            mimeType: websiteFiles.mimeType,
            publishedContent: websiteFiles.publishedContent,
          })
          .from(websiteFiles)
          .where(
            and(
              eq(websiteFiles.websiteId, websiteId),
              eq(websiteFiles.isDirectory, false),
              eq(websiteFiles.isPublished, true),
              inArray(websiteFiles.path, candidatePaths)
            )
          );
        matched =
          matches.find((m) => m.path === candidatePaths[0]) ||
          (candidatePaths[1] ? matches.find((m) => m.path === candidatePaths[1]) : undefined);
      }
    }

    if (!matched || matched.publishedContent === null) {
      const hint =
        candidatePaths[0] === 'index.html'
          ? `Website "${site.name}" has not been published to Built-In Hosting yet. Open its workspace → Publishing → choose WebManager Hosted → click Publish Now.`
          : 'This page has not been published yet, or the requested file does not exist in the latest snapshot.';
      return sendHostedNotFound(res, hint, isDedicatedOrigin);
    }

    if (candidatePaths[1] && matched.path === candidatePaths[1] && !trimmed.endsWith('/')) {
      return res.redirect(302, `${mountPrefix}/${normalizedSubpath}/`);
    }

    if (site.hideSecrets !== false && isSensitiveSecretFilePath(matched.path)) {
      return sendHostedNotFound(
        res,
        'This resource contains protected configuration and is hidden from public access.',
        isDedicatedOrigin
      );
    }

    applyHostedSiteSecurityHeaders(res, isDedicatedOrigin);

    // Never execute server-side scripts (.php, .py, .sh, .rb, etc.); serve safely as plain text.
    const lowerPath = matched.path.toLowerCase();
    const isScriptSource = /\.(php|py|pyw|pyi|sh|bash|zsh|rb|pl|cgi|asp|aspx|jsp)$/i.test(lowerPath);
    let contentType = isScriptSource ? 'text/plain' : matched.mimeType || inferMimeType(matched.path);
    if (isDataUrlPayload(matched.publishedContent) || isKnownBinaryExtension(matched.path)) {
      const binaryBuf = decodeBinaryAssetBuffer(matched.publishedContent);
      if (binaryBuf) {
        res.setHeader('Content-Type', contentType);
        return res.status(200).send(binaryBuf);
      }
    }

    let bodyToSend =
      site.hideSecrets !== false
        ? redactSecretsInText(matched.publishedContent, matched.path).redactedContent
        : matched.publishedContent;

    if (contentType.startsWith('text/html')) {
      const unbuiltEntry = detectUnbuiltSourceEntry(bodyToSend);
      if (unbuiltEntry) {
        return res
          .status(200)
          .type('text/html; charset=utf-8')
          .send(
            `<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />` +
              `<title>${escapeHostedHtml(site.name)} — Build Output Required</title>` +
              `<style>body{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px}` +
              `.card{max-width:520px;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:28px;box-shadow:0 1px 3px rgba(15,23,42,.05)}` +
              `.badge{display:inline-block;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:#b45309;background:#fef3c7;border:1px solid #fde68a;border-radius:999px;padding:3px 10px;margin-bottom:12px}` +
              `h1{font-size:19px;margin:0 0 10px}p{font-size:14px;color:#475569;margin:0 0 12px;line-height:1.55}` +
              `code{font-family:ui-monospace,monospace;font-size:12px;background:#f1f5f9;padding:2px 6px;border-radius:4px;color:#0f172a}</style></head>` +
              `<body><div class="card"><span class="badge">Uncompiled Source Repository</span>` +
              `<h1>Build Output Required for Static Hosting</h1>` +
              `<p><strong>${escapeHostedHtml(site.name)}</strong> references an uncompiled module entry (<code>${escapeHostedHtml(unbuiltEntry)}</code>). Web browsers cannot run raw TypeScript or JSX files directly without a build step.</p>` +
              `<p>Upload the compiled static output (e.g. from your <code>dist/</code> folder) or static HTML, CSS, and JavaScript files in the workspace and publish again.</p></div></body></html>`
          );
      }
      bodyToSend = rewriteHostedHtmlPaths(bodyToSend, mountPrefix);
    } else if (contentType.startsWith('text/css')) {
      bodyToSend = rewriteHostedCssUrls(bodyToSend, mountPrefix);
    }

    if (
      contentType.startsWith('text/') ||
      contentType === 'application/javascript' ||
      contentType === 'application/json' ||
      contentType === 'application/xml' ||
      contentType === 'image/svg+xml'
    ) {
      contentType = `${contentType}; charset=utf-8`;
    }

    return res.status(200).type(contentType).send(bodyToSend);
  } catch (error) {
    console.error('Error serving hosted site asset:', error);
    return sendHostedNotFound(res, 'Unable to load the published snapshot.');
  }
}

app.get('/sites/:websiteId', (req, res) => {
  const websiteId = String(req.params.websiteId || '');
  if (!UUID_REGEX.test(websiteId)) {
    return sendHostedNotFound(res, 'This hosted website address is invalid.');
  }
  if (!req.path.endsWith('/')) {
    const queryIdx = req.originalUrl.indexOf('?');
    const suffix = queryIdx >= 0 ? req.originalUrl.slice(queryIdx) : '';
    return res.redirect(302, `/sites/${websiteId}/${suffix}`);
  }
  return handleServeHostedSite(res, websiteId, '', `/sites/${websiteId}`);
});

app.get('/sites/:websiteId/*', (req, res) => {
  const websiteId = String(req.params.websiteId || '');
  const rawWildcard = String((req.params as Record<string, string>)[0] || '');
  return handleServeHostedSite(res, websiteId, rawWildcard, `/sites/${websiteId}`);
});

app.get('/s/:siteKey', async (req, res) => {
  const resolved = await resolveWebsiteIdFromKey(String(req.params.siteKey || ''));
  if (!resolved) {
    return sendHostedNotFound(res, 'No hosted website matched this short link.');
  }
  if (!req.path.endsWith('/')) {
    const queryIdx = req.originalUrl.indexOf('?');
    const suffix = queryIdx >= 0 ? req.originalUrl.slice(queryIdx) : '';
    return res.redirect(302, `${resolved.mountPrefix}/${suffix}`);
  }
  return handleServeHostedSite(res, resolved.websiteId, '', resolved.mountPrefix);
});

app.get('/s/:siteKey/*', async (req, res) => {
  const resolved = await resolveWebsiteIdFromKey(String(req.params.siteKey || ''));
  if (!resolved) {
    return sendHostedNotFound(res, 'No hosted website matched this short link.');
  }
  const rawWildcard = String((req.params as Record<string, string>)[0] || '');
  return handleServeHostedSite(res, resolved.websiteId, rawWildcard, resolved.mountPrefix);
});

// Register Stage 1 Multi-Tenant SaaS, Payment & Platform Super Admin Routes
registerSaasRoutes(app);
// Register Stage 2-4 Operations, Hosting, Servers, Domains, Deployments, Backups, Tickets, Notifications & Reports Routes
registerOperationsRoutes(app);
// Register Website External Database Connection Routes (Supabase, Firebase, Postgres, MySQL, MongoDB, Turso, Redis)
registerDatabaseConnectionRoutes(app);

function isPlatformAppHost(hostname: string): boolean {
  if (!hostname) return true;
  if (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '0.0.0.0' ||
    hostname.endsWith('.run.app') ||
    hostname.endsWith('.web.app') ||
    hostname.endsWith('.firebaseapp.com') ||
    hostname.endsWith('.googleusercontent.com') ||
    hostname.endsWith('.aistudio.google.com')
  ) {
    return true;
  }
  const hostingRoot = getConfiguredHostingRootDomain();
  if (hostingRoot && hostname === hostingRoot) {
    return true;
  }
  const appUrlRaw = process.env.APP_URL?.trim();
  if (appUrlRaw) {
    try {
      const appHost = new URL(appUrlRaw).hostname.toLowerCase();
      if (appHost === hostname) return true;
    } catch {
      // ignore invalid APP_URL
    }
  }
  return false;
}

// Serve hosted website directly via wildcard subdomain (<slug>.HOSTING_ROOT_DOMAIN) or custom domain
app.use(async (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  if (req.path.startsWith('/api/') || req.path.startsWith('/sites/') || req.path.startsWith('/s/')) {
    return next();
  }
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .split(':')[0]
    .trim()
    .toLowerCase();
  if (!rawHost || isPlatformAppHost(rawHost)) {
    return next();
  }
  try {
    const rawWildcard = req.path === '/' ? '' : req.path.replace(/^\/+/, '');
    const hostingRoot = getConfiguredHostingRootDomain();
    if (hostingRoot && rawHost.endsWith(`.${hostingRoot}`)) {
      const subdomain = rawHost.slice(0, -(hostingRoot.length + 1));
      if (subdomain && !subdomain.includes('.') && subdomain !== 'www') {
        const resolved = await resolveWebsiteIdFromKey(subdomain);
        if (!resolved) {
          return sendHostedNotFound(res, 'No hosted website matched this subdomain.', true);
        }
        return await handleServeHostedSite(res, resolved.websiteId, rawWildcard, '', true);
      }
    }

    const candidateHosts = Array.from(
      new Set([rawHost, rawHost.startsWith('www.') ? rawHost.slice(4) : `www.${rawHost}`])
    );
    const matchedSites = await db
      .select({ id: websites.id })
      .from(websites)
      .where(inArray(sql`lower(${websites.domain})`, candidateHosts))
      .limit(1);
    let targetSiteId = matchedSites[0]?.id;
    if (!targetSiteId) {
      const matchedCfg = await db
        .select({ websiteId: deploymentConfigs.websiteId })
        .from(deploymentConfigs)
        .where(inArray(sql`lower(${deploymentConfigs.customDomain})`, candidateHosts))
        .limit(1);
      targetSiteId = matchedCfg[0]?.websiteId;
    }
    if (!targetSiteId) return next();
    return await handleServeHostedSite(res, targetSiteId, rawWildcard, '', true);
  } catch (err) {
    console.error('Custom domain / subdomain host lookup error:', err);
    return next();
  }
});

// ============================================================================
// VITE DEV MIDDLEWARE & PRODUCTION STATIC SERVING
// ============================================================================

async function startServer() {
  warnIfDefaultSecretsUsed();
  await runSaasBootstrap().catch((err) => {
    console.warn('Initial SaaS bootstrap warning:', err);
  });
  const isProd = process.env.NODE_ENV === 'production';
  const httpServer = http.createServer(app);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server: httpServer },
        hmr: false,
        watch: null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distDir, {
        setHeaders(res, filePath) {
          if (filePath.endsWith('index.html') || filePath.endsWith('sw.js') || filePath.endsWith('registerSW.js')) {
            res.setHeader('Cache-Control', 'no-cache, must-revalidate');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=86400');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`WebManager Pro server listening on http://0.0.0.0:${port}`);

    // Initial non-blocking billing automation check + diagnostics self-heal check
    setTimeout(() => {
      runBillingAutomationCycle().catch((err) => {
        console.warn('Initial billing automation tick failed:', err);
      });
    }, 10_000).unref();

    setTimeout(() => {
      runScheduledAutoDiagnostics().catch((err) => {
        console.warn('Initial auto-diagnostics tick failed:', err);
      });
      runScheduledBackupsCycle().catch((err) => {
        console.warn('Initial scheduled backups tick failed:', err);
      });
      runScheduledSiteGuardianCycle().catch((err) => {
        console.warn('Initial Site Guardian audit tick failed:', err);
      });
    }, 20_000).unref();

    // Background uptime & SSL monitor + billing automation + auto-diagnostics + scheduled backups + Site Guardian every 15 minutes
    const monitorTimer = setInterval(() => {
      runScheduledUptimeMonitor().catch((err) => {
        console.warn('Background uptime monitor tick failed:', err);
      });
      runBillingAutomationCycle().catch((err) => {
        console.warn('Background billing automation tick failed:', err);
      });
      runScheduledAutoDiagnostics().catch((err) => {
        console.warn('Background auto-diagnostics tick failed:', err);
      });
      runScheduledBackupsCycle().catch((err) => {
        console.warn('Background scheduled backups tick failed:', err);
      });
      runScheduledSiteGuardianCycle().catch((err) => {
        console.warn('Background Site Guardian audit tick failed:', err);
      });
    }, 15 * 60 * 1000);
    monitorTimer.unref();
  });
}

startServer().catch((err) => {
  console.error('Failed to start WebManager Pro server:', err);
  process.exit(1);
});
