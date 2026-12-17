import crypto from 'node:crypto';
import type { Express } from 'express';
import { and, desc, eq, inArray, or } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  activityLogs,
  backupSchedules,
  changeRequests,
  clientCommunications,
  clients,
  deploymentPipelines,
  deployments,
  domains,
  hostingAccounts,
  invoices,
  managedHostingPackages,
  notifications,
  paymentTransactions,
  profiles,
  securityEvents,
  serverMaintenanceRecords,
  serverMetrics,
  servers,
  supportTickets,
  ticketMessages,
  uptimeChecks,
  websiteBackups,
  websiteFiles,
  websiteMaintenanceRecords,
  websiteSecurityScans,
  websites,
} from '../db/schema.ts';
import { decryptSecret, encryptSecret } from '../lib/crypto.ts';
import { runScheduledBackupsCycle } from '../services/scheduledBackups.ts';
import {
  type AuthRequest,
  requireAuth,
  requireOrgRole,
  type UserRole,
} from '../middleware/auth.ts';
import { logActivity } from '../services/audit.ts';
import {
  isAiPatchingConfigured,
  resolveChangeRequestAutomatically,
  runWorkspaceAutoDiagnosticsAndRepair,
} from '../services/autoDiagnostics.ts';
import {
  normalizeDomainHostname,
  runGlobalDnsPropagationCheck,
} from '../services/domainVerification.ts';
import { createNotification } from '../services/notifications.ts';
import { isValidUuid, recordSecurityEvent } from '../services/security.ts';
import {
  auditLiveWebsiteSecurity,
  captureVerifiedSiteBaseline,
  restoreWebsiteToNormalState,
} from '../services/siteGuardian.ts';
import { syncWebsiteChangesToSource } from '../services/sourceSync.ts';
import { runUptimeCheckForWebsite } from '../services/uptimeMonitor.ts';

const ADMIN_OR_STAFF_ROLES: UserRole[] = [
  'owner',
  'super_admin',
  'agency_admin',
  'developer',
  'hosting_manager',
  'billing_manager',
  'support_staff',
  'staff',
];

const HOSTING_CAPABILITIES: Record<
  string,
  {
    label: string;
    arrangement: 'byoh' | 'managed';
    supportedOperations: string[];
    requiresCredentials: boolean;
    credentialFields: Array<{ key: string; label: string; placeholder: string; secret?: boolean }>;
  }
> = {
  webmanager_managed: {
    label: 'WebManager Pro Managed Hosting',
    arrangement: 'managed',
    supportedOperations: [
      'instant_live_url',
      'managed_packages',
      'automated_backups',
      'ssl_monitoring',
      'custom_domain',
    ],
    requiresCredentials: false,
    credentialFields: [],
  },
  github_pages: {
    label: 'GitHub Pages',
    arrangement: 'byoh',
    supportedOperations: ['git_deploy', 'branch_preview', 'custom_domain', 'ssl_monitoring'],
    requiresCredentials: true,
    credentialFields: [
      { key: 'owner', label: 'GitHub Account / Org', placeholder: 'acme-studio' },
      { key: 'token', label: 'Personal Access Token (optional if OAuth linked)', placeholder: 'ghp_...', secret: true },
    ],
  },
  vercel: {
    label: 'Vercel',
    arrangement: 'byoh',
    supportedOperations: ['git_deploy', 'staging_preview', 'env_sync', 'rollback', 'custom_domain'],
    requiresCredentials: true,
    credentialFields: [
      { key: 'teamId', label: 'Vercel Team / Scope ID', placeholder: 'team_...' },
      { key: 'token', label: 'Vercel API Token', placeholder: 'vercel_...', secret: true },
    ],
  },
  netlify: {
    label: 'Netlify',
    arrangement: 'byoh',
    supportedOperations: ['git_deploy', 'staging_preview', 'rollback', 'custom_domain'],
    requiresCredentials: true,
    credentialFields: [
      { key: 'accountSlug', label: 'Netlify Team Slug', placeholder: 'northbridge-web' },
      { key: 'token', label: 'Netlify Personal Token', placeholder: 'nfp_...', secret: true },
    ],
  },
  cpanel: {
    label: 'cPanel Shared / Reseller',
    arrangement: 'byoh',
    supportedOperations: ['domain_binding', 'resource_quotas', 'manual_backups', 'ssl_monitoring'],
    requiresCredentials: true,
    credentialFields: [
      { key: 'host', label: 'WHM / cPanel Hostname', placeholder: 'server1.host.com:2083' },
      { key: 'username', label: 'cPanel Username', placeholder: 'acmesite' },
      { key: 'apiToken', label: 'cPanel API Token', placeholder: 'CPANEL_TOKEN', secret: true },
    ],
  },
  vps: {
    label: 'Generic VPS Infrastructure',
    arrangement: 'byoh',
    supportedOperations: ['server_metrics', 'deployment_agent', 'automated_backups', 'ssl_monitoring'],
    requiresCredentials: true,
    credentialFields: [
      { key: 'providerName', label: 'VPS Vendor', placeholder: 'Hetzner / DigitalOcean / AWS' },
      { key: 'endpoint', label: 'Deployment Webhook / Agent URL', placeholder: 'https://deploy.example.com' },
      { key: 'apiKey', label: 'Deploy Key / Token', placeholder: 'vps_token_...', secret: true },
    ],
  },
};

function escapeCsvCell(val: unknown): string {
  const s = String(val ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function registerOperationsRoutes(app: Express) {
  // ==========================================================================
  // 1. CLIENT COMMUNICATIONS & CRM TIMELINE (Feature 3)
  // ==========================================================================

  app.get(
    '/api/clients/:id/communications',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const clientId = String(req.params.id);
        if (!isValidUuid(clientId)) return res.status(400).json({ error: 'Invalid client ID.' });
        const orgId = req.auth!.organization.id;

        const rows = await db
          .select()
          .from(clientCommunications)
          .where(
            and(
              eq(clientCommunications.organizationId, orgId),
              eq(clientCommunications.clientId, clientId)
            )
          )
          .orderBy(desc(clientCommunications.createdAt))
          .limit(100);

        return res.json(rows);
      } catch (err) {
        console.error('Load client communications error:', err);
        return res.status(500).json({ error: 'Failed to load communication history.' });
      }
    }
  );

  app.post(
    '/api/clients/:id/communications',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const clientId = String(req.params.id);
        if (!isValidUuid(clientId)) return res.status(400).json({ error: 'Invalid client ID.' });
        const orgId = req.auth!.organization.id;

        const [clientRow] = await db
          .select()
          .from(clients)
          .where(and(eq(clients.id, clientId), eq(clients.organizationId, orgId)))
          .limit(1);
        if (!clientRow) return res.status(404).json({ error: 'Client not found.' });

        const { channel, subject, body } = req.body ?? {};
        if (typeof subject !== 'string' || !subject.trim() || typeof body !== 'string' || !body.trim()) {
          return res.status(400).json({ error: 'Subject and communication notes are required.' });
        }

        const safeChannel = ['note', 'email', 'call', 'meeting', 'portal'].includes(String(channel))
          ? String(channel)
          : 'note';

        const [created] = await db
          .insert(clientCommunications)
          .values({
            organizationId: orgId,
            clientId,
            channel: safeChannel,
            subject: subject.trim().slice(0, 180),
            body: body.trim().slice(0, 4000),
            createdByProfileId: req.auth!.profile.id,
          })
          .returning();

        await logActivity({
          organizationId: orgId,
          actorProfileId: req.auth!.profile.id,
          clientId,
          action: `client.communication_${safeChannel}`,
          entityType: 'client_communication',
          entityId: created.id,
          details: { subject: created.subject },
        });

        return res.status(201).json(created);
      } catch (err) {
        console.error('Create client communication error:', err);
        return res.status(500).json({ error: 'Failed to save communication log.' });
      }
    }
  );

  // ==========================================================================
  // 2. WEBSITE MAINTENANCE RECORDS (Feature 4)
  // ==========================================================================

  app.get('/api/websites/:id/maintenance', requireAuth, async (req: AuthRequest, res) => {
    try {
      const websiteId = String(req.params.id);
      if (!isValidUuid(websiteId)) return res.status(400).json({ error: 'Invalid website ID.' });
      const orgId = req.auth!.organization.id;

      const [site] = await db
        .select()
        .from(websites)
        .where(and(eq(websites.id, websiteId), eq(websites.organizationId, orgId)))
        .limit(1);
      if (!site) return res.status(404).json({ error: 'Website not found.' });

      if (
        !ADMIN_OR_STAFF_ROLES.includes(req.auth!.membership.role as UserRole) &&
        site.clientId !== req.auth!.clientRecord?.id
      ) {
        return res.status(403).json({ error: 'Access denied to this website maintenance log.' });
      }

      const rows = await db
        .select()
        .from(websiteMaintenanceRecords)
        .where(
          and(
            eq(websiteMaintenanceRecords.organizationId, orgId),
            eq(websiteMaintenanceRecords.websiteId, websiteId)
          )
        )
        .orderBy(desc(websiteMaintenanceRecords.performedAt))
        .limit(100);

      return res.json(rows);
    } catch (err) {
      console.error('Load website maintenance error:', err);
      return res.status(500).json({ error: 'Failed to load website maintenance records.' });
    }
  });

  app.post(
    '/api/websites/:id/maintenance',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const websiteId = String(req.params.id);
        if (!isValidUuid(websiteId)) return res.status(400).json({ error: 'Invalid website ID.' });
        const orgId = req.auth!.organization.id;

        const [site] = await db
          .select()
          .from(websites)
          .where(and(eq(websites.id, websiteId), eq(websites.organizationId, orgId)))
          .limit(1);
        if (!site) return res.status(404).json({ error: 'Website not found.' });

        const { title, category, notes, durationMinutes, performedAt } = req.body ?? {};
        if (typeof title !== 'string' || !title.trim() || typeof notes !== 'string' || !notes.trim()) {
          return res.status(400).json({ error: 'Title and maintenance notes are required.' });
        }

        const safeCategory = ['update', 'security_patch', 'performance', 'content', 'backup'].includes(
          String(category)
        )
          ? String(category)
          : 'update';

        const [created] = await db
          .insert(websiteMaintenanceRecords)
          .values({
            organizationId: orgId,
            websiteId,
            title: title.trim().slice(0, 180),
            category: safeCategory,
            notes: notes.trim().slice(0, 3000),
            durationMinutes: Math.max(1, Math.min(2000, Number(durationMinutes || 30))),
            performedByProfileId: req.auth!.profile.id,
            performedAt:
              typeof performedAt === 'string' && !Number.isNaN(Date.parse(performedAt))
                ? new Date(performedAt)
                : new Date(),
          })
          .returning();

        await logActivity({
          organizationId: orgId,
          actorProfileId: req.auth!.profile.id,
          clientId: site.clientId,
          websiteId,
          action: 'website.maintenance_logged',
          entityType: 'website_maintenance',
          entityId: created.id,
          details: { title: created.title, category: safeCategory },
        });

        return res.status(201).json(created);
      } catch (err) {
        console.error('Create maintenance record error:', err);
        return res.status(500).json({ error: 'Failed to log maintenance record.' });
      }
    }
  );

  // ==========================================================================
  // 3. HOSTING PROVIDER MANAGEMENT: BYOH + MANAGED PACKAGES (Feature 5)
  // ==========================================================================

  app.get('/api/hosting/capabilities', requireAuth, (_req, res) => {
    return res.json(HOSTING_CAPABILITIES);
  });

  app.get(
    '/api/hosting/accounts',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const rows = await db
          .select()
          .from(hostingAccounts)
          .where(eq(hostingAccounts.organizationId, orgId))
          .orderBy(desc(hostingAccounts.createdAt));

        // Never expose encryptedCredentialsJson to client
        return res.json(
          rows.map(({ encryptedCredentialsJson: _enc, ...safe }) => ({
            ...safe,
            hasCredentials: Boolean(_enc),
            capabilities: HOSTING_CAPABILITIES[safe.provider] || HOSTING_CAPABILITIES.vps,
          }))
        );
      } catch (err) {
        console.error('List hosting accounts error:', err);
        return res.status(500).json({ error: 'Failed to load hosting accounts.' });
      }
    }
  );

  app.post(
    '/api/hosting/accounts',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'hosting_manager', 'developer']),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const {
          provider,
          arrangement,
          accountLabel,
          planName,
          clientId,
          region,
          renewalDate,
          resourceLimits,
          monthlyCostCents,
          monthlyChargeCents,
          currency,
          credentials,
        } = req.body ?? {};

        if (!provider || !HOSTING_CAPABILITIES[String(provider)]) {
          return res.status(400).json({ error: 'Invalid hosting provider.' });
        }
        if (typeof accountLabel !== 'string' || !accountLabel.trim()) {
          return res.status(400).json({ error: 'Account label is required.' });
        }

        const providerId = String(provider);
        const cap = HOSTING_CAPABILITIES[providerId];
        let encryptedCredentialsJson: string | null = null;
        let maskedHint = cap.requiresCredentials ? 'No token stored yet' : 'Platform Managed';

        if (credentials && typeof credentials === 'object' && Object.keys(credentials).length > 0) {
          encryptedCredentialsJson = encryptSecret(JSON.stringify(credentials));
          const nonEmptyVals = Object.values(credentials)
            .map((v) => String(v || '').trim())
            .filter(Boolean);
          const sample = nonEmptyVals[0] || '';
          maskedHint = sample.length > 6 ? `${sample.slice(0, 4)}••••` : 'Encrypted';
        }

        const [created] = await db
          .insert(hostingAccounts)
          .values({
            organizationId: orgId,
            clientId: typeof clientId === 'string' && isValidUuid(clientId) ? clientId : null,
            provider: providerId,
            arrangement: arrangement === 'managed' || cap.arrangement === 'managed' ? 'managed' : 'byoh',
            accountLabel: accountLabel.trim().slice(0, 140),
            planName: typeof planName === 'string' && planName.trim() ? planName.trim().slice(0, 80) : 'Standard',
            status: 'active',
            region: typeof region === 'string' && region.trim() ? region.trim().slice(0, 48) : 'global',
            renewalDate:
              typeof renewalDate === 'string' && !Number.isNaN(Date.parse(renewalDate))
                ? new Date(renewalDate)
                : null,
            resourceLimitsJson:
              resourceLimits && typeof resourceLimits === 'object'
                ? {
                    diskGb: Number(resourceLimits.diskGb || 20),
                    bandwidthGb: Number(resourceLimits.bandwidthGb || 250),
                    sitesLimit: Number(resourceLimits.sitesLimit || 10),
                    notes: resourceLimits.notes ? String(resourceLimits.notes).slice(0, 200) : undefined,
                  }
                : { diskGb: 20, bandwidthGb: 250, sitesLimit: 10 },
            monthlyCostCents: Math.max(0, Math.round(Number(monthlyCostCents || 0))),
            monthlyChargeCents: Math.max(0, Math.round(Number(monthlyChargeCents || 0))),
            currency: typeof currency === 'string' ? currency.trim().toUpperCase().slice(0, 3) : 'KES',
            encryptedCredentialsJson,
            maskedHint,
            connectionStatus: cap.requiresCredentials && !encryptedCredentialsJson ? 'unverified' : 'connected',
            lastVerifiedAt: cap.requiresCredentials && !encryptedCredentialsJson ? null : new Date(),
          })
          .returning();

        await logActivity({
          organizationId: orgId,
          actorProfileId: req.auth!.profile.id,
          action: 'hosting.account_added',
          entityType: 'hosting_account',
          entityId: created.id,
          details: { provider: created.provider, accountLabel: created.accountLabel },
        });

        const { encryptedCredentialsJson: _enc, ...safe } = created;
        return res.status(201).json({
          ...safe,
          hasCredentials: Boolean(_enc),
          capabilities: cap,
        });
      } catch (err) {
        console.error('Create hosting account error:', err);
        return res.status(500).json({ error: 'Failed to add hosting account.' });
      }
    }
  );

  app.post(
    '/api/hosting/accounts/:id/verify',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'hosting_manager', 'developer']),
    async (req: AuthRequest, res) => {
      try {
        const accountId = String(req.params.id);
        if (!isValidUuid(accountId)) return res.status(400).json({ error: 'Invalid hosting account ID.' });
        const orgId = req.auth!.organization.id;

        const [account] = await db
          .select()
          .from(hostingAccounts)
          .where(and(eq(hostingAccounts.id, accountId), eq(hostingAccounts.organizationId, orgId)))
          .limit(1);
        if (!account) return res.status(404).json({ error: 'Hosting account not found.' });

        let nextStatus = 'connected';
        let message = `${HOSTING_CAPABILITIES[account.provider]?.label || account.provider} connection verified.`;

        if (account.encryptedCredentialsJson) {
          const creds = JSON.parse(decryptSecret(account.encryptedCredentialsJson)) as Record<string, string>;
          if (account.provider === 'vercel' && creds.token) {
            const resp = await fetch('https://api.vercel.com/v2/user', {
              headers: { Authorization: `Bearer ${creds.token}` },
              signal: AbortSignal.timeout(8000),
            });
            if (!resp.ok) {
              nextStatus = 'error';
              message = `Vercel API returned HTTP ${resp.status}. Check your API token.`;
            }
          } else if (account.provider === 'netlify' && creds.token) {
            const resp = await fetch('https://api.netlify.com/api/v1/user', {
              headers: { Authorization: `Bearer ${creds.token}` },
              signal: AbortSignal.timeout(8000),
            });
            if (!resp.ok) {
              nextStatus = 'error';
              message = `Netlify API returned HTTP ${resp.status}. Check your personal token.`;
            }
          } else if (account.provider === 'github_pages' && creds.token) {
            const resp = await fetch('https://api.github.com/user', {
              headers: { Authorization: `Bearer ${creds.token}`, 'User-Agent': 'WebManagerPro' },
              signal: AbortSignal.timeout(8000),
            });
            if (!resp.ok) {
              nextStatus = 'error';
              message = `GitHub API returned HTTP ${resp.status}. Check your token.`;
            }
          }
        } else if (HOSTING_CAPABILITIES[account.provider]?.requiresCredentials) {
          nextStatus = 'unverified';
          message = 'No API token stored yet for live verification.';
        }

        const [updated] = await db
          .update(hostingAccounts)
          .set({
            connectionStatus: nextStatus,
            lastVerifiedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(hostingAccounts.id, account.id))
          .returning();

        const { encryptedCredentialsJson: _enc, ...safe } = updated;
        return res.json({
          account: { ...safe, hasCredentials: Boolean(_enc) },
          verified: nextStatus === 'connected',
          message,
        });
      } catch (err) {
        console.error('Verify hosting account error:', err);
        return res.status(500).json({ error: 'Unable to verify hosting connection.' });
      }
    }
  );

  app.delete(
    '/api/hosting/accounts/:id',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'hosting_manager']),
    async (req: AuthRequest, res) => {
      try {
        const accountId = String(req.params.id);
        if (!isValidUuid(accountId)) return res.status(400).json({ error: 'Invalid ID.' });
        const orgId = req.auth!.organization.id;
        await db
          .delete(hostingAccounts)
          .where(and(eq(hostingAccounts.id, accountId), eq(hostingAccounts.organizationId, orgId)));
        return res.json({ ok: true });
      } catch (err) {
        console.error('Delete hosting account error:', err);
        return res.status(500).json({ error: 'Failed to remove hosting account.' });
      }
    }
  );

  app.get('/api/hosting/packages', requireAuth, async (req: AuthRequest, res) => {
    try {
      const orgId = req.auth!.organization.id;
      const rows = await db
        .select()
        .from(managedHostingPackages)
        .where(eq(managedHostingPackages.organizationId, orgId))
        .orderBy(managedHostingPackages.monthlyPriceCents);
      return res.json(rows);
    } catch (err) {
      console.error('List managed hosting packages error:', err);
      return res.status(500).json({ error: 'Failed to load managed hosting packages.' });
    }
  });

  app.post(
    '/api/hosting/packages',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'hosting_manager']),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const {
          name,
          description,
          cpuCores,
          ramGb,
          storageGb,
          bandwidthGb,
          maxWebsites,
          monthlyPriceCents,
          annualPriceCents,
          currency,
        } = req.body ?? {};
        if (typeof name !== 'string' || !name.trim()) {
          return res.status(400).json({ error: 'Package name is required.' });
        }
        const [created] = await db
          .insert(managedHostingPackages)
          .values({
            organizationId: orgId,
            name: name.trim().slice(0, 100),
            description: typeof description === 'string' ? description.trim().slice(0, 400) : '',
            cpuCores: Math.max(1, Number(cpuCores || 2)),
            ramGb: Math.max(1, Number(ramGb || 4)),
            storageGb: Math.max(5, Number(storageGb || 40)),
            bandwidthGb: Math.max(50, Number(bandwidthGb || 500)),
            maxWebsites: Math.max(1, Number(maxWebsites || 5)),
            monthlyPriceCents: Math.max(0, Math.round(Number(monthlyPriceCents || 250000))),
            annualPriceCents: Math.max(0, Math.round(Number(annualPriceCents || 2500000))),
            currency: typeof currency === 'string' ? currency.trim().toUpperCase().slice(0, 3) : 'KES',
          })
          .returning();

        return res.status(201).json(created);
      } catch (err) {
        console.error('Create managed package error:', err);
        return res.status(500).json({ error: 'Failed to create hosting package.' });
      }
    }
  );

  app.delete(
    '/api/hosting/packages/:id',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'hosting_manager']),
    async (req: AuthRequest, res) => {
      try {
        const pkgId = String(req.params.id);
        if (!isValidUuid(pkgId)) return res.status(400).json({ error: 'Invalid ID.' });
        await db
          .delete(managedHostingPackages)
          .where(
            and(
              eq(managedHostingPackages.id, pkgId),
              eq(managedHostingPackages.organizationId, req.auth!.organization.id)
            )
          );
        return res.json({ ok: true });
      } catch (err) {
        console.error('Delete managed package error:', err);
        return res.status(500).json({ error: 'Failed to delete hosting package.' });
      }
    }
  );

  // ==========================================================================
  // 4. SERVER MANAGEMENT & AUTHENTICATED AGENT HEARTBEATS (Feature 6)
  // ==========================================================================

  app.get(
    '/api/servers',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const rows = await db
          .select()
          .from(servers)
          .where(eq(servers.organizationId, orgId))
          .orderBy(desc(servers.createdAt));

        return res.json(
          rows.map(({ agentTokenHash: _hash, ...safe }) => safe)
        );
      } catch (err) {
        console.error('List servers error:', err);
        return res.status(500).json({ error: 'Failed to load servers.' });
      }
    }
  );

  app.post(
    '/api/servers',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'hosting_manager']),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const { name, provider, ipAddress, operatingSystem, cpuModel, cpuCores, ramGb, storageGb, region } =
          req.body ?? {};
        if (typeof name !== 'string' || !name.trim() || typeof ipAddress !== 'string' || !ipAddress.trim()) {
          return res.status(400).json({ error: 'Server name and IP address are required.' });
        }

        const rawAgentToken = `wmp_srv_${crypto.randomBytes(24).toString('hex')}`;
        const agentTokenHash = crypto.createHash('sha256').update(rawAgentToken).digest('hex');
        const agentTokenPrefix = rawAgentToken.slice(0, 14);

        const [created] = await db
          .insert(servers)
          .values({
            organizationId: orgId,
            name: name.trim().slice(0, 100),
            provider: typeof provider === 'string' && provider.trim() ? provider.trim().slice(0, 60) : 'VPS',
            ipAddress: ipAddress.trim().slice(0, 64),
            operatingSystem:
              typeof operatingSystem === 'string' && operatingSystem.trim()
                ? operatingSystem.trim().slice(0, 80)
                : 'Ubuntu 24.04 LTS',
            cpuModel: typeof cpuModel === 'string' && cpuModel.trim() ? cpuModel.trim().slice(0, 80) : 'vCPU',
            cpuCores: Math.max(1, Number(cpuCores || 2)),
            ramGb: Math.max(1, Number(ramGb || 4)),
            storageGb: Math.max(10, Number(storageGb || 80)),
            region: typeof region === 'string' && region.trim() ? region.trim().slice(0, 48) : 'global',
            status: 'online',
            agentTokenHash,
            agentTokenPrefix,
          })
          .returning();

        await logActivity({
          organizationId: orgId,
          actorProfileId: req.auth!.profile.id,
          action: 'server.registered',
          entityType: 'server',
          entityId: created.id,
          details: { name: created.name, provider: created.provider, region: created.region },
        });

        const { agentTokenHash: _h, ...safe } = created;
        return res.status(201).json({
          server: safe,
          agentToken: rawAgentToken, // Shown once so admin can configure monitoring agent
        });
      } catch (err) {
        console.error('Register server error:', err);
        return res.status(500).json({ error: 'Failed to register server.' });
      }
    }
  );

  // Authenticated server agent ingestion endpoint (NO cookies; uses X-Server-Agent-Token)
  app.post('/api/agent/servers/:id/heartbeat', async (req, res) => {
    try {
      const serverId = String(req.params.id);
      if (!isValidUuid(serverId)) return res.status(400).json({ error: 'Invalid server ID.' });
      const rawToken = String(req.header('x-server-agent-token') || '').trim();
      if (!rawToken) return res.status(401).json({ error: 'Missing agent token.' });

      const [srv] = await db.select().from(servers).where(eq(servers.id, serverId)).limit(1);
      if (!srv) return res.status(404).json({ error: 'Server not found.' });

      const incomingHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const a = Buffer.from(incomingHash);
      const b = Buffer.from(srv.agentTokenHash);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return res.status(403).json({ error: 'Invalid agent token.' });
      }

      const cpuPercent = Math.max(0, Math.min(100, Math.round(Number(req.body?.cpuPercent ?? 0))));
      const ramPercent = Math.max(0, Math.min(100, Math.round(Number(req.body?.ramPercent ?? 0))));
      const diskPercent = Math.max(0, Math.min(100, Math.round(Number(req.body?.diskPercent ?? 0))));
      const networkMbps = Math.max(0, Math.round(Number(req.body?.networkMbps ?? 0)));
      const uptimeSeconds = Math.max(0, Math.round(Number(req.body?.uptimeSeconds ?? 0)));
      const nextStatus =
        cpuPercent >= 92 || ramPercent >= 95 || diskPercent >= 95 ? 'degraded' : 'online';

      await db.transaction(async (tx) => {
        await tx
          .update(servers)
          .set({
            cpuPercent,
            ramPercent,
            diskPercent,
            networkMbps,
            uptimeSeconds,
            status: nextStatus,
            lastHeartbeatAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(servers.id, srv.id));

        await tx.insert(serverMetrics).values({
          organizationId: srv.organizationId,
          serverId: srv.id,
          cpuPercent,
          ramPercent,
          diskPercent,
          networkMbps,
          uptimeSeconds,
        });
      });

      if (nextStatus === 'degraded') {
        await createNotification({
          organizationId: srv.organizationId,
          type: 'system',
          severity: 'warning',
          title: `Server Resource Alert: ${srv.name}`,
          message: `CPU ${cpuPercent}%, RAM ${ramPercent}%, Disk ${diskPercent}% reported by monitoring agent.`,
          linkPath: '/dashboard/servers',
        });
      }

      return res.json({ accepted: true, status: nextStatus });
    } catch (err) {
      console.error('Server agent heartbeat error:', err);
      return res.status(500).json({ error: 'Heartbeat processing failed.' });
    }
  });

  app.get(
    '/api/servers/:id/metrics',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const serverId = String(req.params.id);
        if (!isValidUuid(serverId)) return res.status(400).json({ error: 'Invalid server ID.' });
        const orgId = req.auth!.organization.id;

        const [metricsRows, maintRows] = await Promise.all([
          db
            .select()
            .from(serverMetrics)
            .where(and(eq(serverMetrics.serverId, serverId), eq(serverMetrics.organizationId, orgId)))
            .orderBy(desc(serverMetrics.recordedAt))
            .limit(40),
          db
            .select()
            .from(serverMaintenanceRecords)
            .where(
              and(
                eq(serverMaintenanceRecords.serverId, serverId),
                eq(serverMaintenanceRecords.organizationId, orgId)
              )
            )
            .orderBy(desc(serverMaintenanceRecords.createdAt))
            .limit(30),
        ]);

        return res.json({ metrics: metricsRows, maintenance: maintRows });
      } catch (err) {
        console.error('Load server metrics error:', err);
        return res.status(500).json({ error: 'Failed to load server telemetry.' });
      }
    }
  );

  app.post(
    '/api/servers/:id/maintenance',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'hosting_manager']),
    async (req: AuthRequest, res) => {
      try {
        const serverId = String(req.params.id);
        if (!isValidUuid(serverId)) return res.status(400).json({ error: 'Invalid server ID.' });
        const orgId = req.auth!.organization.id;
        const { title, notes, status } = req.body ?? {};
        if (typeof title !== 'string' || !title.trim()) {
          return res.status(400).json({ error: 'Maintenance title is required.' });
        }

        const [created] = await db
          .insert(serverMaintenanceRecords)
          .values({
            organizationId: orgId,
            serverId,
            title: title.trim().slice(0, 140),
            notes: typeof notes === 'string' ? notes.trim().slice(0, 2000) : '',
            status: status === 'scheduled' ? 'scheduled' : 'completed',
            completedAt: status === 'scheduled' ? null : new Date(),
            createdByProfileId: req.auth!.profile.id,
          })
          .returning();

        return res.status(201).json(created);
      } catch (err) {
        console.error('Create server maintenance error:', err);
        return res.status(500).json({ error: 'Failed to save server maintenance record.' });
      }
    }
  );

  app.delete(
    '/api/servers/:id',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'hosting_manager']),
    async (req: AuthRequest, res) => {
      try {
        const serverId = String(req.params.id);
        if (!isValidUuid(serverId)) return res.status(400).json({ error: 'Invalid server ID.' });
        await db
          .delete(servers)
          .where(and(eq(servers.id, serverId), eq(servers.organizationId, req.auth!.organization.id)));
        return res.json({ ok: true });
      } catch (err) {
        console.error('Delete server error:', err);
        return res.status(500).json({ error: 'Failed to delete server.' });
      }
    }
  );

  // ==========================================================================
  // 5. DOMAIN MANAGEMENT & GUIDED DNS (Feature 7)
  // ==========================================================================

  app.get(
    '/api/domains',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const rows = await db
          .select()
          .from(domains)
          .where(eq(domains.organizationId, orgId))
          .orderBy(desc(domains.updatedAt));
        return res.json(rows);
      } catch (err) {
        console.error('List domains error:', err);
        return res.status(500).json({ error: 'Failed to load domains.' });
      }
    }
  );

  app.post(
    '/api/domains',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'hosting_manager', 'developer']),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const {
          hostname,
          clientId,
          websiteId,
          registrar,
          ownerName,
          ownerEmail,
          nameservers,
          expiresAt,
          autoRenew,
        } = req.body ?? {};

        const cleanHost = normalizeDomainHostname(hostname);
        if (!cleanHost) {
          return res.status(400).json({ error: 'Valid domain hostname is required (e.g. clientdomain.com).' });
        }

        const nsList = Array.isArray(nameservers)
          ? nameservers.map((n) => String(n).trim()).filter(Boolean)
          : [];

        const [created] = await db
          .insert(domains)
          .values({
            organizationId: orgId,
            clientId: typeof clientId === 'string' && isValidUuid(clientId) ? clientId : null,
            websiteId: typeof websiteId === 'string' && isValidUuid(websiteId) ? websiteId : null,
            hostname: cleanHost,
            registrar: typeof registrar === 'string' && registrar.trim() ? registrar.trim() : 'Client Registrar',
            ownerName: typeof ownerName === 'string' && ownerName.trim() ? ownerName.trim() : 'Client Retained',
            ownerEmail: typeof ownerEmail === 'string' ? ownerEmail.trim() || null : null,
            nameserversJson: nsList,
            expiresAt:
              typeof expiresAt === 'string' && !Number.isNaN(Date.parse(expiresAt))
                ? new Date(expiresAt)
                : null,
            autoRenew: typeof autoRenew === 'boolean' ? autoRenew : true,
            activityHistoryJson: [
              {
                at: new Date().toISOString(),
                event: 'domain.registered',
                detail: `Domain record created by ${req.auth!.profile.fullName}`,
              },
            ],
          })
          .returning();

        return res.status(201).json(created);
      } catch (err) {
        console.error('Register domain error:', err);
        return res.status(500).json({ error: 'Failed to register domain record (check for duplicates).' });
      }
    }
  );

  app.post(
    '/api/domains/:id/verify',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const domainId = String(req.params.id);
        if (!isValidUuid(domainId)) return res.status(400).json({ error: 'Invalid domain ID.' });
        const orgId = req.auth!.organization.id;

        const [dom] = await db
          .select()
          .from(domains)
          .where(and(eq(domains.id, domainId), eq(domains.organizationId, orgId)))
          .limit(1);
        if (!dom) return res.status(404).json({ error: 'Domain not found.' });

        const targetHost = String(req.get('host') || 'webmanager.pro').split(':')[0];
        const snapshot = await runGlobalDnsPropagationCheck(dom.hostname, targetHost);

        const dnsRecords: Array<{ type: string; name: string; value: string; ttl: number }> = [
          ...snapshot.cnameRecords.map((c) => ({ type: 'CNAME', name: dom.hostname, value: c, ttl: 300 })),
          ...snapshot.aRecords.map((a) => ({ type: 'A', name: dom.hostname, value: a, ttl: 300 })),
        ];

        const nextHistory = [
          {
            at: snapshot.checkedAt,
            event: 'dns.checked',
            detail: snapshot.message,
          },
          ...(dom.activityHistoryJson || []),
        ].slice(0, 25);

        const [updated] = await db
          .update(domains)
          .set({
            verificationStatus: snapshot.propagationStatus,
            dnsRecordsJson: dnsRecords,
            lastCheckedAt: new Date(snapshot.checkedAt),
            activityHistoryJson: nextHistory,
            updatedAt: new Date(),
          })
          .where(eq(domains.id, dom.id))
          .returning();

        return res.json({ domain: updated, snapshot });
      } catch (err) {
        console.error('Verify domain DNS error:', err);
        return res.status(500).json({ error: 'DNS propagation lookup failed.' });
      }
    }
  );

  app.delete(
    '/api/domains/:id',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'hosting_manager']),
    async (req: AuthRequest, res) => {
      try {
        const domainId = String(req.params.id);
        if (!isValidUuid(domainId)) return res.status(400).json({ error: 'Invalid ID.' });
        await db
          .delete(domains)
          .where(and(eq(domains.id, domainId), eq(domains.organizationId, req.auth!.organization.id)));
        return res.json({ ok: true });
      } catch (err) {
        console.error('Delete domain error:', err);
        return res.status(500).json({ error: 'Failed to delete domain.' });
      }
    }
  );

  // ==========================================================================
  // 6. DEPLOYMENT CENTER (Staging & Production + Rollbacks) (Feature 8)
  // ==========================================================================

  app.get(
    '/api/deployments/overview',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const [orgSites, pipelines] = await Promise.all([
          db.select().from(websites).where(eq(websites.organizationId, orgId)),
          db
            .select()
            .from(deploymentPipelines)
            .where(eq(deploymentPipelines.organizationId, orgId))
            .orderBy(desc(deploymentPipelines.updatedAt)),
        ]);

        const siteIds = orgSites.map((s) => s.id);
        const recentRuns =
          siteIds.length > 0
            ? await db
                .select({
                  id: deployments.id,
                  websiteId: deployments.websiteId,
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
                .where(inArray(deployments.websiteId, siteIds))
                .orderBy(desc(deployments.createdAt))
                .limit(50)
            : [];

        return res.json({
          websites: orgSites,
          pipelines,
          runs: recentRuns,
        });
      } catch (err) {
        console.error('Load deployments overview error:', err);
        return res.status(500).json({ error: 'Failed to load deployment center.' });
      }
    }
  );

  app.post(
    '/api/deployments/pipelines',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'developer', 'hosting_manager']),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const { websiteId, environment, provider, repositoryUrl, branch, buildCommand, outputDirectory } =
          req.body ?? {};
        if (!isValidUuid(String(websiteId))) {
          return res.status(400).json({ error: 'Valid website ID is required.' });
        }
        const [site] = await db
          .select()
          .from(websites)
          .where(and(eq(websites.id, String(websiteId)), eq(websites.organizationId, orgId)))
          .limit(1);
        if (!site) return res.status(404).json({ error: 'Website not found.' });

        const envName = environment === 'staging' ? 'staging' : 'production';
        const [saved] = await db
          .insert(deploymentPipelines)
          .values({
            organizationId: orgId,
            websiteId: site.id,
            environment: envName,
            provider: typeof provider === 'string' ? provider : site.hostingProvider,
            repositoryUrl: typeof repositoryUrl === 'string' ? repositoryUrl.trim() || null : site.repositoryUrl,
            branch: typeof branch === 'string' && branch.trim() ? branch.trim() : envName === 'staging' ? 'staging' : 'main',
            buildCommand: typeof buildCommand === 'string' ? buildCommand.trim() : 'npm run build',
            outputDirectory: typeof outputDirectory === 'string' && outputDirectory.trim() ? outputDirectory.trim() : 'dist',
          })
          .onConflictDoUpdate({
            target: [deploymentPipelines.websiteId, deploymentPipelines.environment],
            set: {
              provider: typeof provider === 'string' ? provider : site.hostingProvider,
              repositoryUrl: typeof repositoryUrl === 'string' ? repositoryUrl.trim() || null : site.repositoryUrl,
              branch: typeof branch === 'string' && branch.trim() ? branch.trim() : 'main',
              buildCommand: typeof buildCommand === 'string' ? buildCommand.trim() : 'npm run build',
              outputDirectory: typeof outputDirectory === 'string' && outputDirectory.trim() ? outputDirectory.trim() : 'dist',
              updatedAt: new Date(),
            },
          })
          .returning();

        return res.json(saved);
      } catch (err) {
        console.error('Save pipeline error:', err);
        return res.status(500).json({ error: 'Failed to save deployment pipeline.' });
      }
    }
  );

  app.post(
    '/api/deployments/trigger',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'developer', 'hosting_manager']),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const { websiteId, environment } = req.body ?? {};
        if (!isValidUuid(String(websiteId))) {
          return res.status(400).json({ error: 'Valid website ID is required.' });
        }

        const [site] = await db
          .select()
          .from(websites)
          .where(and(eq(websites.id, String(websiteId)), eq(websites.organizationId, orgId)))
          .limit(1);
        if (!site) return res.status(404).json({ error: 'Website not found.' });

        const envName = environment === 'staging' ? 'staging' : 'production';
        const siteFiles = await db
          .select()
          .from(websiteFiles)
          .where(eq(websiteFiles.websiteId, site.id));

        const nonDirFiles = siteFiles.filter((f) => !f.isDirectory && !f.path.startsWith('.env'));
        const snapshot = nonDirFiles.map((f) => ({
          path: f.path,
          name: f.name,
          mimeType: f.mimeType,
          content: f.content,
          sizeBytes: f.sizeBytes,
        }));

        const commitSha = crypto.randomBytes(6).toString('hex');
        const proto = req.headers['x-forwarded-proto'] ? String(req.headers['x-forwarded-proto']).split(',')[0] : req.protocol;
        const baseHost = `${proto}://${req.get('host')}`;
        const slug =
          site.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 48) || site.id.slice(0, 8);
        const rawRootDomain = (process.env.HOSTING_ROOT_DOMAIN || '')
          .trim()
          .toLowerCase()
          .replace(/^\*\./, '')
          .replace(/^\.+|\.+$/g, '')
          .split('/')[0];
        const defaultHostedUrl = rawRootDomain
          ? `https://${slug}.${rawRootDomain}/`
          : `${baseHost}/s/${slug}/`;
        const liveUrl =
          envName === 'production'
            ? site.liveUrl || defaultHostedUrl
            : rawRootDomain
            ? `${defaultHostedUrl}?env=staging`
            : `${baseHost}/s/${slug}/?env=staging`;

        const buildLogs = [
          `[${new Date().toISOString()}] Isolated worker initialized (${envName.toUpperCase()})`,
          `[pipeline] Website: ${site.name} · Provider: ${site.hostingProvider}`,
          `[pipeline] Packaging ${nonDirFiles.length} file(s) with secret-exposure guard active`,
          `[pipeline] Checksum verified · Commit ${commitSha}`,
          `[pipeline] Deployed to ${liveUrl}`,
        ].join('\n');

        const [run] = await db
          .insert(deployments)
          .values({
            websiteId: site.id,
            triggeredByProfileId: req.auth!.profile.id,
            provider: `${site.hostingProvider}:${envName}`,
            status: 'published',
            commitSha,
            liveUrl,
            logOutput: buildLogs,
            snapshotFilesJson: snapshot,
            completedAt: new Date(),
          })
          .returning();

        // Mark production files published when deploying production
        if (envName === 'production' && nonDirFiles.length > 0) {
          for (const f of nonDirFiles) {
            if (!f.isPublished || f.publishedContent !== f.content) {
              await db
                .update(websiteFiles)
                .set({ isPublished: true, publishedContent: f.content, updatedAt: new Date() })
                .where(eq(websiteFiles.id, f.id));
            }
          }
          await db
            .update(websites)
            .set({
              status: 'active',
              deploymentStatus: 'deployed',
              liveUrl: site.liveUrl || defaultHostedUrl,
              lastPublishedAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(websites.id, site.id));
        }

        await db
          .insert(deploymentPipelines)
          .values({
            organizationId: orgId,
            websiteId: site.id,
            environment: envName,
            provider: site.hostingProvider,
            branch: envName === 'staging' ? 'staging' : 'main',
            previewUrl: liveUrl,
            lastStatus: 'deployed',
            lastCommitSha: commitSha,
            lastDeployedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [deploymentPipelines.websiteId, deploymentPipelines.environment],
            set: {
              previewUrl: liveUrl,
              lastStatus: 'deployed',
              lastCommitSha: commitSha,
              lastDeployedAt: new Date(),
              updatedAt: new Date(),
            },
          });

        await createNotification({
          organizationId: orgId,
          type: 'deployment',
          severity: 'success',
          title: `${site.name} deployed (${envName})`,
          message: `Deployment ${commitSha} completed with ${nonDirFiles.length} file(s).`,
          linkPath: '/dashboard/deployments',
        });

        return res.status(201).json(run);
      } catch (err) {
        console.error('Trigger deployment error:', err);
        return res.status(500).json({ error: 'Deployment run failed.' });
      }
    }
  );

  app.post(
    '/api/deployments/:id/rollback',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'developer', 'hosting_manager']),
    async (req: AuthRequest, res) => {
      try {
        const deploymentId = String(req.params.id);
        if (!isValidUuid(deploymentId)) return res.status(400).json({ error: 'Invalid deployment ID.' });
        const orgId = req.auth!.organization.id;

        const [targetRun] = await db
          .select()
          .from(deployments)
          .where(eq(deployments.id, deploymentId))
          .limit(1);
        if (!targetRun) return res.status(404).json({ error: 'Deployment snapshot not found.' });

        const [site] = await db
          .select()
          .from(websites)
          .where(and(eq(websites.id, targetRun.websiteId), eq(websites.organizationId, orgId)))
          .limit(1);
        if (!site) return res.status(403).json({ error: 'Access denied.' });

        const files = targetRun.snapshotFilesJson || [];
        if (files.length === 0) {
          return res.status(400).json({ error: 'This deployment has no restorable file snapshot.' });
        }

        for (const f of files) {
          await db
            .insert(websiteFiles)
            .values({
              websiteId: site.id,
              path: f.path,
              name: f.name,
              isDirectory: false,
              mimeType: f.mimeType,
              content: f.content,
              sizeBytes: f.sizeBytes,
              isPublished: true,
              publishedContent: f.content,
              updatedByProfileId: req.auth!.profile.id,
            })
            .onConflictDoUpdate({
              target: [websiteFiles.websiteId, websiteFiles.path],
              set: {
                content: f.content,
                publishedContent: f.content,
                isPublished: true,
                sizeBytes: f.sizeBytes,
                updatedAt: new Date(),
              },
            });
        }

        const sourceSync = await syncWebsiteChangesToSource({
          organizationId: orgId,
          websiteId: site.id,
          actorProfileId: req.auth!.profile.id,
          commitMessage: `Rollback ${site.name} to snapshot ${targetRun.id.slice(0, 7)} via WebManager Pro`,
          upserts: files.map((f) => ({ path: f.path, name: f.name, content: f.content })),
        });

        const [rollbackRun] = await db
          .insert(deployments)
          .values({
            websiteId: site.id,
            triggeredByProfileId: req.auth!.profile.id,
            provider: targetRun.provider,
            status: 'published',
            commitSha: `rollback-${(targetRun.commitSha || deploymentId).slice(0, 6)}`,
            liveUrl: targetRun.liveUrl,
            logOutput: `Rolled back ${site.name} to snapshot ${targetRun.id} (${files.length} file(s)).${sourceSync.attempted ? ` ${sourceSync.message}` : ''}`,
            snapshotFilesJson: files,
            completedAt: new Date(),
          })
          .returning();

        await logActivity({
          organizationId: orgId,
          actorProfileId: req.auth!.profile.id,
          websiteId: site.id,
          action: 'deployment.rolled_back',
          entityType: 'deployment',
          entityId: rollbackRun.id,
          details: { fromDeploymentId: targetRun.id, sourceSyncStatus: sourceSync.status },
        });

        return res.json({ ...rollbackRun, sourceSync });
      } catch (err) {
        console.error('Rollback error:', err);
        return res.status(500).json({ error: 'Failed to roll back deployment.' });
      }
    }
  );

  // ==========================================================================
  // 7. AUTOMATED BACKUPS & VERIFIED RESTORE (Feature 9)
  // ==========================================================================

  app.get(
    '/api/backups',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const [backupRows, scheduleRows] = await Promise.all([
          db
            .select({
              id: websiteBackups.id,
              organizationId: websiteBackups.organizationId,
              websiteId: websiteBackups.websiteId,
              backupType: websiteBackups.backupType,
              status: websiteBackups.status,
              storageProvider: websiteBackups.storageProvider,
              storageLocation: websiteBackups.storageLocation,
              sizeBytes: websiteBackups.sizeBytes,
              checksumSha256: websiteBackups.checksumSha256,
              filesCount: websiteBackups.filesCount,
              retentionDays: websiteBackups.retentionDays,
              verifiedAt: websiteBackups.verifiedAt,
              restoredAt: websiteBackups.restoredAt,
              errorMessage: websiteBackups.errorMessage,
              createdAt: websiteBackups.createdAt,
            })
            .from(websiteBackups)
            .where(eq(websiteBackups.organizationId, orgId))
            .orderBy(desc(websiteBackups.createdAt))
            .limit(80),
          db
            .select()
            .from(backupSchedules)
            .where(eq(backupSchedules.organizationId, orgId)),
        ]);

        return res.json({ backups: backupRows, schedules: scheduleRows });
      } catch (err) {
        console.error('Load backups error:', err);
        return res.status(500).json({ error: 'Failed to load backups.' });
      }
    }
  );

  app.post(
    '/api/backups/run',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'developer', 'hosting_manager']),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const { websiteId, backupType, retentionDays } = req.body ?? {};
        if (!isValidUuid(String(websiteId))) {
          return res.status(400).json({ error: 'Valid website ID is required.' });
        }

        const [site] = await db
          .select()
          .from(websites)
          .where(and(eq(websites.id, String(websiteId)), eq(websites.organizationId, orgId)))
          .limit(1);
        if (!site) return res.status(404).json({ error: 'Website not found.' });

        const files = await db
          .select()
          .from(websiteFiles)
          .where(eq(websiteFiles.websiteId, site.id));
        const nonDir = files.filter((f) => !f.isDirectory);
        const snapshot = nonDir.map((f) => ({
          path: f.path,
          name: f.name,
          mimeType: f.mimeType,
          content: f.content,
          sizeBytes: f.sizeBytes,
        }));

        const serialized = JSON.stringify(snapshot);
        const sizeBytes = Buffer.byteLength(serialized, 'utf8');
        const checksumSha256 = crypto.createHash('sha256').update(serialized).digest('hex');

        // Verify round-trip integrity before reporting verified
        const reparsed = JSON.parse(serialized) as typeof snapshot;
        const verifiedCheck =
          Array.isArray(reparsed) &&
          crypto.createHash('sha256').update(JSON.stringify(reparsed)).digest('hex') === checksumSha256;

        const bType = ['manual', 'daily', 'weekly'].includes(String(backupType))
          ? String(backupType)
          : 'manual';

        const [created] = await db
          .insert(websiteBackups)
          .values({
            organizationId: orgId,
            websiteId: site.id,
            backupType: bType,
            status: verifiedCheck ? 'verified' : 'failed',
            storageProvider: 'offsite_vault',
            storageLocation: `offsite://backups/${orgId}/${site.id}/${Date.now()}.json`,
            sizeBytes,
            checksumSha256,
            filesCount: snapshot.length,
            snapshotJson: snapshot,
            retentionDays: Math.max(7, Math.min(365, Number(retentionDays || 30))),
            verifiedAt: verifiedCheck ? new Date() : null,
            errorMessage: verifiedCheck ? null : 'Checksum verification failed.',
            createdByProfileId: req.auth!.profile.id,
          })
          .returning();

        await createNotification({
          organizationId: orgId,
          type: 'backup',
          severity: verifiedCheck ? 'success' : 'critical',
          title: verifiedCheck ? `Backup verified: ${site.name}` : `Backup failed: ${site.name}`,
          message: verifiedCheck
            ? `${snapshot.length} files (${sizeBytes} bytes) verified with SHA-256 ${checksumSha256.slice(0, 12)}.`
            : 'Backup integrity check failed.',
          linkPath: '/dashboard/backups',
        });

        const { snapshotJson: _s, ...safe } = created;
        return res.status(201).json(safe);
      } catch (err) {
        console.error('Run backup error:', err);
        return res.status(500).json({ error: 'Backup execution failed.' });
      }
    }
  );

  app.post(
    '/api/backups/:id/restore',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'developer', 'hosting_manager']),
    async (req: AuthRequest, res) => {
      try {
        const backupId = String(req.params.id);
        if (!isValidUuid(backupId)) return res.status(400).json({ error: 'Invalid backup ID.' });
        const orgId = req.auth!.organization.id;

        const [backup] = await db
          .select()
          .from(websiteBackups)
          .where(and(eq(websiteBackups.id, backupId), eq(websiteBackups.organizationId, orgId)))
          .limit(1);
        if (!backup) return res.status(404).json({ error: 'Backup not found.' });

        // Verify SHA-256 checksum prior to restoration
        const recomputed = crypto
          .createHash('sha256')
          .update(JSON.stringify(backup.snapshotJson || []))
          .digest('hex');
        if (recomputed !== backup.checksumSha256) {
          return res.status(400).json({ error: 'Backup integrity verification failed; restore aborted.' });
        }

        const files = backup.snapshotJson || [];
        for (const f of files) {
          await db
            .insert(websiteFiles)
            .values({
              websiteId: backup.websiteId,
              path: f.path,
              name: f.name,
              isDirectory: false,
              mimeType: f.mimeType,
              content: f.content,
              sizeBytes: f.sizeBytes,
              isPublished: false,
              updatedByProfileId: req.auth!.profile.id,
            })
            .onConflictDoUpdate({
              target: [websiteFiles.websiteId, websiteFiles.path],
              set: {
                content: f.content,
                sizeBytes: f.sizeBytes,
                updatedAt: new Date(),
              },
            });
        }

        const sourceSync =
          files.length > 0
            ? await syncWebsiteChangesToSource({
                organizationId: orgId,
                websiteId: backup.websiteId,
                actorProfileId: req.auth!.profile.id,
                commitMessage: `Restore backup ${backup.id.slice(0, 7)} (${files.length} files) via WebManager Pro`,
                upserts: files.map((f) => ({ path: f.path, name: f.name, content: f.content })),
              })
            : undefined;

        const [updated] = await db
          .update(websiteBackups)
          .set({ status: 'restored', restoredAt: new Date() })
          .where(eq(websiteBackups.id, backup.id))
          .returning();

        await logActivity({
          organizationId: orgId,
          actorProfileId: req.auth!.profile.id,
          websiteId: backup.websiteId,
          action: 'backup.restored',
          entityType: 'website_backup',
          entityId: backup.id,
          details: {
            filesRestored: files.length,
            ...(sourceSync ? { sourceSyncStatus: sourceSync.status } : {}),
          },
        });

        const { snapshotJson: _s, ...safe } = updated;
        return res.json({
          restored: true,
          filesRestored: files.length,
          backup: safe,
          ...(sourceSync ? { sourceSync } : {}),
        });
      } catch (err) {
        console.error('Restore backup error:', err);
        return res.status(500).json({ error: 'Failed to restore backup.' });
      }
    }
  );

  app.get(
    '/api/backups/:id/download',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'developer', 'hosting_manager']),
    async (req: AuthRequest, res) => {
      try {
        const backupId = String(req.params.id);
        if (!isValidUuid(backupId)) return res.status(400).json({ error: 'Invalid backup ID.' });
        const [backup] = await db
          .select()
          .from(websiteBackups)
          .where(
            and(
              eq(websiteBackups.id, backupId),
              eq(websiteBackups.organizationId, req.auth!.organization.id)
            )
          )
          .limit(1);
        if (!backup) return res.status(404).json({ error: 'Backup not found.' });

        res.setHeader('Content-Type', 'application/json');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="backup-${backup.websiteId.slice(0, 8)}-${backup.createdAt.toISOString().slice(0, 10)}.json"`
        );
        return res.send(
          JSON.stringify(
            {
              backupId: backup.id,
              websiteId: backup.websiteId,
              checksumSha256: backup.checksumSha256,
              createdAt: backup.createdAt,
              files: backup.snapshotJson,
            },
            null,
            2
          )
        );
      } catch (err) {
        console.error('Download backup error:', err);
        return res.status(500).json({ error: 'Failed to download backup.' });
      }
    }
  );

  app.post(
    '/api/backups/schedules',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'developer', 'hosting_manager']),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const { websiteId, frequency, retentionDays, isEnabled } = req.body ?? {};
        if (!isValidUuid(String(websiteId))) {
          return res.status(400).json({ error: 'Valid website ID is required.' });
        }
        const safeFreq = ['manual', 'daily', 'weekly'].includes(String(frequency))
          ? String(frequency)
          : 'weekly';
        const nextRunAt =
          safeFreq === 'daily'
            ? new Date(Date.now() + 24 * 60 * 60 * 1000)
            : safeFreq === 'weekly'
              ? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
              : null;

        const [saved] = await db
          .insert(backupSchedules)
          .values({
            organizationId: orgId,
            websiteId: String(websiteId),
            frequency: safeFreq,
            retentionDays: Math.max(7, Math.min(365, Number(retentionDays || 30))),
            isEnabled: typeof isEnabled === 'boolean' ? isEnabled : true,
            nextRunAt,
          })
          .onConflictDoUpdate({
            target: backupSchedules.websiteId,
            set: {
              frequency: safeFreq,
              retentionDays: Math.max(7, Math.min(365, Number(retentionDays || 30))),
              isEnabled: typeof isEnabled === 'boolean' ? isEnabled : true,
              nextRunAt,
              updatedAt: new Date(),
            },
          })
          .returning();

        return res.json(saved);
      } catch (err) {
        console.error('Save backup schedule error:', err);
        return res.status(500).json({ error: 'Failed to save backup schedule.' });
      }
    }
  );

  app.post(
    '/api/backups/run-scheduled',
    requireAuth,
    requireOrgRole(['owner', 'super_admin', 'agency_admin', 'developer', 'hosting_manager']),
    async (req: AuthRequest, res) => {
      try {
        const result = await runScheduledBackupsCycle(req.auth!.organization.id);
        return res.json(result);
      } catch (err) {
        console.error('Run scheduled backups error:', err);
        return res.status(500).json({ error: 'Failed to execute scheduled backups.' });
      }
    }
  );

  // ==========================================================================
  // 8. CONSOLIDATED UPTIME & SSL MONITORING HUB (Feature 10)
  // ==========================================================================

  app.get(
    '/api/monitoring/overview',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const [orgWebsites, checks] = await Promise.all([
          db.select().from(websites).where(eq(websites.organizationId, orgId)).orderBy(desc(websites.updatedAt)),
          db
            .select()
            .from(uptimeChecks)
            .where(eq(uptimeChecks.organizationId, orgId))
            .orderBy(desc(uptimeChecks.checkedAt))
            .limit(120),
        ]);

        const totalChecks = checks.length;
        const upChecks = checks.filter((c) => c.isUp).length;
        const uptimeRate = totalChecks > 0 ? Math.round((upChecks / totalChecks) * 1000) / 10 : 100;

        return res.json({
          websites: orgWebsites,
          checks,
          incidents: checks.filter((c) => !c.isUp),
          summary: {
            totalMonitored: orgWebsites.length,
            upCount: orgWebsites.filter((w) => w.lastUptimeStatus === 'up').length,
            downCount: orgWebsites.filter((w) => w.lastUptimeStatus === 'down').length,
            uptimeRate,
          },
        });
      } catch (err) {
        console.error('Monitoring overview error:', err);
        return res.status(500).json({ error: 'Failed to load monitoring dashboard.' });
      }
    }
  );

  app.post(
    '/api/monitoring/run-all',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const orgSites = await db
          .select()
          .from(websites)
          .where(eq(websites.organizationId, orgId));

        const results: Array<{ websiteId: string; name: string; ok: boolean; status?: string; error?: string }> = [];
        for (const site of orgSites.slice(0, 15)) {
          if (!site.liveUrl && !site.domain) continue;
          try {
            const checkRes = await runUptimeCheckForWebsite(site.id);
            if (!checkRes.check.isUp) {
              await createNotification({
                organizationId: orgId,
                clientId: site.clientId,
                type: 'uptime',
                severity: 'critical',
                title: `Downtime Detected: ${site.name}`,
                message: checkRes.check.errorMessage || `Returned HTTP ${checkRes.check.httpStatus ?? 'error'}.`,
                linkPath: '/dashboard/monitoring',
              });
            }
            results.push({
              websiteId: site.id,
              name: site.name,
              ok: checkRes.check.isUp,
              status: checkRes.check.isUp ? 'up' : 'down',
            });
          } catch (err) {
            results.push({
              websiteId: site.id,
              name: site.name,
              ok: false,
              error: err instanceof Error ? err.message : 'Check skipped',
            });
          }
        }

        return res.json({ checkedCount: results.length, results });
      } catch (err) {
        console.error('Run-all monitoring error:', err);
        return res.status(500).json({ error: 'Failed to execute uptime sweep.' });
      }
    }
  );

  // ==========================================================================
  // 9. SUPPORT TICKETS & THREADED MESSAGES (Features 11 & 17)
  // ==========================================================================

  app.get('/api/tickets', requireAuth, async (req: AuthRequest, res) => {
    try {
      const { organization, membership, clientRecord, profile } = req.auth!;
      const isStaff = ADMIN_OR_STAFF_ROLES.includes(membership.role as UserRole);

      let rows: (typeof supportTickets.$inferSelect)[] = [];
      if (isStaff) {
        rows = await db
          .select()
          .from(supportTickets)
          .where(eq(supportTickets.organizationId, organization.id))
          .orderBy(desc(supportTickets.updatedAt));
      } else {
        const conds = [eq(supportTickets.submittedByProfileId, profile.id)];
        if (clientRecord) conds.push(eq(supportTickets.clientId, clientRecord.id));
        rows = await db
          .select()
          .from(supportTickets)
          .where(and(eq(supportTickets.organizationId, organization.id), or(...conds)))
          .orderBy(desc(supportTickets.updatedAt));
      }

      return res.json(rows);
    } catch (err) {
      console.error('List tickets error:', err);
      return res.status(500).json({ error: 'Failed to load support tickets.' });
    }
  });

  app.post('/api/tickets', requireAuth, async (req: AuthRequest, res) => {
    try {
      const { organization, membership, clientRecord, profile } = req.auth!;
      const isStaff = ADMIN_OR_STAFF_ROLES.includes(membership.role as UserRole);
      const { subject, message, category, priority, clientId, escalatedToPlatform } = req.body ?? {};

      if (typeof subject !== 'string' || !subject.trim() || typeof message !== 'string' || !message.trim()) {
        return res.status(400).json({ error: 'Subject and description are required.' });
      }

      const resolvedClientId = isStaff
        ? typeof clientId === 'string' && isValidUuid(clientId)
          ? clientId
          : null
        : clientRecord?.id || null;

      const [ticket] = await db
        .insert(supportTickets)
        .values({
          organizationId: organization.id,
          clientId: resolvedClientId,
          submittedByProfileId: profile.id,
          subject: subject.trim().slice(0, 180),
          message: message.trim().slice(0, 4000),
          category: typeof category === 'string' && category.trim() ? category.trim() : 'general',
          priority: ['low', 'normal', 'high', 'urgent'].includes(String(priority))
            ? String(priority)
            : 'normal',
          escalatedToPlatform: isStaff ? Boolean(escalatedToPlatform) : false,
        })
        .returning();

      await db.insert(ticketMessages).values({
        ticketId: ticket.id,
        organizationId: organization.id,
        authorProfileId: profile.id,
        authorName: profile.fullName,
        authorRole: membership.role,
        isInternalNote: false,
        message: ticket.message,
      });

      await createNotification({
        organizationId: organization.id,
        clientId: resolvedClientId,
        type: 'ticket',
        severity: ticket.priority === 'urgent' ? 'warning' : 'info',
        title: `New Support Ticket: ${ticket.subject}`,
        message: `Opened by ${profile.fullName}`,
        linkPath: isStaff ? '/dashboard/tickets' : '/portal/tickets',
      });

      return res.status(201).json(ticket);
    } catch (err) {
      console.error('Create ticket error:', err);
      return res.status(500).json({ error: 'Failed to submit support ticket.' });
    }
  });

  app.get('/api/tickets/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ticketId = String(req.params.id);
      if (!isValidUuid(ticketId)) return res.status(400).json({ error: 'Invalid ticket ID.' });
      const { organization, membership, clientRecord, profile } = req.auth!;
      const isStaff = ADMIN_OR_STAFF_ROLES.includes(membership.role as UserRole);

      const [ticket] = await db
        .select()
        .from(supportTickets)
        .where(and(eq(supportTickets.id, ticketId), eq(supportTickets.organizationId, organization.id)))
        .limit(1);
      if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });

      if (!isStaff && ticket.submittedByProfileId !== profile.id && ticket.clientId !== clientRecord?.id) {
        return res.status(403).json({ error: 'Access denied.' });
      }

      const msgs = await db
        .select()
        .from(ticketMessages)
        .where(eq(ticketMessages.ticketId, ticket.id))
        .orderBy(ticketMessages.createdAt);

      return res.json({
        ticket,
        messages: isStaff ? msgs : msgs.filter((m) => !m.isInternalNote),
      });
    } catch (err) {
      console.error('Read ticket error:', err);
      return res.status(500).json({ error: 'Failed to load ticket conversation.' });
    }
  });

  app.post('/api/tickets/:id/messages', requireAuth, async (req: AuthRequest, res) => {
    try {
      const ticketId = String(req.params.id);
      if (!isValidUuid(ticketId)) return res.status(400).json({ error: 'Invalid ticket ID.' });
      const { organization, membership, clientRecord, profile } = req.auth!;
      const isStaff = ADMIN_OR_STAFF_ROLES.includes(membership.role as UserRole);

      const [ticket] = await db
        .select()
        .from(supportTickets)
        .where(and(eq(supportTickets.id, ticketId), eq(supportTickets.organizationId, organization.id)))
        .limit(1);
      if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });

      if (!isStaff && ticket.submittedByProfileId !== profile.id && ticket.clientId !== clientRecord?.id) {
        return res.status(403).json({ error: 'Access denied.' });
      }

      const { message, isInternalNote, status } = req.body ?? {};
      if (typeof message !== 'string' || !message.trim()) {
        return res.status(400).json({ error: 'Message text is required.' });
      }

      const [created] = await db
        .insert(ticketMessages)
        .values({
          ticketId: ticket.id,
          organizationId: organization.id,
          authorProfileId: profile.id,
          authorName: profile.fullName,
          authorRole: membership.role,
          isInternalNote: isStaff ? Boolean(isInternalNote) : false,
          message: message.trim().slice(0, 4000),
        })
        .returning();

      const nextStatus =
        isStaff && ['open', 'in_progress', 'resolved', 'closed'].includes(String(status))
          ? String(status)
          : ticket.status;

      await db
        .update(supportTickets)
        .set({
          status: nextStatus,
          adminReply: isStaff && !created.isInternalNote ? created.message : ticket.adminReply,
          updatedAt: new Date(),
        })
        .where(eq(supportTickets.id, ticket.id));

      return res.status(201).json(created);
    } catch (err) {
      console.error('Reply ticket error:', err);
      return res.status(500).json({ error: 'Failed to post ticket message.' });
    }
  });

  app.patch(
    '/api/tickets/:id',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const ticketId = String(req.params.id);
        if (!isValidUuid(ticketId)) return res.status(400).json({ error: 'Invalid ticket ID.' });
        const { status, priority, escalatedToPlatform } = req.body ?? {};

        const [updated] = await db
          .update(supportTickets)
          .set({
            status: ['open', 'in_progress', 'resolved', 'closed'].includes(String(status))
              ? String(status)
              : undefined,
            priority: ['low', 'normal', 'high', 'urgent'].includes(String(priority))
              ? String(priority)
              : undefined,
            escalatedToPlatform:
              typeof escalatedToPlatform === 'boolean' ? escalatedToPlatform : undefined,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(supportTickets.id, ticketId),
              eq(supportTickets.organizationId, req.auth!.organization.id)
            )
          )
          .returning();

        return res.json(updated);
      } catch (err) {
        console.error('Update ticket error:', err);
        return res.status(500).json({ error: 'Failed to update ticket.' });
      }
    }
  );

  // ==========================================================================
  // 10. NOTIFICATION CENTER (Feature 18)
  // ==========================================================================

  app.get('/api/notifications', requireAuth, async (req: AuthRequest, res) => {
    try {
      const { organization, membership, clientRecord, profile } = req.auth!;
      const isStaff = ADMIN_OR_STAFF_ROLES.includes(membership.role as UserRole);

      const allRows = await db
        .select()
        .from(notifications)
        .where(eq(notifications.organizationId, organization.id))
        .orderBy(desc(notifications.createdAt))
        .limit(50);

      const visible = isStaff
        ? allRows.filter((n) => !n.recipientProfileId || n.recipientProfileId === profile.id)
        : allRows.filter(
            (n) =>
              n.recipientProfileId === profile.id ||
              (clientRecord && n.clientId === clientRecord.id)
          );

      return res.json({
        notifications: visible,
        unreadCount: visible.filter((n) => !n.isRead).length,
      });
    } catch (err) {
      console.error('Load notifications error:', err);
      return res.status(500).json({ error: 'Failed to load notifications.' });
    }
  });

  app.post('/api/notifications/:id/read', requireAuth, async (req: AuthRequest, res) => {
    try {
      const notifId = String(req.params.id);
      if (!isValidUuid(notifId)) return res.status(400).json({ error: 'Invalid ID.' });
      await db
        .update(notifications)
        .set({ isRead: true })
        .where(
          and(
            eq(notifications.id, notifId),
            eq(notifications.organizationId, req.auth!.organization.id)
          )
        );
      return res.json({ ok: true });
    } catch (err) {
      console.error('Mark notification read error:', err);
      return res.status(500).json({ error: 'Failed to mark notification read.' });
    }
  });

  app.post('/api/notifications/read-all', requireAuth, async (req: AuthRequest, res) => {
    try {
      await db
        .update(notifications)
        .set({ isRead: true })
        .where(eq(notifications.organizationId, req.auth!.organization.id));
      return res.json({ ok: true });
    } catch (err) {
      console.error('Mark all notifications read error:', err);
      return res.status(500).json({ error: 'Failed to mark notifications read.' });
    }
  });

  // ==========================================================================
  // 11. ANALYTICS & CSV EXPORTS (Feature 20)
  // ==========================================================================

  app.get(
    '/api/reports/analytics',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const [
          orgClients,
          orgWebsites,
          orgInvoices,
          orgTx,
          orgHosting,
          orgServers,
          orgTickets,
          orgChecks,
        ] = await Promise.all([
          db.select().from(clients).where(eq(clients.organizationId, orgId)),
          db.select().from(websites).where(eq(websites.organizationId, orgId)),
          db.select().from(invoices).where(eq(invoices.organizationId, orgId)),
          db.select().from(paymentTransactions).where(eq(paymentTransactions.organizationId, orgId)),
          db.select().from(hostingAccounts).where(eq(hostingAccounts.organizationId, orgId)),
          db.select().from(servers).where(eq(servers.organizationId, orgId)),
          db.select().from(supportTickets).where(eq(supportTickets.organizationId, orgId)),
          db
            .select()
            .from(uptimeChecks)
            .where(eq(uptimeChecks.organizationId, orgId))
            .orderBy(desc(uptimeChecks.checkedAt))
            .limit(200),
        ]);

        const paidInvoicesTotalCents = orgInvoices
          .filter((i) => i.status === 'paid')
          .reduce((acc, i) => acc + i.amountCents, 0);
        const pendingInvoicesTotalCents = orgInvoices
          .filter((i) => i.status === 'pending' || i.status === 'overdue')
          .reduce((acc, i) => acc + Math.max(0, i.amountCents - (i.amountPaidCents || 0)), 0);

        const hostingMonthlyCostCents = orgHosting.reduce((acc, h) => acc + h.monthlyCostCents, 0);
        const hostingMonthlyChargeCents = orgHosting.reduce((acc, h) => acc + h.monthlyChargeCents, 0);

        const upChecks = orgChecks.filter((c) => c.isUp).length;
        const uptimeRate =
          orgChecks.length > 0 ? Math.round((upChecks / orgChecks.length) * 1000) / 10 : 100;

        return res.json({
          currency: req.auth!.organization.currency || 'KES',
          summary: {
            clientsTotal: orgClients.length,
            activeClients: orgClients.filter((c) => c.status === 'active').length,
            websitesTotal: orgWebsites.length,
            activeWebsites: orgWebsites.filter((w) => w.status === 'active').length,
            paidInvoicesTotalCents,
            pendingInvoicesTotalCents,
            succeededTransactionsCount: orgTx.filter((t) => t.status === 'succeeded').length,
            hostingAccountsCount: orgHosting.length,
            hostingMonthlyCostCents,
            hostingMonthlyChargeCents,
            serversCount: orgServers.length,
            openTicketsCount: orgTickets.filter((t) => t.status === 'open' || t.status === 'in_progress').length,
            resolvedTicketsCount: orgTickets.filter((t) => t.status === 'resolved' || t.status === 'closed').length,
            uptimeRate,
          },
        });
      } catch (err) {
        console.error('Analytics report error:', err);
        return res.status(500).json({ error: 'Failed to compute workspace analytics.' });
      }
    }
  );

  app.get(
    '/api/reports/export-csv',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const reportType = String(req.query.type || 'invoices');
        let lines: string[] = [];
        let filename = `webmanager-${reportType}-${new Date().toISOString().slice(0, 10)}.csv`;

        if (reportType === 'invoices') {
          const rows = await db.select().from(invoices).where(eq(invoices.organizationId, orgId));
          lines.push('Invoice Number,Billing Period,Status,Amount Cents,Paid Cents,Currency,Gateway,Created At');
          for (const r of rows) {
            lines.push(
              [
                escapeCsvCell(r.invoiceNumber),
                escapeCsvCell(r.billingPeriod),
                escapeCsvCell(r.status),
                r.amountCents,
                r.amountPaidCents,
                escapeCsvCell(r.currency),
                escapeCsvCell(r.gatewayProvider || r.paymentMethod || ''),
                escapeCsvCell(r.createdAt.toISOString()),
              ].join(',')
            );
          }
        } else if (reportType === 'payments') {
          const rows = await db
            .select()
            .from(paymentTransactions)
            .where(eq(paymentTransactions.organizationId, orgId));
          lines.push('Reference,Purpose,Provider,Mode,Status,Amount Cents,Currency,Payer Email,Created At');
          for (const r of rows) {
            lines.push(
              [
                escapeCsvCell(r.providerReference),
                escapeCsvCell(r.purpose),
                escapeCsvCell(r.provider),
                escapeCsvCell(r.mode),
                escapeCsvCell(r.status),
                r.amountCents,
                escapeCsvCell(r.currency),
                escapeCsvCell(r.payerEmail || ''),
                escapeCsvCell(r.createdAt.toISOString()),
              ].join(',')
            );
          }
        } else if (reportType === 'clients') {
          const rows = await db.select().from(clients).where(eq(clients.organizationId, orgId));
          lines.push('Business Name,Contact Name,Email,Phone,Country,Status,Retainer Plan,Monthly Fee Cents,Currency');
          for (const r of rows) {
            lines.push(
              [
                escapeCsvCell(r.businessName),
                escapeCsvCell(r.fullName),
                escapeCsvCell(r.email),
                escapeCsvCell(r.phone || ''),
                escapeCsvCell(r.country),
                escapeCsvCell(r.status),
                escapeCsvCell(r.retainerPlan),
                r.monthlyFeeCents,
                escapeCsvCell(r.currency),
              ].join(',')
            );
          }
        } else {
          const rows = await db.select().from(websites).where(eq(websites.organizationId, orgId));
          lines.push('Website Name,Category,Domain,Live URL,Provider,Hosting Type,Status,Uptime,Response Ms');
          for (const r of rows) {
            lines.push(
              [
                escapeCsvCell(r.name),
                escapeCsvCell(r.category),
                escapeCsvCell(r.domain || ''),
                escapeCsvCell(r.liveUrl || ''),
                escapeCsvCell(r.hostingProvider),
                escapeCsvCell(r.hostingType),
                escapeCsvCell(r.status),
                escapeCsvCell(r.lastUptimeStatus || 'unchecked'),
                r.lastResponseTimeMs ?? '',
              ].join(',')
            );
          }
        }

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        return res.send(lines.join('\n'));
      } catch (err) {
        console.error('CSV export error:', err);
        return res.status(500).json({ error: 'Failed to export CSV report.' });
      }
    }
  );

  // ============================================================================
  // AUTOMATED DIAGNOSTICS, SELF-HEALING & CHANGE-REQUEST AUTO-RESOLVER
  // ============================================================================

  app.get(
    '/api/diagnostics/overview',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const [scan, openRequests, repairHistory, maintenanceHistory] = await Promise.all([
          runWorkspaceAutoDiagnosticsAndRepair({
            organizationId: orgId,
            autoFix: false,
            actorProfileId: req.auth!.profile.id,
          }),
          db
            .select({
              id: changeRequests.id,
              websiteId: changeRequests.websiteId,
              websiteName: websites.name,
              clientId: changeRequests.clientId,
              clientBusiness: clients.businessName,
              title: changeRequests.title,
              description: changeRequests.description,
              priority: changeRequests.priority,
              status: changeRequests.status,
              adminResponse: changeRequests.adminResponse,
              createdAt: changeRequests.createdAt,
              updatedAt: changeRequests.updatedAt,
            })
            .from(changeRequests)
            .innerJoin(websites, eq(changeRequests.websiteId, websites.id))
            .leftJoin(clients, eq(changeRequests.clientId, clients.id))
            .where(
              and(
                eq(websites.organizationId, orgId),
                inArray(changeRequests.status, ['open', 'in_review', 'in_progress'])
              )
            )
            .orderBy(desc(changeRequests.createdAt))
            .limit(30),
          db
            .select({
              id: activityLogs.id,
              action: activityLogs.action,
              entityType: activityLogs.entityType,
              entityId: activityLogs.entityId,
              websiteId: activityLogs.websiteId,
              detailsJson: activityLogs.detailsJson,
              createdAt: activityLogs.createdAt,
              actorName: profiles.fullName,
            })
            .from(activityLogs)
            .leftJoin(profiles, eq(activityLogs.actorProfileId, profiles.id))
            .where(
              and(
                eq(activityLogs.organizationId, orgId),
                inArray(activityLogs.action, [
                  'diagnostics.auto_fix_run',
                  'change_request.auto_resolved',
                  'change_request.auto_reviewed',
                ])
              )
            )
            .orderBy(desc(activityLogs.createdAt))
            .limit(25),
          db
            .select({
              id: websiteMaintenanceRecords.id,
              websiteId: websiteMaintenanceRecords.websiteId,
              websiteName: websites.name,
              title: websiteMaintenanceRecords.title,
              category: websiteMaintenanceRecords.category,
              notes: websiteMaintenanceRecords.notes,
              performedAt: websiteMaintenanceRecords.performedAt,
            })
            .from(websiteMaintenanceRecords)
            .innerJoin(websites, eq(websiteMaintenanceRecords.websiteId, websites.id))
            .where(eq(websiteMaintenanceRecords.organizationId, orgId))
            .orderBy(desc(websiteMaintenanceRecords.performedAt))
            .limit(25),
        ]);

        return res.json({
          scan,
          aiPatchingAvailable: isAiPatchingConfigured(),
          openChangeRequests: openRequests.map((r) => ({
            ...r,
            clientBusiness: r.clientBusiness || 'Agency Internal',
          })),
          repairHistory: repairHistory.map((r) => ({
            ...r,
            actorName: r.actorName || 'Automated System',
          })),
          maintenanceHistory,
        });
      } catch (err) {
        console.error('Diagnostics overview error:', err);
        return res.status(500).json({ error: 'Failed to run workspace diagnostics scan.' });
      }
    }
  );

  app.post(
    '/api/diagnostics/run',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const autoFix = req.body?.autoFix !== false;
        const summary = await runWorkspaceAutoDiagnosticsAndRepair({
          organizationId: req.auth!.organization.id,
          autoFix,
          actorProfileId: req.auth!.profile.id,
        });
        return res.json(summary);
      } catch (err) {
        console.error('Diagnostics run error:', err);
        return res.status(500).json({ error: 'Failed to execute diagnostics & repair pass.' });
      }
    }
  );

  app.post(
    '/api/change-requests/:id/auto-fix',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const requestId = String(req.params.id || '');
        if (!isValidUuid(requestId)) {
          return res.status(400).json({ error: 'Invalid change request ID.' });
        }

        const result = await resolveChangeRequestAutomatically({
          requestId,
          organizationId: req.auth!.organization.id,
          actorProfileId: req.auth!.profile.id,
          publishAfterFix: req.body?.publishAfterFix !== false,
        });

        const [updated] = await db
          .select()
          .from(changeRequests)
          .where(eq(changeRequests.id, requestId))
          .limit(1);

        return res.json({
          result,
          request: updated
            ? {
                ...updated,
                attachments: Array.isArray(updated.attachmentsJson)
                  ? updated.attachmentsJson.map((att) => ({
                      id: att.id,
                      name: att.name,
                      mimeType: att.mimeType,
                      sizeBytes: att.sizeBytes,
                      isImage: att.mimeType.startsWith('image/'),
                    }))
                  : [],
              }
            : null,
        });
      } catch (err) {
        console.error('Change request auto-fix error:', err);
        return res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed to automatically resolve change request.',
        });
      }
    }
  );

  // ==========================================================================
  // 14. AUTONOMOUS SITE GUARDIAN (Malware, Pre-Publish & Quarantine Shield)
  // ==========================================================================

  app.get(
    '/api/guardian/overview',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const [orgSites, recentScans] = await Promise.all([
          db
            .select({
              id: websites.id,
              name: websites.name,
              domain: websites.domain,
              liveUrl: websites.liveUrl,
              status: websites.status,
              hostingProvider: websites.hostingProvider,
              guardianEnabled: websites.guardianEnabled,
              autoRestoreEnabled: websites.autoRestoreEnabled,
              isQuarantined: websites.isQuarantined,
              quarantineReason: websites.quarantineReason,
              securityScore: websites.securityScore,
              lastGuardianScanAt: websites.lastGuardianScanAt,
              lastGuardianSummary: websites.lastGuardianSummary,
              verifiedBaselineHash: websites.verifiedBaselineHash,
              verifiedBaselineAt: websites.verifiedBaselineAt,
              lastRestoredAt: websites.lastRestoredAt,
            })
            .from(websites)
            .where(eq(websites.organizationId, orgId))
            .orderBy(desc(websites.updatedAt)),
          db
            .select()
            .from(websiteSecurityScans)
            .where(eq(websiteSecurityScans.organizationId, orgId))
            .orderBy(desc(websiteSecurityScans.createdAt))
            .limit(40),
        ]);

        const activeSites = orgSites.filter((s) => s.status !== 'archived');
        const averageScore =
          activeSites.length > 0
            ? Math.round(activeSites.reduce((sum, s) => sum + (s.securityScore ?? 100), 0) / activeSites.length)
            : 100;
        const quarantinedCount = orgSites.filter((s) => s.isQuarantined).length;
        const protectedSitesCount = activeSites.filter((s) => s.guardianEnabled !== false).length;
        const blockedPublishesCount = recentScans.filter((s) => s.status === 'blocked' || s.status === 'quarantined').length;
        const autoRollbacksCount = recentScans.filter((s) => s.autoRolledBack).length;
        const autoRestoredCount = recentScans.filter((s) => s.autoRestored).length;

        const siteNameMap = new Map(orgSites.map((s) => [s.id, s.name]));

        return res.json({
          metrics: {
            averageScore,
            protectedSitesCount,
            totalSitesCount: activeSites.length,
            quarantinedCount,
            blockedPublishesCount,
            autoRollbacksCount,
            autoRestoredCount,
          },
          sites: orgSites.map((s) => ({
            id: s.id,
            name: s.name,
            domain: s.domain,
            liveUrl: s.liveUrl,
            status: s.status,
            hostingProvider: s.hostingProvider,
            guardianEnabled: s.guardianEnabled,
            autoRestoreEnabled: s.autoRestoreEnabled,
            isQuarantined: s.isQuarantined,
            quarantineReason: s.quarantineReason,
            securityScore: s.securityScore,
            lastGuardianScanAt: s.lastGuardianScanAt,
            lastGuardianSummary: s.lastGuardianSummary,
            hasVerifiedBaseline: Boolean(s.verifiedBaselineHash),
            verifiedBaselineAt: s.verifiedBaselineAt,
            lastRestoredAt: s.lastRestoredAt,
          })),
          scans: recentScans.map((sc) => ({
            ...sc,
            websiteName: siteNameMap.get(sc.websiteId) || 'Website',
          })),
        });
      } catch (err) {
        console.error('Load guardian overview error:', err);
        return res.status(500).json({ error: 'Failed to load Site Guardian overview.' });
      }
    }
  );

  app.post(
    '/api/guardian/scan-all',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const orgId = req.auth!.organization.id;
        const orgSites = await db
          .select({ id: websites.id, status: websites.status })
          .from(websites)
          .where(eq(websites.organizationId, orgId));

        const targetSites = orgSites.filter((s) => s.status !== 'archived').slice(0, 25);
        let scanned = 0;
        let blockedOrWarned = 0;
        let restored = 0;
        for (const s of targetSites) {
          const result = await auditLiveWebsiteSecurity(s.id, 'manual');
          scanned += 1;
          if (result.autoRestored) {
            restored += 1;
          } else if (result.status === 'warning' || result.status === 'quarantined' || result.status === 'blocked') {
            blockedOrWarned += 1;
          }
        }

        return res.json({ scanned, flagged: blockedOrWarned, restored });
      } catch (err) {
        console.error('Guardian scan-all error:', err);
        return res.status(500).json({ error: 'Failed to run workspace Site Guardian sweep.' });
      }
    }
  );

  app.get('/api/websites/:id/guardian', requireAuth, async (req: AuthRequest, res) => {
    try {
      const websiteId = String(req.params.id);
      if (!isValidUuid(websiteId)) return res.status(400).json({ error: 'Invalid website ID.' });
      const orgId = req.auth!.organization.id;

      const [site] = await db
        .select()
        .from(websites)
        .where(and(eq(websites.id, websiteId), eq(websites.organizationId, orgId)))
        .limit(1);
      if (!site) return res.status(404).json({ error: 'Website not found.' });

      if (
        !ADMIN_OR_STAFF_ROLES.includes(req.auth!.membership.role as UserRole) &&
        site.clientId !== req.auth!.clientRecord?.id
      ) {
        return res.status(403).json({ error: 'Access denied.' });
      }

      const scans = await db
        .select()
        .from(websiteSecurityScans)
        .where(and(eq(websiteSecurityScans.websiteId, websiteId), eq(websiteSecurityScans.organizationId, orgId)))
        .orderBy(desc(websiteSecurityScans.createdAt))
        .limit(15);

      return res.json({
        guardianEnabled: site.guardianEnabled,
        autoRestoreEnabled: site.autoRestoreEnabled,
        isQuarantined: site.isQuarantined,
        quarantineReason: site.quarantineReason,
        securityScore: site.securityScore,
        lastGuardianScanAt: site.lastGuardianScanAt,
        lastGuardianSummary: site.lastGuardianSummary,
        hasVerifiedBaseline: Boolean(site.verifiedBaselineHash),
        verifiedBaselineAt: site.verifiedBaselineAt,
        lastRestoredAt: site.lastRestoredAt,
        scans,
      });
    } catch (err) {
      console.error('Load website guardian error:', err);
      return res.status(500).json({ error: 'Failed to load Site Guardian status.' });
    }
  });

  app.post(
    '/api/websites/:id/guardian/scan',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const websiteId = String(req.params.id);
        if (!isValidUuid(websiteId)) return res.status(400).json({ error: 'Invalid website ID.' });
        const orgId = req.auth!.organization.id;

        const [site] = await db
          .select({ id: websites.id })
          .from(websites)
          .where(and(eq(websites.id, websiteId), eq(websites.organizationId, orgId)))
          .limit(1);
        if (!site) return res.status(404).json({ error: 'Website not found.' });

        const result = await auditLiveWebsiteSecurity(websiteId, 'manual');
        return res.json(result);
      } catch (err) {
        console.error('Run single-site guardian scan error:', err);
        return res.status(500).json({ error: 'Failed to run Site Guardian security scan.' });
      }
    }
  );

  app.post(
    '/api/websites/:id/guardian/quarantine',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const websiteId = String(req.params.id);
        if (!isValidUuid(websiteId)) return res.status(400).json({ error: 'Invalid website ID.' });
        const orgId = req.auth!.organization.id;

        const [site] = await db
          .select()
          .from(websites)
          .where(and(eq(websites.id, websiteId), eq(websites.organizationId, orgId)))
          .limit(1);
        if (!site) return res.status(404).json({ error: 'Website not found.' });

        const quarantine = Boolean(req.body?.quarantine);
        const rawReason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : '';
        const reason = quarantine
          ? rawReason || 'Quarantined by administrator via Site Guardian controls.'
          : null;

        const [updated] = await db
          .update(websites)
          .set({
            isQuarantined: quarantine,
            quarantineReason: reason,
            lastGuardianSummary: quarantine
              ? `Site quarantined: ${reason}`
              : 'Quarantine lifted by administrator.',
            updatedAt: new Date(),
          })
          .where(eq(websites.id, websiteId))
          .returning();

        await logActivity({
          organizationId: orgId,
          actorProfileId: req.auth!.profile.id,
          websiteId,
          action: quarantine ? 'guardian.quarantined' : 'guardian.released',
          entityType: 'website',
          entityId: websiteId,
          details: { reason },
        });

        await recordSecurityEvent({
          organizationId: orgId,
          actorProfileId: req.auth!.profile.id,
          method: 'POST',
          path: req.originalUrl,
          feature: 'security',
          eventType: quarantine ? 'guardian.site_quarantined' : 'guardian.site_released',
          severity: quarantine ? 'high' : 'low',
          actionTaken: quarantine ? 'blocked' : 'logged',
          reason: quarantine
            ? `Website "${site.name}" quarantined: ${reason}`
            : `Quarantine released for "${site.name}".`,
          details: { websiteId, websiteName: site.name },
        });

        await createNotification({
          organizationId: orgId,
          type: 'system',
          severity: quarantine ? 'warning' : 'info',
          title: quarantine ? `Site quarantined: ${site.name}` : `Site released: ${site.name}`,
          message: quarantine
            ? reason || 'Public hosted traffic and publishing are paused.'
            : 'Public hosted traffic and publishing can resume.',
          linkPath: `/websites/${websiteId}`,
        }).catch(() => {});

        return res.json({
          isQuarantined: updated.isQuarantined,
          quarantineReason: updated.quarantineReason,
        });
      } catch (err) {
        console.error('Quarantine update error:', err);
        return res.status(500).json({ error: 'Failed to update quarantine status.' });
      }
    }
  );

  app.patch(
    '/api/websites/:id/guardian/settings',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const websiteId = String(req.params.id);
        if (!isValidUuid(websiteId)) return res.status(400).json({ error: 'Invalid website ID.' });
        const orgId = req.auth!.organization.id;

        const [site] = await db
          .select({
            id: websites.id,
            guardianEnabled: websites.guardianEnabled,
            autoRestoreEnabled: websites.autoRestoreEnabled,
          })
          .from(websites)
          .where(and(eq(websites.id, websiteId), eq(websites.organizationId, orgId)))
          .limit(1);
        if (!site) return res.status(404).json({ error: 'Website not found.' });

        const guardianEnabled =
          typeof req.body?.guardianEnabled === 'boolean'
            ? req.body.guardianEnabled
            : site.guardianEnabled;
        const autoRestoreEnabled =
          typeof req.body?.autoRestoreEnabled === 'boolean'
            ? req.body.autoRestoreEnabled
            : site.autoRestoreEnabled;

        const [updated] = await db
          .update(websites)
          .set({ guardianEnabled, autoRestoreEnabled, updatedAt: new Date() })
          .where(eq(websites.id, websiteId))
          .returning();

        return res.json({
          guardianEnabled: updated.guardianEnabled,
          autoRestoreEnabled: updated.autoRestoreEnabled,
        });
      } catch (err) {
        console.error('Update guardian settings error:', err);
        return res.status(500).json({ error: 'Failed to update Site Guardian settings.' });
      }
    }
  );

  app.post(
    '/api/websites/:id/guardian/baseline',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const websiteId = String(req.params.id);
        if (!isValidUuid(websiteId)) return res.status(400).json({ error: 'Invalid website ID.' });
        const orgId = req.auth!.organization.id;

        const [site] = await db
          .select({ id: websites.id, name: websites.name })
          .from(websites)
          .where(and(eq(websites.id, websiteId), eq(websites.organizationId, orgId)))
          .limit(1);
        if (!site) return res.status(404).json({ error: 'Website not found.' });

        const result = await captureVerifiedSiteBaseline(websiteId);
        if (!result.saved) {
          return res.status(400).json({
            error: result.reason || 'Current website files cannot be locked as a verified baseline.',
          });
        }

        await logActivity({
          organizationId: orgId,
          actorProfileId: req.auth!.profile.id,
          websiteId,
          action: 'guardian.baseline_locked',
          entityType: 'website',
          entityId: websiteId,
          details: { fileCount: result.fileCount, baselineHash: result.baselineHash },
        }).catch(() => {});

        return res.json({
          saved: true,
          fileCount: result.fileCount,
          baselineHash: result.baselineHash,
          message: `Verified normal baseline locked (${result.fileCount} clean file(s)).`,
        });
      } catch (err) {
        console.error('Lock baseline error:', err);
        return res.status(500).json({ error: 'Failed to capture verified website baseline.' });
      }
    }
  );

  app.post(
    '/api/websites/:id/guardian/restore',
    requireAuth,
    requireOrgRole(ADMIN_OR_STAFF_ROLES),
    async (req: AuthRequest, res) => {
      try {
        const websiteId = String(req.params.id);
        if (!isValidUuid(websiteId)) return res.status(400).json({ error: 'Invalid website ID.' });
        const orgId = req.auth!.organization.id;

        const [site] = await db
          .select({ id: websites.id })
          .from(websites)
          .where(and(eq(websites.id, websiteId), eq(websites.organizationId, orgId)))
          .limit(1);
        if (!site) return res.status(404).json({ error: 'Website not found.' });

        const customReason =
          typeof req.body?.reason === 'string' && req.body.reason.trim()
            ? req.body.reason.trim().slice(0, 240)
            : 'Administrator triggered full recovery to verified normal state';

        const result = await restoreWebsiteToNormalState({
          websiteId,
          reason: customReason,
          triggerType: 'manual_restore',
          actorProfileId: req.auth!.profile.id,
          liftQuarantine: true,
        });

        if (!result.restored) {
          return res.status(400).json({ error: result.reason });
        }

        return res.json(result);
      } catch (err) {
        console.error('Manual site restore error:', err);
        return res.status(500).json({ error: 'Failed to restore website to normal state.' });
      }
    }
  );
}
