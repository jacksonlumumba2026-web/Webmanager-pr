import type { NextFunction, Request, Response } from 'express';
import { and, count, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  clients,
  invitations,
  organizationMembers,
  organizations,
  profiles,
  subscriptionPlans,
  websiteMembers,
  websites,
  workspaceSubscriptions,
} from '../db/schema.ts';
import { verifySessionToken } from '../lib/crypto.ts';
import { adminAuth } from '../lib/firebase-admin.ts';
import { logActivity } from '../services/audit.ts';
import { PLATFORM_OWNER_EMAIL, runSaasBootstrap } from '../services/saasBootstrap.ts';
import {
  findActiveBlock,
  getClientIp,
  isValidUuid,
  recordSecurityEvent,
  recordUnauthorizedAccess,
} from '../services/security.ts';
import { isBillingSuspensionReason } from '../services/billingAutomation.ts';

export const SESSION_COOKIE_NAME = 'wmp_session';

export function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https') {
    return true;
  }
  return false;
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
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

export type UserRole =
  | 'owner'
  | 'super_admin'
  | 'agency_admin'
  | 'developer'
  | 'hosting_manager'
  | 'billing_manager'
  | 'support_staff'
  | 'staff'
  | 'client';

export const ADMIN_WORKSPACE_ROLES: UserRole[] = ['owner', 'super_admin', 'agency_admin'];
export const STAFF_EQUIVALENT_ROLES: UserRole[] = [
  'owner',
  'super_admin',
  'agency_admin',
  'developer',
  'hosting_manager',
  'billing_manager',
  'support_staff',
  'staff',
];

export function isAdminRole(role: string): boolean {
  return ADMIN_WORKSPACE_ROLES.includes(role as UserRole);
}

export function isWorkspaceMemberRole(role: string): boolean {
  return STAFF_EQUIVALENT_ROLES.includes(role as UserRole);
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  slug: string;
  role: UserRole;
  status: string;
  brandLogoUrl: string | null;
  accentColor: string;
  currency: string;
  country: string;
  planSlug: string;
  planName: string;
}

function parseCookieHeader(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) continue;
    const k = pair.slice(0, eqIdx).trim();
    if (k === name) {
      const rawVal = pair.slice(eqIdx + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return null;
}

function isCookieCsrfValid(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }
  if (req.headers['x-requested-with'] === 'XMLHttpRequest') {
    return true;
  }
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  const forwardedHost =
    typeof req.headers['x-forwarded-host'] === 'string' ? req.headers['x-forwarded-host'] : '';
  const host = forwardedHost || (typeof req.headers.host === 'string' ? req.headers.host : '');
  if (origin && host) {
    try {
      const parsed = new URL(origin);
      if (parsed.host.toLowerCase() === host.split(',')[0].trim().toLowerCase()) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

export interface AuthContext {
  profile: typeof profiles.$inferSelect;
  organization: typeof organizations.$inferSelect;
  membership: typeof organizationMembers.$inferSelect;
  clientRecord: typeof clients.$inferSelect | null;
  workspaces: WorkspaceSummary[];
}

export interface AuthRequest extends Request {
  auth?: AuthContext;
}

async function resolveDefaultOrInvitedMembership(
  profile: typeof profiles.$inferSelect
): Promise<{
  organization: typeof organizations.$inferSelect;
  membership: typeof organizationMembers.$inferSelect;
  updatedProfile: typeof profiles.$inferSelect;
}> {
  const existingMemberships = await db
    .select()
    .from(organizationMembers)
    .where(eq(organizationMembers.profileId, profile.id));

  if (existingMemberships.length > 0) {
    const preferred =
      (profile.activeOrganizationId &&
        existingMemberships.find((m) => m.organizationId === profile.activeOrganizationId)) ||
      existingMemberships[0];
    const [org] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, preferred.organizationId));
    if (org) {
      return { organization: org, membership: preferred, updatedProfile: profile };
    }
  }

  // Check for a pending invitation matching this email
  const pendingInvites = await db
    .select()
    .from(invitations)
    .where(and(eq(invitations.email, profile.email.toLowerCase()), eq(invitations.status, 'pending')));

  if (pendingInvites.length > 0) {
    const invite = pendingInvites[0];
    if (invite.expiresAt > new Date()) {
      const [org] = await db
        .select()
        .from(organizations)
        .where(eq(organizations.id, invite.organizationId));

      if (org) {
        const [updatedProfile] = await db
          .update(profiles)
          .set({
            role: invite.role,
            status: 'active',
            activeOrganizationId: org.id,
            updatedAt: new Date(),
          })
          .where(eq(profiles.id, profile.id))
          .returning();

        const [membership] = await db
          .insert(organizationMembers)
          .values({
            organizationId: org.id,
            profileId: profile.id,
            role: invite.role,
            permissionsJson:
              isAdminRole(invite.role)
                ? { manageClients: true, manageWebsites: true, manageStaff: true, publishWebsites: true }
                : isWorkspaceMemberRole(invite.role)
                ? { manageClients: true, manageWebsites: true, manageStaff: false, publishWebsites: true }
                : {},
            status: 'active',
          })
          .onConflictDoUpdate({
            target: [organizationMembers.organizationId, organizationMembers.profileId],
            set: { role: invite.role, status: 'active', updatedAt: new Date() },
          })
          .returning();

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

        await db
          .update(invitations)
          .set({ status: 'accepted' })
          .where(eq(invitations.id, invite.id));

        await logActivity({
          organizationId: org.id,
          actorProfileId: profile.id,
          clientId: invite.clientId,
          action: 'invitation.accepted',
          entityType: 'invitation',
          entityId: invite.id,
          details: { email: profile.email, role: invite.role },
        });

        return { organization: org, membership, updatedProfile };
      }
    }
  }

  // Check if any organizations exist; if none exist, bootstrap primary agency workspace
  const [{ value: orgCount }] = await db.select({ value: count() }).from(organizations);
  if (Number(orgCount) === 0) {
    const slug = `agency-${profile.id.slice(0, 8)}`;
    const [org] = await db
      .insert(organizations)
      .values({
        name: 'WebManager Pro Studio',
        slug,
        primaryColor: '#0F172A',
        accentColor: '#1D4ED8',
        supportEmail: profile.email,
        ownerProfileId: profile.id,
      })
      .returning();

    const isOwnerEmail =
      profile.email.toLowerCase() ===
      (process.env.PLATFORM_OWNER_EMAIL || PLATFORM_OWNER_EMAIL).toLowerCase();

    const [updatedProfile] = await db
      .update(profiles)
      .set({
        role: 'super_admin',
        isPlatformAdmin: isOwnerEmail || profile.isPlatformAdmin,
        activeOrganizationId: org.id,
        status: 'active',
        updatedAt: new Date(),
      })
      .where(eq(profiles.id, profile.id))
      .returning();

    const [membership] = await db
      .insert(organizationMembers)
      .values({
        organizationId: org.id,
        profileId: profile.id,
        role: 'super_admin',
        permissionsJson: {
          manageClients: true,
          manageWebsites: true,
          manageStaff: true,
          publishWebsites: true,
          manageBilling: true,
        },
        status: 'active',
      })
      .returning();

    return { organization: org, membership, updatedProfile };
  }

  // Otherwise create a dedicated workspace for new self-registered Google users
  const slug = `workspace-${profile.id.slice(0, 8)}`;
  const [org] = await db
    .insert(organizations)
    .values({
      name: `${profile.fullName}'s Workspace`,
      slug,
      primaryColor: '#0F172A',
      accentColor: '#1D4ED8',
      supportEmail: profile.email,
      ownerProfileId: profile.id,
    })
    .returning();

  const [updatedProfile] = await db
    .update(profiles)
    .set({
      role: 'agency_admin',
      activeOrganizationId: org.id,
      status: 'active',
      updatedAt: new Date(),
    })
    .where(eq(profiles.id, profile.id))
    .returning();

  const [membership] = await db
    .insert(organizationMembers)
    .values({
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
    })
    .returning();

  return { organization: org, membership, updatedProfile };
}

const LAST_LOGIN_THROTTLE_MS = 15 * 60 * 1000;

async function buildWorkspacesForProfile(profileId: string): Promise<
  Array<{
    summary: WorkspaceSummary;
    membership: typeof organizationMembers.$inferSelect;
    organization: typeof organizations.$inferSelect;
    clientRecord: typeof clients.$inferSelect | null;
  }>
> {
  const rows = await db
    .select({
      membership: organizationMembers,
      organization: organizations,
      clientRecord: clients,
      planSlug: subscriptionPlans.slug,
      planName: subscriptionPlans.name,
    })
    .from(organizationMembers)
    .innerJoin(organizations, eq(organizations.id, organizationMembers.organizationId))
    .leftJoin(
      clients,
      and(eq(clients.organizationId, organizations.id), eq(clients.profileId, profileId))
    )
    .leftJoin(
      workspaceSubscriptions,
      eq(workspaceSubscriptions.organizationId, organizations.id)
    )
    .leftJoin(subscriptionPlans, eq(subscriptionPlans.id, workspaceSubscriptions.planId))
    .where(eq(organizationMembers.profileId, profileId));

  return rows.map((r) => ({
    membership: r.membership,
    organization: r.organization,
    clientRecord: r.clientRecord ?? null,
    summary: {
      id: r.organization.id,
      name: r.organization.name,
      slug: r.organization.slug,
      role: r.membership.role as UserRole,
      status: r.organization.status,
      brandLogoUrl: r.organization.brandLogoUrl,
      accentColor: r.organization.accentColor,
      currency: r.organization.currency,
      country: r.organization.country,
      planSlug: r.planSlug || 'free',
      planName: r.planName || 'Free',
    },
  }));
}

async function loadFastAuthContext(
  whereClause: ReturnType<typeof eq>,
  requestedOrgId?: string | null
): Promise<AuthContext | null> {
  const [profile] = await db.select().from(profiles).where(whereClause).limit(1);
  if (!profile) return null;

  const memberships = await buildWorkspacesForProfile(profile.id);
  if (memberships.length === 0) return null;

  const targetOrgId =
    requestedOrgId && isValidUuid(requestedOrgId)
      ? requestedOrgId
      : profile.activeOrganizationId;

  const chosen =
    (targetOrgId && memberships.find((m) => m.organization.id === targetOrgId)) ||
    memberships[0];

  return {
    profile,
    organization: chosen.organization,
    membership: chosen.membership,
    clientRecord: chosen.clientRecord,
    workspaces: memberships.map((m) => m.summary),
  };
}

function touchLastLoginNonBlocking(
  profile: typeof profiles.$inferSelect,
  decodedPicture?: string
) {
  const now = Date.now();
  const lastMs = profile.lastLoginAt ? new Date(profile.lastLoginAt).getTime() : 0;
  const needsAvatar = Boolean(!profile.avatarUrl && decodedPicture);
  if (!needsAvatar && now - lastMs < LAST_LOGIN_THROTTLE_MS) {
    return;
  }
  db.update(profiles)
    .set({
      lastLoginAt: new Date(now),
      avatarUrl: profile.avatarUrl || decodedPicture || null,
      updatedAt: new Date(now),
    })
    .where(eq(profiles.id, profile.id))
    .catch(() => {
      // Non-critical login timestamp update
    });
}

function isWorkspaceBypassRoute(req: Request, suspensionReason?: string | null): boolean {
  const path = req.originalUrl || req.path || '';
  if (
    path.startsWith('/api/auth/me') ||
    path.startsWith('/api/auth/logout') ||
    path.startsWith('/api/workspaces') ||
    path.startsWith('/api/platform') ||
    path.startsWith('/api/announcements') ||
    path.startsWith('/api/notifications') ||
    path.startsWith('/api/plans')
  ) {
    return true;
  }

  if (isBillingSuspensionReason(suspensionReason)) {
    return (
      path.startsWith('/api/billing/subscription') ||
      path.startsWith('/api/billing/transactions') ||
      path.startsWith('/api/billing/gateways') ||
      path.startsWith('/api/invoices')
    );
  }

  return false;
}

async function enforceAccountSecurityChecks(
  req: Request,
  res: Response,
  authCtx: AuthContext,
  tokenIssuedAtSec?: number
): Promise<boolean> {
  const { profile, membership, organization } = authCtx;
  if (profile.status === 'suspended') {
    res.status(403).json({ error: 'Account access is suspended. Contact your administrator.' });
    return false;
  }
  if (membership.status === 'suspended') {
    res.status(403).json({ error: 'Workspace membership is suspended.' });
    return false;
  }
  if (organization.status === 'suspended' && !isWorkspaceBypassRoute(req, organization.suspensionReason)) {
    res.status(403).json({
      error: organization.suspensionReason
        ? `Workspace suspended: ${organization.suspensionReason}`
        : 'This workspace is currently suspended. Switch workspaces or contact platform support.',
      workspaceSuspended: true,
    });
    return false;
  }
  if (profile.lockedUntil && new Date(profile.lockedUntil).getTime() > Date.now()) {
    res.status(423).json({
      error: 'Account temporarily locked due to repeated failed attempts. Try again later or contact support.',
      securityBlocked: true,
    });
    return false;
  }
  if (
    typeof tokenIssuedAtSec === 'number' &&
    profile.tokenValidAfter &&
    tokenIssuedAtSec * 1000 < new Date(profile.tokenValidAfter).getTime()
  ) {
    res.status(401).json({ error: 'Session expired or revoked. Please sign in again.' });
    return false;
  }

  const profileBlock = await findActiveBlock('profile', profile.id);
  const emailBlock = profileBlock || (await findActiveBlock('email', profile.email));
  if (emailBlock) {
    res.status(403).json({
      error: `Account access blocked due to suspicious activity: ${emailBlock.reason}`,
      securityBlocked: true,
      blockedUntil: emailBlock.expiresAt ? emailBlock.expiresAt.toISOString() : null,
    });
    return false;
  }

  return true;
}

export const requireAuth = async (req: AuthRequest, res: Response, next: NextFunction) => {
  await runSaasBootstrap().catch(() => {});

  const authHeader = req.headers.authorization;
  const bearerToken =
    authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : '';
  const cookieToken = !bearerToken ? parseCookieHeader(req.headers.cookie, SESSION_COOKIE_NAME) : null;
  const token = bearerToken || cookieToken || '';

  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  if (!bearerToken && cookieToken && !isCookieCsrfValid(req)) {
    await recordSecurityEvent({
      ipAddress: getClientIp(req),
      userAgent: req.headers['user-agent'] || null,
      method: req.method,
      path: req.originalUrl || req.path,
      eventType: 'csrf.rejected',
      severity: 'high',
      actionTaken: 'blocked',
      reason: 'Blocked state-changing cookie request missing valid Origin or X-Requested-With header.',
    });
    return res.status(403).json({ error: 'Cross-site request verification failed.' });
  }

  const requestedWorkspaceId =
    typeof req.headers['x-workspace-id'] === 'string' && isValidUuid(req.headers['x-workspace-id'])
      ? req.headers['x-workspace-id'].trim()
      : null;

  try {
    const customPayload = verifySessionToken(token);
    if (customPayload) {
      const fastCtx = await loadFastAuthContext(
        eq(profiles.id, customPayload.profileId),
        requestedWorkspaceId
      );
      if (fastCtx) {
        const ok = await enforceAccountSecurityChecks(req, res, fastCtx, customPayload.iat);
        if (!ok) return;
        req.auth = fastCtx;
        return next();
      }

      const [found] = await db
        .select()
        .from(profiles)
        .where(eq(profiles.id, customPayload.profileId));
      if (!found) {
        return res.status(401).json({ error: 'Invalid or expired session' });
      }
      if (found.status === 'suspended') {
        return res.status(403).json({ error: 'Account access is suspended. Contact your administrator.' });
      }
      const { organization, membership, updatedProfile } = await resolveDefaultOrInvitedMembership(found);
      const workspaces = (await buildWorkspacesForProfile(updatedProfile.id)).map((w) => w.summary);
      const clientRows = await db
        .select()
        .from(clients)
        .where(and(eq(clients.organizationId, organization.id), eq(clients.profileId, updatedProfile.id)));
      const authCtx: AuthContext = {
        profile: updatedProfile,
        organization,
        membership,
        clientRecord: clientRows[0] ?? null,
        workspaces,
      };
      const ok = await enforceAccountSecurityChecks(req, res, authCtx, customPayload.iat);
      if (!ok) return;
      req.auth = authCtx;
      return next();
    }

    const decoded = await adminAuth.verifyIdToken(token);
    const email = (decoded.email || '').toLowerCase();
    if (!email) {
      return res.status(401).json({ error: 'Authenticated account must have an email address' });
    }

    const fastCtx = await loadFastAuthContext(
      eq(profiles.firebaseUid, decoded.uid),
      requestedWorkspaceId
    );
    if (fastCtx) {
      const ok = await enforceAccountSecurityChecks(req, res, fastCtx);
      if (!ok) return;
      touchLastLoginNonBlocking(fastCtx.profile, decoded.picture);
      req.auth = fastCtx;
      return next();
    }

    const preEmailBlock = await findActiveBlock('email', email);
    if (preEmailBlock) {
      return res.status(403).json({
        error: `Account access blocked due to suspicious activity: ${preEmailBlock.reason}`,
        securityBlocked: true,
      });
    }

    let profile: typeof profiles.$inferSelect | undefined;
    const existingByUid = await db
      .select()
      .from(profiles)
      .where(eq(profiles.firebaseUid, decoded.uid));

    if (existingByUid.length > 0) {
      profile = existingByUid[0];
      touchLastLoginNonBlocking(profile, decoded.picture);
    } else {
      const [{ value: totalProfiles }] = await db.select({ value: count() }).from(profiles);
      const isPlatformOwner =
        email === (process.env.PLATFORM_OWNER_EMAIL || PLATFORM_OWNER_EMAIL).toLowerCase();
      const defaultRole =
        Number(totalProfiles) === 0 || isPlatformOwner ? 'super_admin' : 'agency_admin';

      const [upserted] = await db
        .insert(profiles)
        .values({
          firebaseUid: decoded.uid,
          email,
          fullName: decoded.name || email.split('@')[0],
          avatarUrl: decoded.picture || null,
          role: defaultRole,
          isPlatformAdmin: isPlatformOwner,
          emailVerified: Boolean(decoded.email_verified ?? true),
          status: 'active',
          lastLoginAt: new Date(),
        })
        .onConflictDoUpdate({
          target: profiles.email,
          set: {
            firebaseUid: decoded.uid,
            emailVerified: true,
            lastLoginAt: new Date(),
            updatedAt: new Date(),
          },
        })
        .returning();
      profile = upserted;
    }

    if (!profile) {
      return res.status(401).json({ error: 'Invalid or expired session' });
    }

    const { organization, membership, updatedProfile } = await resolveDefaultOrInvitedMembership(profile);
    const workspaces = (await buildWorkspacesForProfile(updatedProfile.id)).map((w) => w.summary);

    const clientRows = await db
      .select()
      .from(clients)
      .where(
        and(
          eq(clients.organizationId, organization.id),
          eq(clients.profileId, updatedProfile.id)
        )
      );

    const authCtx: AuthContext = {
      profile: updatedProfile,
      organization,
      membership,
      clientRecord: clientRows[0] ?? null,
      workspaces,
    };
    const ok = await enforceAccountSecurityChecks(req, res, authCtx);
    if (!ok) return;
    req.auth = authCtx;

    return next();
  } catch (error) {
    console.error('Authentication verification failed:', error);
    return res.status(401).json({ error: 'Invalid or expired authentication token' });
  }
};

export function requirePlatformAdmin(req: AuthRequest, res: Response, next: NextFunction) {
  if (!req.auth) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  if (!req.auth.profile.isPlatformAdmin) {
    recordUnauthorizedAccess({
      req,
      organizationId: req.auth.organization.id,
      actorProfileId: req.auth.profile.id,
      reason: 'Non-platform-admin attempted access to Platform Super Admin route.',
    }).catch(() => {});
    return res.status(403).json({ error: 'Platform Super Admin access required.' });
  }
  return next();
}

export function requireOrgRole(allowedRoles: UserRole[]) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.auth) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const role = req.auth.membership.role as UserRole;
    const normalizedAllowed = new Set<string>(allowedRoles);
    if (normalizedAllowed.has('super_admin') || normalizedAllowed.has('agency_admin')) {
      normalizedAllowed.add('owner');
    }
    if (normalizedAllowed.has('staff')) {
      normalizedAllowed.add('developer');
      normalizedAllowed.add('hosting_manager');
      normalizedAllowed.add('billing_manager');
      normalizedAllowed.add('support_staff');
    }

    if (!normalizedAllowed.has(role)) {
      recordUnauthorizedAccess({
        req,
        organizationId: req.auth.organization.id,
        actorProfileId: req.auth.profile.id,
        reason: `Role "${role}" attempted protected route requiring [${allowedRoles.join(', ')}]`,
      }).catch(() => {});
      return res.status(403).json({ error: 'Insufficient permissions for this operation' });
    }
    return next();
  };
}

export function hasStaffPermission(auth: AuthContext, permissionKey: string): boolean {
  if (isAdminRole(auth.membership.role)) {
    return true;
  }
  if (!isWorkspaceMemberRole(auth.membership.role)) {
    return false;
  }
  const perms = auth.membership.permissionsJson || {};
  return perms[permissionKey] !== false;
}

export async function verifyWebsiteAccess(
  auth: AuthContext,
  websiteId: string
): Promise<{
  website: typeof websites.$inferSelect;
  canEditFiles: boolean;
  canInviteCollaborators: boolean;
  accessLevel: 'agency' | 'owner' | 'editor' | 'viewer';
} | null> {
  if (!isValidUuid(websiteId)) return null;
  const [website] = await db
    .select()
    .from(websites)
    .where(and(eq(websites.id, websiteId.trim()), eq(websites.organizationId, auth.organization.id)));

  if (!website) return null;

  const role = auth.membership.role as UserRole;
  if (isAdminRole(role)) {
    return { website, canEditFiles: true, canInviteCollaborators: true, accessLevel: 'agency' };
  }
  if (isWorkspaceMemberRole(role)) {
    const canManage = hasStaffPermission(auth, 'manageWebsites');
    return { website, canEditFiles: canManage, canInviteCollaborators: canManage, accessLevel: 'agency' };
  }

  const memberRows = await db
    .select()
    .from(websiteMembers)
    .where(and(eq(websiteMembers.websiteId, websiteId), eq(websiteMembers.profileId, auth.profile.id)));

  const explicitLevel = memberRows[0]?.accessLevel as 'owner' | 'editor' | 'viewer' | undefined;

  if (auth.clientRecord && website.clientId === auth.clientRecord.id) {
    if (auth.clientRecord.status === 'suspended') return null;
    const canEdit = Boolean(website.clientCanEdit) || explicitLevel === 'editor' || explicitLevel === 'owner';
    return {
      website,
      canEditFiles: canEdit,
      canInviteCollaborators: Boolean(website.clientCanInviteCollaborators),
      accessLevel: explicitLevel || (canEdit ? 'editor' : 'viewer'),
    };
  }

  if (memberRows.length > 0) {
    const level = explicitLevel || 'viewer';
    return {
      website,
      canEditFiles: level !== 'viewer',
      canInviteCollaborators: level === 'owner' && Boolean(website.clientCanInviteCollaborators),
      accessLevel: level,
    };
  }

  return null;
}
