import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { and, count, desc, eq, gte, inArray, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  activityLogs,
  clients,
  globalAnnouncements,
  invoices,
  organizationMembers,
  organizations,
  paymentRefunds,
  paymentTransactions,
  profiles,
  securityBlocks,
  securityEvents,
  subscriptionPlans,
  supportTickets,
  websites,
  workspaceSubscriptions,
} from '../db/schema.ts';
import QRCode from 'qrcode';
import {
  decryptSecret,
  encryptSecret,
  hashLookupToken,
  hashPassword,
  signSessionToken,
  verifyPassword,
} from '../lib/crypto.ts';
import {
  buildOtpAuthUri,
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  verifyMfaChallengeToken,
  verifyTotpCode,
} from '../lib/totp.ts';
import {
  isAdminRole,
  requireAuth,
  requireOrgRole,
  requirePlatformAdmin,
  setSessionCookie,
  type AuthRequest,
} from '../middleware/auth.ts';
import { logActivity } from '../services/audit.ts';
import { escapeHtml, sendTransactionalEmail } from '../services/email.ts';
import {
  handlePaystackWebhookEvent,
  initiatePaymentCheckout,
  issueTransactionRefund,
  listGatewaySummaries,
  saveGatewayConfig,
  verifyPaymentTransaction,
  type PaymentMode,
  type PaymentProviderId,
} from '../services/payments.ts';
import {
  getPlanStorageLimitMb,
  getWorkspaceSubscriptionSummary,
  runSaasBootstrap,
} from '../services/saasBootstrap.ts';
import {
  authRateLimitMiddleware,
  clearFailedAuthAttempts,
  getClientIp,
  isValidUuid,
  publicRateLimitMiddleware,
  recordFailedAuthAttempt,
  sensitiveActionRateLimitMiddleware,
} from '../services/security.ts';
import { uptimeChecks } from '../db/schema.ts';

function getAppBaseUrl(req: Request): string {
  const rawBase = process.env.APP_URL?.trim() || `${req.protocol}://${req.get('host')}`;
  return rawBase.replace(/\/+$/, '');
}

const VALID_PROVIDERS: PaymentProviderId[] = ['paystack'];

export function registerSaasRoutes(app: Express) {
  // ============================================================================
  // PUBLIC PLANS & PAYMENT WEBHOOKS
  // ============================================================================

  app.get('/api/plans', async (_req, res) => {
    try {
      await runSaasBootstrap();
      const [plans, platformGateways] = await Promise.all([
        db
          .select()
          .from(subscriptionPlans)
          .where(and(eq(subscriptionPlans.isActive, true), eq(subscriptionPlans.isPublic, true)))
          .orderBy(subscriptionPlans.sortOrder),
        listGatewaySummaries(null),
      ]);

      return res.json({
        plans: plans.map((p) => ({
          ...p,
          maxStorageMb: getPlanStorageLimitMb(p.slug),
        })),
        gateways: platformGateways.filter((g) => g.configured && g.isEnabled),
      });
    } catch (error) {
      console.error('Failed to load subscription plans:', error);
      return res.status(500).json({ error: 'Failed to load subscription plans.' });
    }
  });

  app.post('/api/webhooks/paystack', async (req: Request, res: Response) => {
    try {
      const signature = String(req.headers['x-paystack-signature'] || '');
      const rawBody = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}));
      if (!signature) {
        return res.status(400).json({ error: 'Missing x-paystack-signature header.' });
      }
      const result = await handlePaystackWebhookEvent(rawBody, signature);
      return res.json(result);
    } catch (error) {
      console.error('Paystack webhook verification failed:', error);
      return res.status(400).json({
        error: error instanceof Error ? error.message : 'Paystack webhook verification failed.',
      });
    }
  });

  // ============================================================================
  // PASSWORD RECOVERY & EMAIL VERIFICATION
  // ============================================================================

  app.post('/api/auth/request-reset', authRateLimitMiddleware, async (req, res) => {
    try {
      const { email } = req.body ?? {};
      if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
      }
      const normalized = email.trim().toLowerCase();
      const [user] = await db
        .select()
        .from(profiles)
        .where(eq(profiles.email, normalized))
        .limit(1);

      if (user) {
        const token = crypto.randomBytes(24).toString('hex');
        const tokenHash = hashLookupToken(token);
        const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
        await db
          .update(profiles)
          .set({
            passwordResetToken: tokenHash,
            passwordResetExpiresAt: expiresAt,
            updatedAt: new Date(),
          })
          .where(eq(profiles.id, user.id));

        const resetUrl = `${getAppBaseUrl(req)}/login?reset_token=${encodeURIComponent(token)}`;
        await sendTransactionalEmail({
          to: user.email,
          subject: 'WebManager Pro — Password Reset Instructions',
          text: `Hello ${user.fullName},\n\nUse this link within 60 minutes to reset your password:\n${resetUrl}\n\nIf you did not request this reset, you can safely ignore this message.`,
          html: `<div style="font-family:system-ui,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#0f172a"><h2>Reset Your Password</h2><p>Hello ${escapeHtml(user.fullName)},</p><p>Click the button below within 60 minutes to set a new WebManager Pro password:</p><p style="margin:20px 0"><a href="${escapeHtml(resetUrl)}" style="background:#0f172a;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">Reset Password</a></p><p style="font-size:12px;color:#64748b">If you did not request a password reset, no action is needed.</p></div>`,
        }).catch(() => {});
      }

      return res.json({
        message:
          'If an account exists for that email, password reset instructions have been sent.',
      });
    } catch (error) {
      console.error('Password reset request error:', error);
      return res.status(500).json({ error: 'Unable to process password reset request.' });
    }
  });

  app.post('/api/auth/reset-password', authRateLimitMiddleware, async (req, res) => {
    try {
      const { token, newPassword } = req.body ?? {};
      if (
        typeof token !== 'string' ||
        !token.trim() ||
        typeof newPassword !== 'string' ||
        newPassword.length < 8 ||
        newPassword.length > 128
      ) {
        return res.status(400).json({
          error: 'Valid reset token and a new password (8–128 characters) are required.',
        });
      }

      const trimmedToken = token.trim();
      const tokenHash = hashLookupToken(trimmedToken);
      const [user] = await db
        .select()
        .from(profiles)
        .where(
          or(
            eq(profiles.passwordResetToken, tokenHash),
            eq(profiles.passwordResetToken, trimmedToken)
          )
        )
        .limit(1);

      if (
        !user ||
        !user.passwordResetExpiresAt ||
        new Date(user.passwordResetExpiresAt).getTime() < Date.now()
      ) {
        return res.status(400).json({ error: 'Reset token is invalid or has expired.' });
      }

      const passwordHash = hashPassword(newPassword);
      const now = new Date();
      await db
        .update(profiles)
        .set({
          passwordHash,
          passwordResetToken: null,
          passwordResetExpiresAt: null,
          tokenValidAfter: now,
          failedLoginAttempts: 0,
          lockedUntil: null,
          updatedAt: now,
        })
        .where(eq(profiles.id, user.id));

      const memberships = await db
        .select()
        .from(organizationMembers)
        .where(eq(organizationMembers.profileId, user.id))
        .limit(1);
      if (memberships.length > 0) {
        await logActivity({
          organizationId: memberships[0].organizationId,
          actorProfileId: user.id,
          action: 'auth.password_reset',
          entityType: 'profile',
          entityId: user.id,
          details: { method: 'email_token' },
          ipAddress: getClientIp(req),
        }).catch(() => {});
      }

      return res.json({ ok: true, message: 'Password updated. You may now sign in.' });
    } catch (error) {
      console.error('Reset password error:', error);
      return res.status(500).json({ error: 'Failed to reset password.' });
    }
  });

  app.post('/api/auth/verify-email', authRateLimitMiddleware, async (req, res) => {
    try {
      const { token } = req.body ?? {};
      if (typeof token !== 'string' || !token.trim()) {
        return res.status(400).json({ error: 'Verification token is required.' });
      }
      const trimmedToken = token.trim();
      const tokenHash = hashLookupToken(trimmedToken);
      const [user] = await db
        .select()
        .from(profiles)
        .where(
          or(
            eq(profiles.emailVerificationToken, tokenHash),
            eq(profiles.emailVerificationToken, trimmedToken)
          )
        )
        .limit(1);
      if (
        !user ||
        !user.emailVerificationExpiresAt ||
        new Date(user.emailVerificationExpiresAt).getTime() < Date.now()
      ) {
        return res.status(400).json({ error: 'Verification link is invalid or expired.' });
      }

      await db
        .update(profiles)
        .set({
          emailVerified: true,
          emailVerificationToken: null,
          emailVerificationExpiresAt: null,
          updatedAt: new Date(),
        })
        .where(eq(profiles.id, user.id));

      return res.json({ verified: true, message: 'Email verified successfully.' });
    } catch (error) {
      console.error('Email verification error:', error);
      return res.status(500).json({ error: 'Unable to verify email.' });
    }
  });

  app.post(
    '/api/auth/resend-verification',
    requireAuth,
    sensitiveActionRateLimitMiddleware,
    async (req: AuthRequest, res) => {
      try {
        const { profile } = req.auth!;
        if (profile.emailVerified) {
          return res.json({ alreadyVerified: true, message: 'Email is already verified.' });
        }
        const token = crypto.randomBytes(24).toString('hex');
        const tokenHash = hashLookupToken(token);
        await db
          .update(profiles)
          .set({
            emailVerificationToken: tokenHash,
            emailVerificationExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
            updatedAt: new Date(),
          })
          .where(eq(profiles.id, profile.id));

        const verifyUrl = `${getAppBaseUrl(req)}/login?verify_token=${encodeURIComponent(token)}`;
        const emailRes = await sendTransactionalEmail({
          to: profile.email,
          subject: 'Verify your WebManager Pro email address',
          text: `Hello ${profile.fullName},\n\nConfirm your email address using the link below (expires in 24 hours):\n${verifyUrl}`,
          html: `<div style="font-family:system-ui,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#0f172a"><h2>Verify Your Email</h2><p>Hello ${escapeHtml(profile.fullName)},</p><p>Click below within 24 hours to verify your email address for WebManager Pro:</p><p style="margin:20px 0"><a href="${escapeHtml(verifyUrl)}" style="background:#1d4ed8;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">Verify Email Address</a></p></div>`,
        });
        return res.json({
          sent: emailRes.sent,
          message: emailRes.sent
            ? `Verification link sent to ${profile.email}.`
            : emailRes.reason || 'Email delivery is not configured yet.',
        });
      } catch (error) {
        console.error('Resend verification error:', error);
        return res.status(500).json({ error: 'Failed to resend verification email.' });
      }
    }
  );

  // ============================================================================
  // TWO-FACTOR AUTHENTICATION (TOTP + BACKUP RECOVERY CODES)
  // ============================================================================

  app.post('/api/auth/2fa/verify-login', authRateLimitMiddleware, async (req, res) => {
    try {
      const { challengeToken, code } = req.body ?? {};
      if (typeof challengeToken !== 'string' || typeof code !== 'string' || !code.trim()) {
        return res.status(400).json({ error: 'Verification challenge token and code are required.' });
      }

      const challenge = verifyMfaChallengeToken(challengeToken.trim());
      if (!challenge) {
        return res.status(401).json({ error: 'Verification session expired. Please sign in again.' });
      }

      const [user] = await db
        .select()
        .from(profiles)
        .where(eq(profiles.id, challenge.profileId))
        .limit(1);
      if (!user || user.status === 'suspended' || !user.totpEnabled || !user.totpSecretEncrypted) {
        return res.status(401).json({ error: 'Two-factor verification unavailable for this account.' });
      }
      if (user.lockedUntil && new Date(user.lockedUntil).getTime() > Date.now()) {
        return res.status(423).json({
          error: 'Account temporarily locked after repeated failed attempts.',
          securityBlocked: true,
        });
      }

      const secret = decryptSecret(user.totpSecretEncrypted);
      const rawCode = code.trim();
      let verified = verifyTotpCode(secret, rawCode, 1);
      let usedRecoveryCode = false;

      if (!verified) {
        const normalizedRecovery = normalizeRecoveryCode(rawCode);
        if (normalizedRecovery.length >= 6) {
          const candidateHash = hashLookupToken(normalizedRecovery);
          const storedHashes = Array.isArray(user.totpBackupCodesJson) ? user.totpBackupCodesJson : [];
          const matchIndex = storedHashes.findIndex((h) => h === candidateHash);
          if (matchIndex !== -1) {
            verified = true;
            usedRecoveryCode = true;
            const remaining = storedHashes.filter((_, idx) => idx !== matchIndex);
            await db
              .update(profiles)
              .set({ totpBackupCodesJson: remaining, updatedAt: new Date() })
              .where(eq(profiles.id, user.id));
          }
        }
      }

      if (!verified) {
        await recordFailedAuthAttempt({
          req,
          email: user.email,
          profile: user,
          reason: 'Invalid 2FA verification code submitted.',
        });
        return res.status(401).json({ error: 'Invalid authenticator or recovery code.' });
      }

      await clearFailedAuthAttempts(user.id);

      const memberships = await db
        .select()
        .from(organizationMembers)
        .where(eq(organizationMembers.profileId, user.id))
        .limit(1);
      if (memberships.length > 0) {
        await logActivity({
          organizationId: memberships[0].organizationId,
          actorProfileId: user.id,
          action: usedRecoveryCode ? 'auth.login_2fa_recovery' : 'auth.login_2fa',
          entityType: 'profile',
          entityId: user.id,
          details: { usedRecoveryCode },
          ipAddress: getClientIp(req),
        }).catch(() => {});
      }

      const sessionToken = signSessionToken(user.id, user.email);
      setSessionCookie(req, res, sessionToken);
      return res.json({ token: sessionToken, usedRecoveryCode });
    } catch (error) {
      console.error('2FA login verification error:', error);
      return res.status(500).json({ error: 'Unable to verify two-factor code.' });
    }
  });

  app.post(
    '/api/auth/2fa/setup',
    requireAuth,
    sensitiveActionRateLimitMiddleware,
    async (req: AuthRequest, res) => {
      try {
        const { profile } = req.auth!;
        const secret = generateTotpSecret(20);
        const otpauthUrl = buildOtpAuthUri({ email: profile.email, secret, issuer: 'WebManager Pro' });
        const qrDataUrl = await QRCode.toDataURL(otpauthUrl, {
          width: 220,
          margin: 1,
          color: { dark: '#0f172a', light: '#ffffff' },
        });

        await db
          .update(profiles)
          .set({
            totpPendingSecretEncrypted: encryptSecret(secret),
            updatedAt: new Date(),
          })
          .where(eq(profiles.id, profile.id));

        return res.json({
          qrDataUrl,
          manualSecret: secret,
          otpauthUrl,
        });
      } catch (error) {
        console.error('2FA setup error:', error);
        return res.status(500).json({ error: 'Failed to generate authenticator setup.' });
      }
    }
  );

  app.post(
    '/api/auth/2fa/confirm',
    requireAuth,
    sensitiveActionRateLimitMiddleware,
    async (req: AuthRequest, res) => {
      try {
        const { code } = req.body ?? {};
        if (typeof code !== 'string' || !code.trim()) {
          return res.status(400).json({ error: 'Enter the 6-digit code from your authenticator app.' });
        }

        const { profile, organization } = req.auth!;
        if (!profile.totpPendingSecretEncrypted) {
          return res.status(400).json({ error: 'Start 2FA setup first before confirming.' });
        }

        const secret = decryptSecret(profile.totpPendingSecretEncrypted);
        if (!verifyTotpCode(secret, code.trim(), 1)) {
          return res.status(400).json({ error: 'Invalid 6-digit verification code. Check device time and retry.' });
        }

        const { plaintextCodes, hashedCodes } = generateRecoveryCodes(8);
        const now = new Date();
        await db
          .update(profiles)
          .set({
            totpEnabled: true,
            totpSecretEncrypted: encryptSecret(secret),
            totpPendingSecretEncrypted: null,
            totpBackupCodesJson: hashedCodes,
            totpVerifiedAt: now,
            updatedAt: now,
          })
          .where(eq(profiles.id, profile.id));

        await logActivity({
          organizationId: organization.id,
          actorProfileId: profile.id,
          action: 'auth.2fa_enabled',
          entityType: 'profile',
          entityId: profile.id,
          details: { backupCodesCount: plaintextCodes.length },
          ipAddress: getClientIp(req),
        }).catch(() => {});

        return res.json({
          enabled: true,
          backupCodes: plaintextCodes,
        });
      } catch (error) {
        console.error('2FA confirm error:', error);
        return res.status(500).json({ error: 'Failed to enable two-factor authentication.' });
      }
    }
  );

  app.post(
    '/api/auth/2fa/regenerate-backup-codes',
    requireAuth,
    sensitiveActionRateLimitMiddleware,
    async (req: AuthRequest, res) => {
      try {
        const { code } = req.body ?? {};
        const { profile, organization } = req.auth!;
        if (!profile.totpEnabled || !profile.totpSecretEncrypted) {
          return res.status(400).json({ error: 'Two-factor authentication is not enabled.' });
        }
        if (typeof code !== 'string' || !verifyTotpCode(decryptSecret(profile.totpSecretEncrypted), code, 1)) {
          return res.status(400).json({ error: 'Enter a valid 6-digit authenticator code to regenerate recovery codes.' });
        }

        const { plaintextCodes, hashedCodes } = generateRecoveryCodes(8);
        await db
          .update(profiles)
          .set({ totpBackupCodesJson: hashedCodes, updatedAt: new Date() })
          .where(eq(profiles.id, profile.id));

        await logActivity({
          organizationId: organization.id,
          actorProfileId: profile.id,
          action: 'auth.2fa_backup_codes_regenerated',
          entityType: 'profile',
          entityId: profile.id,
          details: { backupCodesCount: plaintextCodes.length },
          ipAddress: getClientIp(req),
        }).catch(() => {});

        return res.json({ backupCodes: plaintextCodes });
      } catch (error) {
        console.error('Regenerate 2FA backup codes error:', error);
        return res.status(500).json({ error: 'Failed to regenerate recovery codes.' });
      }
    }
  );

  app.post(
    '/api/auth/2fa/disable',
    requireAuth,
    sensitiveActionRateLimitMiddleware,
    async (req: AuthRequest, res) => {
      try {
        const { code, currentPassword } = req.body ?? {};
        const { profile, organization } = req.auth!;
        if (!profile.totpEnabled || !profile.totpSecretEncrypted) {
          return res.status(400).json({ error: 'Two-factor authentication is already disabled.' });
        }
        if (profile.passwordHash) {
          if (typeof currentPassword !== 'string' || !verifyPassword(currentPassword, profile.passwordHash)) {
            return res.status(401).json({ error: 'Current password is incorrect.' });
          }
        }

        const rawCode = typeof code === 'string' ? code.trim() : '';
        const secret = decryptSecret(profile.totpSecretEncrypted);
        let valid = verifyTotpCode(secret, rawCode, 1);
        if (!valid) {
          const normalized = normalizeRecoveryCode(rawCode);
          const candidateHash = hashLookupToken(normalized);
          const stored = Array.isArray(profile.totpBackupCodesJson) ? profile.totpBackupCodesJson : [];
          valid = normalized.length >= 6 && stored.includes(candidateHash);
        }
        if (!valid) {
          return res.status(400).json({ error: 'Valid 6-digit authenticator code or recovery code is required.' });
        }

        const now = new Date();
        await db
          .update(profiles)
          .set({
            totpEnabled: false,
            totpSecretEncrypted: null,
            totpPendingSecretEncrypted: null,
            totpBackupCodesJson: [],
            totpVerifiedAt: null,
            tokenValidAfter: new Date(now.getTime() - 1000),
            updatedAt: now,
          })
          .where(eq(profiles.id, profile.id));

        const freshToken = signSessionToken(profile.id, profile.email);
        setSessionCookie(req, res, freshToken);

        await logActivity({
          organizationId: organization.id,
          actorProfileId: profile.id,
          action: 'auth.2fa_disabled',
          entityType: 'profile',
          entityId: profile.id,
          details: {},
          ipAddress: getClientIp(req),
        }).catch(() => {});

        return res.json({
          enabled: false,
          token: freshToken,
          message: 'Two-factor authentication has been disabled.',
        });
      } catch (error) {
        console.error('2FA disable error:', error);
        return res.status(500).json({ error: 'Failed to disable two-factor authentication.' });
      }
    }
  );

  // ============================================================================
  // PUBLIC WHITE-LABEL STATUS PAGE API
  // ============================================================================

  app.get('/api/public/status/:slug', publicRateLimitMiddleware, async (req, res) => {
    try {
      const slug = String(req.params.slug || '').trim().toLowerCase();
      if (!slug || !/^[a-z0-9-]+$/.test(slug)) {
        return res.status(404).json({ error: 'Status page not found.' });
      }

      const [org] = await db
        .select({
          id: organizations.id,
          name: organizations.name,
          slug: organizations.slug,
          brandLogoUrl: organizations.brandLogoUrl,
          primaryColor: organizations.primaryColor,
          accentColor: organizations.accentColor,
          supportEmail: organizations.supportEmail,
          status: organizations.status,
        })
        .from(organizations)
        .where(eq(organizations.slug, slug))
        .limit(1);

      if (!org) {
        return res.status(404).json({ error: 'Status page not found.' });
      }

      const orgSites = await db
        .select({
          id: websites.id,
          name: websites.name,
          domain: websites.domain,
          liveUrl: websites.liveUrl,
          category: websites.category,
          status: websites.status,
          lastUptimeStatus: websites.lastUptimeStatus,
          lastResponseTimeMs: websites.lastResponseTimeMs,
          sslExpiresAt: websites.sslExpiresAt,
          lastCheckedAt: websites.lastCheckedAt,
        })
        .from(websites)
        .where(eq(websites.organizationId, org.id))
        .orderBy(websites.name);

      const activeSites = orgSites.filter((s) => s.status !== 'archived');
      const siteIds = activeSites.map((s) => s.id);
      const recentChecks =
        siteIds.length > 0
          ? await db
              .select({
                websiteId: uptimeChecks.websiteId,
                isUp: uptimeChecks.isUp,
                responseTimeMs: uptimeChecks.responseTimeMs,
                sslValid: uptimeChecks.sslValid,
                checkedAt: uptimeChecks.checkedAt,
              })
              .from(uptimeChecks)
              .where(inArray(uptimeChecks.websiteId, siteIds))
              .orderBy(desc(uptimeChecks.checkedAt))
              .limit(600)
          : [];

      const checksBySite = new Map<string, typeof recentChecks>();
      for (const chk of recentChecks) {
        const list = checksBySite.get(chk.websiteId) || [];
        if (list.length < 30) {
          list.push(chk);
          checksBySite.set(chk.websiteId, list);
        }
      }

      const services = activeSites.map((site) => {
        const siteChecks = checksBySite.get(site.id) || [];
        const upChecks = siteChecks.filter((c) => c.isUp).length;
        const uptimePercent =
          siteChecks.length > 0 ? Math.round((upChecks / siteChecks.length) * 1000) / 10 : 100;
        return {
          id: site.id,
          name: site.name,
          hostname:
            site.domain ||
            (() => {
              if (!site.liveUrl) return null;
              try {
                return new URL(site.liveUrl).hostname;
              } catch {
                return null;
              }
            })(),
          category: site.category,
          status: site.lastUptimeStatus === 'down' ? 'down' : site.lastUptimeStatus === 'up' ? 'up' : 'unknown',
          responseTimeMs: site.lastResponseTimeMs,
          sslExpiresAt: site.sslExpiresAt,
          lastCheckedAt: site.lastCheckedAt,
          uptimePercent,
          history: [...siteChecks].reverse().map((c) => ({
            isUp: c.isUp,
            responseTimeMs: c.responseTimeMs,
            checkedAt: c.checkedAt,
          })),
        };
      });

      const monitoredCount = services.filter((s) => s.status !== 'unknown').length;
      const downCount = services.filter((s) => s.status === 'down').length;
      const overallStatus =
        downCount > 0 ? (downCount === monitoredCount && monitoredCount > 0 ? 'major_outage' : 'partial_outage') : 'operational';

      return res.json({
        organization: {
          name: org.name,
          slug: org.slug,
          brandLogoUrl: org.brandLogoUrl,
          primaryColor: org.primaryColor,
          accentColor: org.accentColor,
          supportEmail: org.supportEmail,
        },
        overallStatus,
        summary: {
          totalServices: services.length,
          operationalCount: services.length - downCount,
          downCount,
        },
        services,
        generatedAt: new Date().toISOString(),
      });
    } catch (error) {
      console.error('Public status page error:', error);
      return res.status(500).json({ error: 'Unable to load public status page.' });
    }
  });

  // ============================================================================
  // MULTI-TENANT WORKSPACES & GLOBAL ANNOUNCEMENTS
  // ============================================================================

  app.get('/api/workspaces', requireAuth, async (req: AuthRequest, res) => {
    return res.json({
      activeOrganizationId: req.auth!.organization.id,
      workspaces: req.auth!.workspaces,
    });
  });

  app.post('/api/workspaces', requireAuth, async (req: AuthRequest, res) => {
    try {
      const { profile } = req.auth!;
      const { name, country, currency, timezone, supportEmail } = req.body ?? {};
      if (typeof name !== 'string' || !name.trim()) {
        return res.status(400).json({ error: 'Workspace name is required.' });
      }

      const safeName = name.trim().slice(0, 120);
      const slugBase =
        safeName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 32) || 'workspace';
      const slug = `${slugBase}-${crypto.randomBytes(3).toString('hex')}`;

      const safeCountry =
        typeof country === 'string' && country.trim() ? country.trim().toUpperCase().slice(0, 4) : 'KE';
      const safeCurrency =
        typeof currency === 'string' && /^[A-Z]{3}$/i.test(currency.trim())
          ? currency.trim().toUpperCase()
          : 'KES';
      const safeTimezone =
        typeof timezone === 'string' && timezone.trim() ? timezone.trim().slice(0, 64) : 'Africa/Nairobi';
      const safeSupportEmail =
        typeof supportEmail === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supportEmail.trim())
          ? supportEmail.trim().toLowerCase()
          : profile.email;

      const [org] = await db
        .insert(organizations)
        .values({
          name: safeName,
          slug,
          country: safeCountry,
          currency: safeCurrency,
          timezone: safeTimezone,
          supportEmail: safeSupportEmail,
          ownerProfileId: profile.id,
          status: 'active',
        })
        .returning();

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

      await db
        .update(profiles)
        .set({ activeOrganizationId: org.id, updatedAt: new Date() })
        .where(eq(profiles.id, profile.id));

      await getWorkspaceSubscriptionSummary(org.id);

      await logActivity({
        organizationId: org.id,
        actorProfileId: profile.id,
        action: 'workspace.created',
        entityType: 'organization',
        entityId: org.id,
        details: { name: org.name, currency: org.currency },
        ipAddress: getClientIp(req),
      });

      return res.status(201).json({ organization: org });
    } catch (error) {
      console.error('Create workspace failed:', error);
      return res.status(500).json({ error: 'Failed to create workspace.' });
    }
  });

  app.post('/api/workspaces/switch', requireAuth, async (req: AuthRequest, res) => {
    try {
      const { organizationId } = req.body ?? {};
      if (typeof organizationId !== 'string' || !isValidUuid(organizationId)) {
        return res.status(400).json({ error: 'Valid workspace ID is required.' });
      }
      const allowed = req.auth!.workspaces.find((w) => w.id === organizationId);
      if (!allowed) {
        return res.status(403).json({ error: 'You do not belong to the requested workspace.' });
      }

      await db
        .update(profiles)
        .set({ activeOrganizationId: organizationId, updatedAt: new Date() })
        .where(eq(profiles.id, req.auth!.profile.id));

      return res.json({ activeOrganizationId: organizationId, workspace: allowed });
    } catch (error) {
      console.error('Switch workspace failed:', error);
      return res.status(500).json({ error: 'Failed to switch workspace.' });
    }
  });

  app.get('/api/announcements/active', requireAuth, async (req: AuthRequest, res) => {
    try {
      const role = req.auth!.membership.role;
      const audienceFilter =
        role === 'client' ? ['all', 'clients'] : ['all', 'admins'];
      const now = new Date();
      const rows = await db
        .select()
        .from(globalAnnouncements)
        .where(
          and(
            eq(globalAnnouncements.isActive, true),
            inArray(globalAnnouncements.targetAudience, audienceFilter),
            or(sql`${globalAnnouncements.endsAt} IS NULL`, gte(globalAnnouncements.endsAt, now))
          )
        )
        .orderBy(desc(globalAnnouncements.createdAt));

      return res.json(rows);
    } catch (error) {
      console.error('Failed to load announcements:', error);
      return res.status(500).json({ error: 'Failed to load announcements.' });
    }
  });

  // ============================================================================
  // WORKSPACE SAAS SUBSCRIPTION & LIVE PAYMENT CHECKOUT
  // ============================================================================

  app.get('/api/billing/subscription', requireAuth, async (req: AuthRequest, res) => {
    try {
      const orgId = req.auth!.organization.id;
      const [summary, platformGateways, recentTransactions] = await Promise.all([
        getWorkspaceSubscriptionSummary(orgId),
        listGatewaySummaries(null),
        db
          .select()
          .from(paymentTransactions)
          .where(
            and(
              eq(paymentTransactions.organizationId, orgId),
              eq(paymentTransactions.purpose, 'saas_subscription')
            )
          )
          .orderBy(desc(paymentTransactions.createdAt))
          .limit(25),
      ]);

      return res.json({
        ...summary,
        availableGateways: platformGateways.filter((g) => g.configured && g.isEnabled),
        transactions: recentTransactions,
      });
    } catch (error) {
      console.error('Failed to fetch workspace subscription:', error);
      return res.status(500).json({ error: 'Failed to load workspace subscription.' });
    }
  });

  app.post(
    '/api/billing/subscription/checkout',
    sensitiveActionRateLimitMiddleware,
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'billing_manager']),
    async (req: AuthRequest, res) => {
      try {
        const { planSlug, billingCycle, provider } = req.body ?? {};
        const safeCycle = billingCycle === 'annual' ? 'annual' : 'monthly';
        const orgId = req.auth!.organization.id;

        if (typeof planSlug !== 'string' || !planSlug.trim()) {
          return res.status(400).json({ error: 'Plan selection is required.' });
        }

        const [plan] = await db
          .select()
          .from(subscriptionPlans)
          .where(and(eq(subscriptionPlans.slug, planSlug.trim()), eq(subscriptionPlans.isActive, true)))
          .limit(1);

        if (!plan) {
          return res.status(404).json({ error: 'Subscription plan not found.' });
        }

        const priceCents =
          safeCycle === 'annual' ? plan.annualPriceCents : plan.monthlyPriceCents;

        if (priceCents <= 0 || plan.slug === 'free') {
          const now = new Date();
          await db
            .insert(workspaceSubscriptions)
            .values({
              organizationId: orgId,
              planId: plan.id,
              status: 'active',
              billingCycle: safeCycle,
              provider: 'free',
              currentPeriodStart: now,
              currentPeriodEnd: null,
              cancelAtPeriodEnd: false,
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: workspaceSubscriptions.organizationId,
              set: {
                planId: plan.id,
                status: 'active',
                billingCycle: safeCycle,
                provider: 'free',
                currentPeriodStart: now,
                currentPeriodEnd: null,
                cancelAtPeriodEnd: false,
                updatedAt: now,
              },
            });

          return res.json({ activatedImmediately: true, plan });
        }

        const chosenProvider = (provider || 'paystack') as PaymentProviderId;
        if (!VALID_PROVIDERS.includes(chosenProvider)) {
          return res.status(400).json({ error: 'Paystack is the only enabled payment gateway.' });
        }

        const baseUrl = getAppBaseUrl(req);
        const currentSub = await getWorkspaceSubscriptionSummary(orgId);
        const result = await initiatePaymentCheckout({
          scopeOrganizationId: null, // Paid to WebManager Pro Platform
          organizationId: orgId,
          purpose: 'saas_subscription',
          provider: chosenProvider,
          amountCents: priceCents,
          currency: plan.currency || 'KES',
          description: `WebManager Pro ${plan.name} (${safeCycle})`,
          payerEmail: req.auth!.profile.email,
          successUrl: `${baseUrl}/dashboard/billing?tab=plan`,
          cancelUrl: `${baseUrl}/dashboard/billing?tab=plan&cancelled=1`,
          callbackBaseUrl: baseUrl,
          subscriptionId: currentSub.subscription.id,
          metadata: {
            planId: plan.id,
            planSlug: plan.slug,
            billingCycle: safeCycle,
            accountReference: `WMP-${plan.slug.toUpperCase()}`,
          },
        });

        return res.status(201).json(result);
      } catch (error) {
        console.error('Subscription checkout failed:', error);
        return res.status(400).json({
          error: error instanceof Error ? error.message : 'Unable to start subscription checkout.',
        });
      }
    }
  );

  app.post(
    '/api/billing/subscription/verify',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'billing_manager']),
    async (req: AuthRequest, res) => {
      try {
        const { provider, reference } = req.body ?? {};
        if (!VALID_PROVIDERS.includes(provider) || typeof reference !== 'string' || !reference.trim()) {
          return res.status(400).json({ error: 'Payment provider and reference are required.' });
        }
        const [tx] = await db
          .select()
          .from(paymentTransactions)
          .where(
            and(
              eq(paymentTransactions.organizationId, req.auth!.organization.id),
              eq(paymentTransactions.provider, provider),
              eq(paymentTransactions.providerReference, reference.trim())
            )
          )
          .limit(1);
        if (!tx) {
          return res.status(404).json({ error: 'Payment session not found for this workspace.' });
        }

        const result = await verifyPaymentTransaction({ provider, reference: reference.trim() });
        return res.json(result);
      } catch (error) {
        console.error('Subscription verification failed:', error);
        return res.status(400).json({
          error: error instanceof Error ? error.message : 'Payment verification failed.',
        });
      }
    }
  );

  app.post(
    '/api/billing/subscription/cancel',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'billing_manager']),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const [updated] = await db
          .update(workspaceSubscriptions)
          .set({ cancelAtPeriodEnd: true, updatedAt: new Date() })
          .where(eq(workspaceSubscriptions.organizationId, orgId))
          .returning();

        await logActivity({
          organizationId: orgId,
          actorProfileId: req.auth!.profile.id,
          action: 'subscription.cancel_scheduled',
          entityType: 'subscription',
          entityId: updated?.id || null,
        });

        return res.json({ subscription: updated });
      } catch (error) {
        console.error('Cancel subscription failed:', error);
        return res.status(500).json({ error: 'Failed to cancel subscription renewal.' });
      }
    }
  );

  // ============================================================================
  // WORKSPACE CLIENT PAYMENT GATEWAYS, INVOICE ONLINE CHECKOUT & REFUNDS
  // ============================================================================

  app.get('/api/billing/gateways', requireAuth, async (req: AuthRequest, res) => {
    try {
      const summaries = await listGatewaySummaries(req.auth!.organization.id);
      if (!isAdminRole(req.auth!.membership.role) && req.auth!.membership.role !== 'billing_manager') {
        // Clients & non-billing staff see public enabled status without hints
        return res.json(
          summaries.map((g) => ({
            provider: g.provider,
            configured: g.configured,
            isEnabled: g.isEnabled,
            mode: g.mode,
            publicKey: g.publicKey,
          }))
        );
      }
      return res.json(summaries);
    } catch (error) {
      console.error('Failed to list workspace payment gateways:', error);
      return res.status(500).json({ error: 'Failed to load payment gateways.' });
    }
  });

  app.put(
    '/api/billing/gateways/:provider',
    sensitiveActionRateLimitMiddleware,
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'billing_manager']),
    async (req: AuthRequest, res) => {
      try {
        const provider = String(req.params.provider) as PaymentProviderId;
        if (!VALID_PROVIDERS.includes(provider)) {
          return res.status(400).json({ error: 'Unsupported payment gateway provider.' });
        }
        const { isEnabled, mode, publicKey, credentials } = req.body ?? {};
        const safeMode: PaymentMode = mode === 'live' ? 'live' : 'sandbox';
        const saved = await saveGatewayConfig({
          scopeOrganizationId: req.auth!.organization.id,
          provider,
          isEnabled: Boolean(isEnabled),
          mode: safeMode,
          publicKey: typeof publicKey === 'string' ? publicKey : null,
          credentials: typeof credentials === 'object' && credentials ? credentials : {},
          updatedByProfileId: req.auth!.profile.id,
        });

        await logActivity({
          organizationId: req.auth!.organization.id,
          actorProfileId: req.auth!.profile.id,
          action: 'payment_gateway.updated',
          entityType: 'payment_gateway',
          details: { provider, isEnabled: saved.isEnabled, mode: saved.mode },
          ipAddress: getClientIp(req),
        });

        return res.json(saved);
      } catch (error) {
        console.error('Failed to save workspace gateway:', error);
        return res.status(400).json({
          error: error instanceof Error ? error.message : 'Failed to save payment gateway settings.',
        });
      }
    }
  );

  app.post(
    '/api/invoices/:invoiceId/checkout',
    sensitiveActionRateLimitMiddleware,
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        const invoiceId = String(req.params.invoiceId);
        if (!isValidUuid(invoiceId)) return res.status(400).json({ error: 'Invalid invoice ID.' });

        const { organization, membership, clientRecord, profile } = req.auth!;
        const rows = await db
          .select({ invoice: invoices, client: clients })
          .from(invoices)
          .innerJoin(clients, eq(invoices.clientId, clients.id))
          .where(and(eq(invoices.id, invoiceId), eq(invoices.organizationId, organization.id)))
          .limit(1);

        if (rows.length === 0) {
          return res.status(404).json({ error: 'Invoice not found.' });
        }

        const { invoice: inv, client } = rows[0];
        const isStaffAdmin = [
          'owner',
          'super_admin',
          'agency_admin',
          'billing_manager',
          'staff',
        ].includes(membership.role);

        if (!isStaffAdmin && (!clientRecord || clientRecord.id !== inv.clientId)) {
          return res.status(403).json({ error: 'You are not authorized to pay this invoice.' });
        }

        if (inv.status === 'paid' || inv.status === 'void' || inv.status === 'refunded') {
          return res.status(400).json({ error: `Invoice is already ${inv.status}.` });
        }

        const remainingCents = Math.max(0, inv.amountCents - (inv.amountPaidCents || 0));
        if (remainingCents <= 0) {
          return res.status(400).json({ error: 'Invoice balance is already zero.' });
        }

        const { provider, amountCents: requestedAmount } = req.body ?? {};
        const chosenProvider = (provider || 'paystack') as PaymentProviderId;
        if (!VALID_PROVIDERS.includes(chosenProvider)) {
          return res.status(400).json({ error: 'Paystack is the only enabled payment gateway.' });
        }

        const chargeCents =
          typeof requestedAmount === 'number' && Number.isFinite(requestedAmount) && requestedAmount > 0
            ? Math.min(remainingCents, Math.round(requestedAmount))
            : remainingCents;

        const baseUrl = getAppBaseUrl(req);
        const returnRoute = isStaffAdmin ? '/dashboard/billing' : '/portal/billing';

        const checkout = await initiatePaymentCheckout({
          scopeOrganizationId: organization.id,
          organizationId: organization.id,
          purpose: 'client_invoice',
          provider: chosenProvider,
          amountCents: chargeCents,
          currency: inv.currency || organization.currency || 'KES',
          description: `${inv.invoiceNumber}: ${inv.description}`,
          payerEmail: client.email || profile.email,
          successUrl: `${baseUrl}${returnRoute}?invoice_id=${inv.id}`,
          cancelUrl: `${baseUrl}${returnRoute}?cancelled=1`,
          callbackBaseUrl: baseUrl,
          clientId: client.id,
          invoiceId: inv.id,
          metadata: {
            invoiceNumber: inv.invoiceNumber,
            accountReference: inv.invoiceNumber,
          },
        });

        return res.status(201).json(checkout);
      } catch (error) {
        console.error('Invoice checkout failed:', error);
        return res.status(400).json({
          error: error instanceof Error ? error.message : 'Could not initiate online payment.',
        });
      }
    }
  );

  app.post('/api/invoices/:invoiceId/verify-payment', requireAuth, async (req: AuthRequest, res) => {
    try {
      const invoiceId = String(req.params.invoiceId);
      if (!isValidUuid(invoiceId)) return res.status(400).json({ error: 'Invalid invoice ID.' });
      const { provider, reference } = req.body ?? {};
      if (!VALID_PROVIDERS.includes(provider) || typeof reference !== 'string' || !reference.trim()) {
        return res.status(400).json({ error: 'Payment provider and reference are required.' });
      }

      const [tx] = await db
        .select()
        .from(paymentTransactions)
        .where(
          and(
            eq(paymentTransactions.organizationId, req.auth!.organization.id),
            eq(paymentTransactions.invoiceId, invoiceId),
            eq(paymentTransactions.provider, provider),
            eq(paymentTransactions.providerReference, reference.trim())
          )
        )
        .limit(1);

      if (!tx) {
        return res.status(404).json({ error: 'Payment transaction not found for this invoice.' });
      }

      const result = await verifyPaymentTransaction({ provider, reference: reference.trim() });
      return res.json(result);
    } catch (error) {
      console.error('Invoice payment verification failed:', error);
      return res.status(400).json({
        error: error instanceof Error ? error.message : 'Unable to verify invoice payment.',
      });
    }
  });

  app.get('/api/billing/transactions', requireAuth, async (req: AuthRequest, res) => {
    try {
      const { organization, membership, clientRecord } = req.auth!;
      const isStaffAdmin = [
        'owner',
        'super_admin',
        'agency_admin',
        'billing_manager',
        'staff',
      ].includes(membership.role);

      if (isStaffAdmin) {
        const [transactions, refunds] = await Promise.all([
          db
            .select()
            .from(paymentTransactions)
            .where(eq(paymentTransactions.organizationId, organization.id))
            .orderBy(desc(paymentTransactions.createdAt))
            .limit(100),
          db
            .select()
            .from(paymentRefunds)
            .where(eq(paymentRefunds.organizationId, organization.id))
            .orderBy(desc(paymentRefunds.createdAt))
            .limit(100),
        ]);
        return res.json({ transactions, refunds });
      }

      if (!clientRecord) {
        return res.json({ transactions: [], refunds: [] });
      }

      const [transactions, refunds] = await Promise.all([
        db
          .select()
          .from(paymentTransactions)
          .where(
            and(
              eq(paymentTransactions.organizationId, organization.id),
              eq(paymentTransactions.clientId, clientRecord.id)
            )
          )
          .orderBy(desc(paymentTransactions.createdAt))
          .limit(100),
        db
          .select()
          .from(paymentRefunds)
          .where(eq(paymentRefunds.organizationId, organization.id))
          .orderBy(desc(paymentRefunds.createdAt))
          .limit(100),
      ]);

      return res.json({
        transactions,
        refunds: refunds.filter((r) => transactions.some((t) => t.id === r.transactionId)),
      });
    } catch (error) {
      console.error('Failed to load workspace transactions:', error);
      return res.status(500).json({ error: 'Failed to load transactions.' });
    }
  });

  app.post(
    '/api/billing/transactions/:txId/refund',
    sensitiveActionRateLimitMiddleware,
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'billing_manager']),
    async (req: AuthRequest, res) => {
      try {
        const txId = String(req.params.txId);
        if (!isValidUuid(txId)) return res.status(400).json({ error: 'Invalid transaction ID.' });
        const { amountCents, reason } = req.body ?? {};
        const refund = await issueTransactionRefund({
          transactionId: txId,
          organizationId: req.auth!.organization.id,
          amountCents:
            typeof amountCents === 'number' && Number.isFinite(amountCents)
              ? Math.round(amountCents)
              : undefined,
          reason:
            typeof reason === 'string' && reason.trim()
              ? reason.trim()
              : 'Workspace administrator refund',
          actorProfileId: req.auth!.profile.id,
        });
        return res.status(201).json(refund);
      } catch (error) {
        console.error('Transaction refund failed:', error);
        return res.status(400).json({
          error: error instanceof Error ? error.message : 'Unable to process refund.',
        });
      }
    }
  );

  // ============================================================================
  // PLATFORM SUPER ADMIN DASHBOARD & GOVERNANCE ROUTES
  // ============================================================================

  app.get('/api/platform/overview', requireAuth, requirePlatformAdmin, async (_req, res) => {
    try {
      await runSaasBootstrap();
      const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

      const [
        allProfilesCount,
        allOrgs,
        allSubs,
        allPlans,
        websitesCountRes,
        clientsCountRes,
        allTransactions,
        openTicketsRes,
        highAlertsRes,
        recentActivity,
      ] = await Promise.all([
        db.select({ value: count() }).from(profiles),
        db.select().from(organizations),
        db.select().from(workspaceSubscriptions),
        db.select().from(subscriptionPlans),
        db.select({ value: count() }).from(websites),
        db.select({ value: count() }).from(clients),
        db.select().from(paymentTransactions).orderBy(desc(paymentTransactions.createdAt)).limit(200),
        db
          .select({ value: count() })
          .from(supportTickets)
          .where(inArray(supportTickets.status, ['open', 'in_progress'])),
        db
          .select({ value: count() })
          .from(securityEvents)
          .where(
            and(
              gte(securityEvents.createdAt, since24h),
              inArray(securityEvents.severity, ['high', 'critical'])
            )
          ),
        db.select().from(activityLogs).orderBy(desc(activityLogs.createdAt)).limit(20),
      ]);

      const planById = new Map(allPlans.map((p) => [p.id, p]));
      const orgNameById = new Map(allOrgs.map((o) => [o.id, o.name]));

      let activeSubscribers = 0;
      let freeSubscribers = 0;
      let paidSubscribers = 0;
      let cancelledSubscribers = 0;
      let mrrCents = 0;

      for (const sub of allSubs) {
        const plan = planById.get(sub.planId);
        if (sub.status === 'cancelled' || sub.cancelAtPeriodEnd) {
          cancelledSubscribers += 1;
        }
        if (sub.status === 'active' || sub.status === 'trialing') {
          activeSubscribers += 1;
          const monthlyValue =
            sub.billingCycle === 'annual'
              ? Math.round((plan?.annualPriceCents || 0) / 12)
              : plan?.monthlyPriceCents || 0;
          if (monthlyValue > 0) {
            paidSubscribers += 1;
            mrrCents += monthlyValue;
          } else {
            freeSubscribers += 1;
          }
        }
      }

      const succeededTxs = allTransactions.filter((t) => t.status === 'succeeded');
      const failedTxs = allTransactions.filter((t) => t.status === 'failed');

      return res.json({
        metrics: {
          totalUsers: Number(allProfilesCount[0]?.value || 0),
          totalWorkspaces: allOrgs.length,
          activeWorkspaces: allOrgs.filter((o) => o.status === 'active').length,
          suspendedWorkspaces: allOrgs.filter((o) => o.status === 'suspended').length,
          activeSubscribers,
          freeSubscribers,
          paidSubscribers,
          cancelledSubscribers,
          mrrCents,
          arrCents: mrrCents * 12,
          totalManagedWebsites: Number(websitesCountRes[0]?.value || 0),
          totalManagedClients: Number(clientsCountRes[0]?.value || 0),
          succeededTransactionsCount: succeededTxs.length,
          failedPaymentsCount: failedTxs.length,
          totalTransactionVolumeCents: succeededTxs.reduce((acc, t) => acc + t.amountCents, 0),
          openSupportTicketsCount: Number(openTicketsRes[0]?.value || 0),
          highSecurityAlerts24h: Number(highAlertsRes[0]?.value || 0),
        },
        recentTransactions: allTransactions.slice(0, 15).map((t) => ({
          ...t,
          organizationName: orgNameById.get(t.organizationId) || 'Workspace',
        })),
        recentActivity,
      });
    } catch (error) {
      console.error('Platform overview error:', error);
      return res.status(500).json({ error: 'Failed to load platform overview.' });
    }
  });

  app.get('/api/platform/tenants', requireAuth, requirePlatformAdmin, async (_req, res) => {
    try {
      const [allOrgs, allProfiles, allSubs, allPlans, websiteCounts, clientCounts, memberCounts] =
        await Promise.all([
          db.select().from(organizations).orderBy(desc(organizations.createdAt)),
          db.select({ id: profiles.id, email: profiles.email, fullName: profiles.fullName }).from(profiles),
          db.select().from(workspaceSubscriptions),
          db.select().from(subscriptionPlans),
          db
            .select({ organizationId: websites.organizationId, count: count() })
            .from(websites)
            .groupBy(websites.organizationId),
          db
            .select({ organizationId: clients.organizationId, count: count() })
            .from(clients)
            .groupBy(clients.organizationId),
          db
            .select({ organizationId: organizationMembers.organizationId, count: count() })
            .from(organizationMembers)
            .groupBy(organizationMembers.organizationId),
        ]);

      const profileMap = new Map(allProfiles.map((p) => [p.id, p]));
      const subMap = new Map(allSubs.map((s) => [s.organizationId, s]));
      const planMap = new Map(allPlans.map((p) => [p.id, p]));
      const siteCountMap = new Map(websiteCounts.map((r) => [r.organizationId, Number(r.count)]));
      const clientCountMap = new Map(clientCounts.map((r) => [r.organizationId, Number(r.count)]));
      const memberCountMap = new Map(memberCounts.map((r) => [r.organizationId, Number(r.count)]));

      return res.json(
        allOrgs.map((org) => {
          const owner = org.ownerProfileId ? profileMap.get(org.ownerProfileId) : undefined;
          const sub = subMap.get(org.id);
          const plan = sub ? planMap.get(sub.planId) : undefined;
          return {
            id: org.id,
            name: org.name,
            slug: org.slug,
            status: org.status,
            suspensionReason: org.suspensionReason,
            country: org.country,
            currency: org.currency,
            ownerEmail: owner?.email || org.supportEmail || null,
            ownerName: owner?.fullName || null,
            planSlug: plan?.slug || 'free',
            planName: plan?.name || 'Free',
            subscriptionStatus: sub?.status || 'active',
            billingCycle: sub?.billingCycle || 'monthly',
            monthlyPriceCents: plan?.monthlyPriceCents || 0,
            websitesCount: siteCountMap.get(org.id) || 0,
            clientsCount: clientCountMap.get(org.id) || 0,
            membersCount: memberCountMap.get(org.id) || 0,
            createdAt: org.createdAt,
          };
        })
      );
    } catch (error) {
      console.error('Platform tenants error:', error);
      return res.status(500).json({ error: 'Failed to load platform tenants.' });
    }
  });

  app.patch(
    '/api/platform/tenants/:orgId',
    requireAuth,
    requirePlatformAdmin,
    async (req: AuthRequest, res) => {
      try {
        const orgId = String(req.params.orgId);
        if (!isValidUuid(orgId)) return res.status(400).json({ error: 'Invalid workspace ID.' });
        const [org] = await db.select().from(organizations).where(eq(organizations.id, orgId)).limit(1);
        if (!org) return res.status(404).json({ error: 'Workspace not found.' });

        const { status, suspensionReason, planSlug } = req.body ?? {};
        if (status === 'suspended' || status === 'active') {
          await db
            .update(organizations)
            .set({
              status,
              suspensionReason:
                status === 'suspended'
                  ? (typeof suspensionReason === 'string' && suspensionReason.trim()
                      ? suspensionReason.trim().slice(0, 300)
                      : 'Suspended by platform administration')
                  : null,
              updatedAt: new Date(),
            })
            .where(eq(organizations.id, orgId));
        }

        if (typeof planSlug === 'string' && planSlug.trim()) {
          const [plan] = await db
            .select()
            .from(subscriptionPlans)
            .where(eq(subscriptionPlans.slug, planSlug.trim()))
            .limit(1);
          if (plan) {
            await db
              .insert(workspaceSubscriptions)
              .values({
                organizationId: orgId,
                planId: plan.id,
                status: 'active',
                billingCycle: 'monthly',
                provider: 'manual',
                currentPeriodStart: new Date(),
                updatedAt: new Date(),
              })
              .onConflictDoUpdate({
                target: workspaceSubscriptions.organizationId,
                set: {
                  planId: plan.id,
                  status: 'active',
                  provider: 'manual',
                  updatedAt: new Date(),
                },
              });
          }
        }

        await logActivity({
          organizationId: orgId,
          actorProfileId: req.auth!.profile.id,
          action: 'platform.tenant_updated',
          entityType: 'organization',
          entityId: orgId,
          details: { status, planSlug },
        });

        return res.json({ ok: true });
      } catch (error) {
        console.error('Platform tenant update failed:', error);
        return res.status(500).json({ error: 'Failed to update workspace.' });
      }
    }
  );

  app.get('/api/platform/transactions', requireAuth, requirePlatformAdmin, async (_req, res) => {
    try {
      const [txs, orgs] = await Promise.all([
        db.select().from(paymentTransactions).orderBy(desc(paymentTransactions.createdAt)).limit(250),
        db.select({ id: organizations.id, name: organizations.name }).from(organizations),
      ]);
      const orgMap = new Map(orgs.map((o) => [o.id, o.name]));
      return res.json(
        txs.map((t) => ({
          ...t,
          organizationName: orgMap.get(t.organizationId) || 'Workspace',
        }))
      );
    } catch (error) {
      console.error('Platform transactions failed:', error);
      return res.status(500).json({ error: 'Failed to load platform transactions.' });
    }
  });

  app.get('/api/platform/plans', requireAuth, requirePlatformAdmin, async (_req, res) => {
    try {
      const plans = await db
        .select()
        .from(subscriptionPlans)
        .orderBy(subscriptionPlans.sortOrder);
      return res.json(plans);
    } catch (error) {
      console.error('Platform plans fetch failed:', error);
      return res.status(500).json({ error: 'Failed to fetch plans.' });
    }
  });

  app.patch('/api/platform/plans/:planId', requireAuth, requirePlatformAdmin, async (req, res) => {
    try {
      const planId = String(req.params.planId);
      if (!isValidUuid(planId)) return res.status(400).json({ error: 'Invalid plan ID.' });
      const [existing] = await db
        .select()
        .from(subscriptionPlans)
        .where(eq(subscriptionPlans.id, planId))
        .limit(1);
      if (!existing) return res.status(404).json({ error: 'Plan not found.' });

      const {
        name,
        tagline,
        monthlyPriceCents,
        annualPriceCents,
        maxWebsites,
        maxClients,
        maxStaffSeats,
        customPortalDomainAllowed,
        managedHostingIncluded,
        isActive,
        isPublic,
      } = req.body ?? {};

      const [updated] = await db
        .update(subscriptionPlans)
        .set({
          name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 60) : existing.name,
          tagline: typeof tagline === 'string' ? tagline.trim().slice(0, 140) : existing.tagline,
          monthlyPriceCents:
            typeof monthlyPriceCents === 'number' && Number.isFinite(monthlyPriceCents)
              ? Math.max(0, Math.round(monthlyPriceCents))
              : existing.monthlyPriceCents,
          annualPriceCents:
            typeof annualPriceCents === 'number' && Number.isFinite(annualPriceCents)
              ? Math.max(0, Math.round(annualPriceCents))
              : existing.annualPriceCents,
          maxWebsites:
            typeof maxWebsites === 'number' && Number.isFinite(maxWebsites)
              ? Math.round(maxWebsites)
              : existing.maxWebsites,
          maxClients:
            typeof maxClients === 'number' && Number.isFinite(maxClients)
              ? Math.round(maxClients)
              : existing.maxClients,
          maxStaffSeats:
            typeof maxStaffSeats === 'number' && Number.isFinite(maxStaffSeats)
              ? Math.round(maxStaffSeats)
              : existing.maxStaffSeats,
          customPortalDomainAllowed:
            typeof customPortalDomainAllowed === 'boolean'
              ? customPortalDomainAllowed
              : existing.customPortalDomainAllowed,
          managedHostingIncluded:
            typeof managedHostingIncluded === 'boolean'
              ? managedHostingIncluded
              : existing.managedHostingIncluded,
          isActive: typeof isActive === 'boolean' ? isActive : existing.isActive,
          isPublic: typeof isPublic === 'boolean' ? isPublic : existing.isPublic,
          updatedAt: new Date(),
        })
        .where(eq(subscriptionPlans.id, planId))
        .returning();

      return res.json(updated);
    } catch (error) {
      console.error('Platform plan update failed:', error);
      return res.status(500).json({ error: 'Failed to update subscription plan.' });
    }
  });

  app.get('/api/platform/gateways', requireAuth, requirePlatformAdmin, async (_req, res) => {
    try {
      return res.json(await listGatewaySummaries(null));
    } catch (error) {
      console.error('Platform gateways fetch failed:', error);
      return res.status(500).json({ error: 'Failed to load platform gateways.' });
    }
  });

  app.put(
    '/api/platform/gateways/:provider',
    requireAuth,
    requirePlatformAdmin,
    async (req: AuthRequest, res) => {
      try {
        const provider = String(req.params.provider) as PaymentProviderId;
        if (!VALID_PROVIDERS.includes(provider)) {
          return res.status(400).json({ error: 'Unsupported gateway provider.' });
        }
        const { isEnabled, mode, publicKey, credentials } = req.body ?? {};
        const saved = await saveGatewayConfig({
          scopeOrganizationId: null,
          provider,
          isEnabled: Boolean(isEnabled),
          mode: mode === 'live' ? 'live' : 'sandbox',
          publicKey: typeof publicKey === 'string' ? publicKey : null,
          credentials: typeof credentials === 'object' && credentials ? credentials : {},
          updatedByProfileId: req.auth!.profile.id,
        });
        return res.json(saved);
      } catch (error) {
        console.error('Platform gateway save failed:', error);
        return res.status(400).json({
          error: error instanceof Error ? error.message : 'Failed to save platform gateway.',
        });
      }
    }
  );

  app.get('/api/platform/announcements', requireAuth, requirePlatformAdmin, async (_req, res) => {
    try {
      const rows = await db
        .select()
        .from(globalAnnouncements)
        .orderBy(desc(globalAnnouncements.createdAt));
      return res.json(rows);
    } catch (error) {
      console.error('Platform announcements fetch failed:', error);
      return res.status(500).json({ error: 'Failed to load announcements.' });
    }
  });

  app.post(
    '/api/platform/announcements',
    requireAuth,
    requirePlatformAdmin,
    async (req: AuthRequest, res) => {
      try {
        const { title, message, severity, targetAudience, isActive } = req.body ?? {};
        if (
          typeof title !== 'string' ||
          !title.trim() ||
          typeof message !== 'string' ||
          !message.trim()
        ) {
          return res.status(400).json({ error: 'Announcement title and message are required.' });
        }

        const [created] = await db
          .insert(globalAnnouncements)
          .values({
            title: title.trim().slice(0, 120),
            message: message.trim().slice(0, 600),
            severity: ['info', 'warning', 'critical', 'success'].includes(severity)
              ? severity
              : 'info',
            targetAudience: ['all', 'admins', 'clients'].includes(targetAudience)
              ? targetAudience
              : 'all',
            isActive: typeof isActive === 'boolean' ? isActive : true,
            createdByProfileId: req.auth!.profile.id,
          })
          .returning();

        return res.status(201).json(created);
      } catch (error) {
        console.error('Create announcement failed:', error);
        return res.status(500).json({ error: 'Failed to publish global announcement.' });
      }
    }
  );

  app.patch('/api/platform/announcements/:id', requireAuth, requirePlatformAdmin, async (req, res) => {
    try {
      const id = String(req.params.id);
      if (!isValidUuid(id)) return res.status(400).json({ error: 'Invalid announcement ID.' });
      const { isActive } = req.body ?? {};
      const [updated] = await db
        .update(globalAnnouncements)
        .set({ isActive: Boolean(isActive), updatedAt: new Date() })
        .where(eq(globalAnnouncements.id, id))
        .returning();
      return res.json(updated);
    } catch (error) {
      console.error('Toggle announcement failed:', error);
      return res.status(500).json({ error: 'Failed to update announcement.' });
    }
  });

  app.delete('/api/platform/announcements/:id', requireAuth, requirePlatformAdmin, async (req, res) => {
    try {
      const id = String(req.params.id);
      if (!isValidUuid(id)) return res.status(400).json({ error: 'Invalid announcement ID.' });
      await db.delete(globalAnnouncements).where(eq(globalAnnouncements.id, id));
      return res.json({ deleted: true });
    } catch (error) {
      console.error('Delete announcement failed:', error);
      return res.status(500).json({ error: 'Failed to delete announcement.' });
    }
  });

  app.get('/api/platform/security', requireAuth, requirePlatformAdmin, async (_req, res) => {
    try {
      const [events, blocks] = await Promise.all([
        db.select().from(securityEvents).orderBy(desc(securityEvents.createdAt)).limit(60),
        db
          .select()
          .from(securityBlocks)
          .where(eq(securityBlocks.isActive, true))
          .orderBy(desc(securityBlocks.createdAt))
          .limit(60),
      ]);
      return res.json({ events, blocks });
    } catch (error) {
      console.error('Platform security fetch failed:', error);
      return res.status(500).json({ error: 'Failed to load platform security telemetry.' });
    }
  });
}
