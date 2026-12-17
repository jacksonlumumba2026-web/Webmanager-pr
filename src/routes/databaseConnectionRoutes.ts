import type { Express } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { websiteDatabases, websiteSecrets } from '../db/schema.ts';
import { decryptSecret, encryptSecret } from '../lib/crypto.ts';
import {
  type AuthRequest,
  isAdminRole,
  isWorkspaceMemberRole,
  requireAuth,
  requireOrgRole,
  verifyWebsiteAccess,
} from '../middleware/auth.ts';
import { logActivity } from '../services/audit.ts';
import {
  buildEnvEntriesForDatabase,
  DATABASE_PROVIDERS,
  extractDatabaseSummary,
  formatDatabaseEnvSnippet,
  isValidDatabaseProvider,
  PROVIDER_META_MAP,
  sanitizeDatabaseConfig,
  testWebsiteDatabaseConnection,
  validateDatabaseConfig,
  type WebsiteDatabaseEnvironment,
} from '../services/databaseConnections.ts';
import { maskSecretValue } from '../services/secretProtection.ts';
import {
  isValidUuid,
  recordSsrfAttempt,
  sensitiveActionRateLimitMiddleware,
} from '../services/security.ts';

function normalizeEnvironment(raw: unknown): WebsiteDatabaseEnvironment {
  if (raw === 'staging' || raw === 'development') return raw;
  return 'production';
}

function serializeDatabaseRow(row: typeof websiteDatabases.$inferSelect) {
  return {
    id: row.id,
    organizationId: row.organizationId,
    websiteId: row.websiteId,
    provider: row.provider,
    label: row.label,
    environment: row.environment,
    hostOrUrl: row.hostOrUrl,
    databaseName: row.databaseName,
    maskedPreview: row.maskedPreview,
    envKeys: Object.keys(row.envMappingsJson || {}),
    status: row.status,
    lastError: row.lastError,
    lastLatencyMs: row.lastLatencyMs,
    lastServerInfo: row.lastServerInfo,
    lastTestedAt: row.lastTestedAt ? row.lastTestedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function syncDatabaseEnvToSecretsVault(params: {
  organizationId: string;
  websiteId: string;
  actorProfileId: string;
  provider: string;
  label: string;
  entries: Array<{ keyName: string; value: string; description: string }>;
}): Promise<string[]> {
  const syncedKeys: string[] = [];
  for (const entry of params.entries) {
    await db
      .insert(websiteSecrets)
      .values({
        websiteId: params.websiteId,
        organizationId: params.organizationId,
        keyName: entry.keyName,
        category: 'database',
        encryptedValue: encryptSecret(entry.value),
        maskedPreview: maskSecretValue(entry.value),
        description: `${params.label}: ${entry.description}`,
        sourcePath: `database:${params.provider}`,
        createdByProfileId: params.actorProfileId,
      })
      .onConflictDoUpdate({
        target: [websiteSecrets.websiteId, websiteSecrets.keyName],
        set: {
          category: 'database',
          encryptedValue: encryptSecret(entry.value),
          maskedPreview: maskSecretValue(entry.value),
          description: `${params.label}: ${entry.description}`,
          sourcePath: `database:${params.provider}`,
          updatedAt: new Date(),
        },
      });
    syncedKeys.push(entry.keyName);
  }
  return syncedKeys;
}

export function registerDatabaseConnectionRoutes(app: Express) {
  app.get('/api/websites/:id/databases', requireAuth, async (req: AuthRequest, res) => {
    try {
      const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
      if (!access) return res.status(404).json({ error: 'Website not found' });

      const role = req.auth!.membership.role;
      const canManage = isAdminRole(role) || isWorkspaceMemberRole(role) || access.canEditFiles;
      const canReveal = isAdminRole(role);

      const rows = await db
        .select()
        .from(websiteDatabases)
        .where(
          and(
            eq(websiteDatabases.websiteId, access.website.id),
            eq(websiteDatabases.organizationId, req.auth!.organization.id)
          )
        )
        .orderBy(desc(websiteDatabases.createdAt));

      return res.json({
        providers: DATABASE_PROVIDERS,
        canManage,
        canReveal,
        databases: rows.map(serializeDatabaseRow),
      });
    } catch (error) {
      console.error('Error loading website databases:', error);
      return res.status(500).json({ error: 'Failed to load website database connections.' });
    }
  });

  app.post(
    '/api/websites/:id/databases',
    sensitiveActionRateLimitMiddleware,
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
        if (!access) return res.status(404).json({ error: 'Website not found' });

        const role = req.auth!.membership.role;
        const canManage = isAdminRole(role) || isWorkspaceMemberRole(role) || access.canEditFiles;
        if (!canManage) {
          return res.status(403).json({ error: 'Insufficient permissions to add database connections.' });
        }

        const providerRaw = req.body?.provider;
        if (!isValidDatabaseProvider(providerRaw)) {
          return res.status(400).json({ error: 'Unsupported database provider selected.' });
        }

        const meta = PROVIDER_META_MAP.get(providerRaw)!;
        const label =
          typeof req.body?.label === 'string' && req.body.label.trim()
            ? req.body.label.trim().slice(0, 120)
            : `${meta.name} (${normalizeEnvironment(req.body?.environment)})`;
        const environment = normalizeEnvironment(req.body?.environment);
        const rawConfig =
          req.body?.config && typeof req.body.config === 'object'
            ? (req.body.config as Record<string, unknown>)
            : {};

        const cleanConfig = sanitizeDatabaseConfig(providerRaw, rawConfig);
        const validationError = validateDatabaseConfig(providerRaw, cleanConfig);
        if (validationError) {
          return res.status(400).json({ error: validationError });
        }

        const summary = extractDatabaseSummary(providerRaw, cleanConfig);
        const envEntries = buildEnvEntriesForDatabase(providerRaw, cleanConfig);
        const envMappings: Record<string, string> = {};
        for (const e of envEntries) {
          envMappings[e.keyName] = maskSecretValue(e.value);
        }

        const testOnSave = req.body?.testConnection !== false;
        const testResult = testOnSave
          ? await testWebsiteDatabaseConnection(providerRaw, cleanConfig)
          : null;

        if (
          testResult &&
          !testResult.connected &&
          testResult.errorMessage &&
          /Private or (?:internal|reserved)|non-public IP/i.test(testResult.errorMessage)
        ) {
          await recordSsrfAttempt({
            req,
            organizationId: req.auth!.organization.id,
            actorProfileId: req.auth!.profile.id,
            targetUrl: summary.hostOrUrl,
            reason: testResult.errorMessage,
          });
        }

        const [created] = await db
          .insert(websiteDatabases)
          .values({
            organizationId: req.auth!.organization.id,
            websiteId: access.website.id,
            provider: providerRaw,
            label,
            environment,
            hostOrUrl: summary.hostOrUrl,
            databaseName: summary.databaseName,
            encryptedConfigJson: encryptSecret(JSON.stringify(cleanConfig)),
            maskedPreview: summary.maskedPreview,
            envMappingsJson: envMappings,
            status: testResult ? testResult.status : 'untested',
            lastError: testResult?.errorMessage ?? null,
            lastLatencyMs: testResult ? testResult.latencyMs : null,
            lastServerInfo: testResult?.serverInfo ?? null,
            lastTestedAt: testResult ? new Date() : null,
            createdByProfileId: req.auth!.profile.id,
          })
          .returning();

        let syncedSecretKeys: string[] = [];
        if (req.body?.syncToSecrets === true && envEntries.length > 0) {
          syncedSecretKeys = await syncDatabaseEnvToSecretsVault({
            organizationId: req.auth!.organization.id,
            websiteId: access.website.id,
            actorProfileId: req.auth!.profile.id,
            provider: providerRaw,
            label,
            entries: envEntries,
          });
        }

        await logActivity({
          organizationId: req.auth!.organization.id,
          actorProfileId: req.auth!.profile.id,
          clientId: access.website.clientId,
          websiteId: access.website.id,
          action: 'website.database_connected',
          entityType: 'website_database',
          entityId: created.id,
          details: {
            provider: created.provider,
            environment: created.environment,
            hostOrUrl: created.hostOrUrl,
            status: created.status,
            syncedSecretKeys,
          },
        });

        return res.status(201).json({
          database: serializeDatabaseRow(created),
          syncedSecretKeys,
        });
      } catch (error) {
        console.error('Error creating website database connection:', error);
        return res.status(500).json({ error: 'Failed to save database connection.' });
      }
    }
  );

  app.patch(
    '/api/websites/:id/databases/:dbId',
    sensitiveActionRateLimitMiddleware,
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
        if (!access) return res.status(404).json({ error: 'Website not found' });

        const role = req.auth!.membership.role;
        const canManage = isAdminRole(role) || isWorkspaceMemberRole(role) || access.canEditFiles;
        if (!canManage) {
          return res.status(403).json({ error: 'Insufficient permissions to update database connections.' });
        }

        const dbId = String(req.params.dbId);
        if (!isValidUuid(dbId)) return res.status(400).json({ error: 'Invalid database connection ID.' });

        const [existing] = await db
          .select()
          .from(websiteDatabases)
          .where(
            and(
              eq(websiteDatabases.id, dbId),
              eq(websiteDatabases.websiteId, access.website.id),
              eq(websiteDatabases.organizationId, req.auth!.organization.id)
            )
          )
          .limit(1);

        if (!existing) return res.status(404).json({ error: 'Database connection not found.' });
        if (!isValidDatabaseProvider(existing.provider)) {
          return res.status(400).json({ error: 'Unsupported stored database provider.' });
        }

        const provider = existing.provider;
        const meta = PROVIDER_META_MAP.get(provider)!;
        const prevConfig = JSON.parse(decryptSecret(existing.encryptedConfigJson)) as Record<string, string>;
        const incomingRaw =
          req.body?.config && typeof req.body.config === 'object'
            ? (req.body.config as Record<string, unknown>)
            : {};

        // Merge: retain existing secret fields when omitted/blank, replace or clear non-secret fields
        const mergedConfig: Record<string, string> = {};
        for (const field of meta.fields) {
          const val = incomingRaw[field.key];
          if (typeof val === 'string') {
            const trimmed = val.trim();
            if (trimmed) {
              mergedConfig[field.key] = trimmed.slice(0, 32768);
            } else if (field.secret && prevConfig[field.key]) {
              mergedConfig[field.key] = prevConfig[field.key];
            }
          } else if (prevConfig[field.key]) {
            mergedConfig[field.key] = prevConfig[field.key];
          }
        }

        const validationError = validateDatabaseConfig(provider, mergedConfig);
        if (validationError) {
          return res.status(400).json({ error: validationError });
        }

        const nextLabel =
          typeof req.body?.label === 'string' && req.body.label.trim()
            ? req.body.label.trim().slice(0, 120)
            : existing.label;
        const nextEnv = req.body?.environment
          ? normalizeEnvironment(req.body.environment)
          : normalizeEnvironment(existing.environment);

        const summary = extractDatabaseSummary(provider, mergedConfig);
        const envEntries = buildEnvEntriesForDatabase(provider, mergedConfig);
        const envMappings: Record<string, string> = {};
        for (const e of envEntries) {
          envMappings[e.keyName] = maskSecretValue(e.value);
        }

        const testOnSave = req.body?.testConnection !== false;
        const testResult = testOnSave
          ? await testWebsiteDatabaseConnection(provider, mergedConfig)
          : null;

        if (
          testResult &&
          !testResult.connected &&
          testResult.errorMessage &&
          /Private or (?:internal|reserved)|non-public IP/i.test(testResult.errorMessage)
        ) {
          await recordSsrfAttempt({
            req,
            organizationId: req.auth!.organization.id,
            actorProfileId: req.auth!.profile.id,
            targetUrl: summary.hostOrUrl,
            reason: testResult.errorMessage,
          });
        }

        const [updated] = await db
          .update(websiteDatabases)
          .set({
            label: nextLabel,
            environment: nextEnv,
            hostOrUrl: summary.hostOrUrl,
            databaseName: summary.databaseName,
            encryptedConfigJson: encryptSecret(JSON.stringify(mergedConfig)),
            maskedPreview: summary.maskedPreview,
            envMappingsJson: envMappings,
            ...(testResult
              ? {
                  status: testResult.status,
                  lastError: testResult.errorMessage,
                  lastLatencyMs: testResult.latencyMs,
                  lastServerInfo: testResult.serverInfo,
                  lastTestedAt: new Date(),
                }
              : {}),
            updatedAt: new Date(),
          })
          .where(eq(websiteDatabases.id, existing.id))
          .returning();

        let syncedSecretKeys: string[] = [];
        if (req.body?.syncToSecrets === true && envEntries.length > 0) {
          syncedSecretKeys = await syncDatabaseEnvToSecretsVault({
            organizationId: req.auth!.organization.id,
            websiteId: access.website.id,
            actorProfileId: req.auth!.profile.id,
            provider,
            label: nextLabel,
            entries: envEntries,
          });
        }

        await logActivity({
          organizationId: req.auth!.organization.id,
          actorProfileId: req.auth!.profile.id,
          clientId: access.website.clientId,
          websiteId: access.website.id,
          action: 'website.database_updated',
          entityType: 'website_database',
          entityId: updated.id,
          details: {
            provider: updated.provider,
            environment: updated.environment,
            status: updated.status,
            syncedSecretKeys,
          },
        });

        return res.json({
          database: serializeDatabaseRow(updated),
          syncedSecretKeys,
        });
      } catch (error) {
        console.error('Error updating website database connection:', error);
        return res.status(500).json({ error: 'Failed to update database connection.' });
      }
    }
  );

  app.post(
    '/api/websites/:id/databases/:dbId/test',
    sensitiveActionRateLimitMiddleware,
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
        if (!access) return res.status(404).json({ error: 'Website not found' });

        const dbId = String(req.params.dbId);
        if (!isValidUuid(dbId)) return res.status(400).json({ error: 'Invalid database connection ID.' });

        const [row] = await db
          .select()
          .from(websiteDatabases)
          .where(
            and(
              eq(websiteDatabases.id, dbId),
              eq(websiteDatabases.websiteId, access.website.id),
              eq(websiteDatabases.organizationId, req.auth!.organization.id)
            )
          )
          .limit(1);

        if (!row) return res.status(404).json({ error: 'Database connection not found.' });
        if (!isValidDatabaseProvider(row.provider)) {
          return res.status(400).json({ error: 'Unsupported stored database provider.' });
        }

        const config = JSON.parse(decryptSecret(row.encryptedConfigJson)) as Record<string, string>;
        const result = await testWebsiteDatabaseConnection(row.provider, config);

        if (
          !result.connected &&
          result.errorMessage &&
          /Private or (?:internal|reserved)|non-public IP/i.test(result.errorMessage)
        ) {
          await recordSsrfAttempt({
            req,
            organizationId: req.auth!.organization.id,
            actorProfileId: req.auth!.profile.id,
            targetUrl: row.hostOrUrl,
            reason: result.errorMessage,
          });
        }

        const [updated] = await db
          .update(websiteDatabases)
          .set({
            status: result.status,
            lastError: result.errorMessage,
            lastLatencyMs: result.latencyMs,
            lastServerInfo: result.serverInfo,
            lastTestedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(websiteDatabases.id, row.id))
          .returning();

        return res.json({
          database: serializeDatabaseRow(updated),
          test: result,
        });
      } catch (error) {
        console.error('Error testing database connection:', error);
        return res.status(500).json({ error: 'Failed to test database connection.' });
      }
    }
  );

  app.post(
    '/api/websites/:id/databases/:dbId/sync-secrets',
    sensitiveActionRateLimitMiddleware,
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
        if (!access) return res.status(404).json({ error: 'Website not found' });

        const role = req.auth!.membership.role;
        const canManage = isAdminRole(role) || isWorkspaceMemberRole(role) || access.canEditFiles;
        if (!canManage) {
          return res.status(403).json({ error: 'Insufficient permissions to sync secrets.' });
        }

        const dbId = String(req.params.dbId);
        if (!isValidUuid(dbId)) return res.status(400).json({ error: 'Invalid database connection ID.' });

        const [row] = await db
          .select()
          .from(websiteDatabases)
          .where(
            and(
              eq(websiteDatabases.id, dbId),
              eq(websiteDatabases.websiteId, access.website.id),
              eq(websiteDatabases.organizationId, req.auth!.organization.id)
            )
          )
          .limit(1);

        if (!row) return res.status(404).json({ error: 'Database connection not found.' });
        if (!isValidDatabaseProvider(row.provider)) {
          return res.status(400).json({ error: 'Unsupported stored database provider.' });
        }

        const config = JSON.parse(decryptSecret(row.encryptedConfigJson)) as Record<string, string>;
        const entries = buildEnvEntriesForDatabase(row.provider, config);
        if (entries.length === 0) {
          return res.status(400).json({ error: 'No environment keys could be generated from this connection.' });
        }

        const syncedKeys = await syncDatabaseEnvToSecretsVault({
          organizationId: req.auth!.organization.id,
          websiteId: access.website.id,
          actorProfileId: req.auth!.profile.id,
          provider: row.provider,
          label: row.label,
          entries,
        });

        await logActivity({
          organizationId: req.auth!.organization.id,
          actorProfileId: req.auth!.profile.id,
          clientId: access.website.clientId,
          websiteId: access.website.id,
          action: 'website.database_secrets_synced',
          entityType: 'website_database',
          entityId: row.id,
          details: { provider: row.provider, syncedKeys },
        });

        return res.json({ ok: true, syncedKeys });
      } catch (error) {
        console.error('Error syncing database credentials to secrets:', error);
        return res.status(500).json({ error: 'Failed to sync credentials into Secrets Vault.' });
      }
    }
  );

  app.post(
    '/api/websites/:id/databases/:dbId/reveal',
    sensitiveActionRateLimitMiddleware,
    requireAuth,
    requireOrgRole(['super_admin', 'agency_admin']),
    async (req: AuthRequest, res) => {
      try {
        const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
        if (!access) return res.status(404).json({ error: 'Website not found' });

        const dbId = String(req.params.dbId);
        if (!isValidUuid(dbId)) return res.status(400).json({ error: 'Invalid database connection ID.' });

        const [row] = await db
          .select()
          .from(websiteDatabases)
          .where(
            and(
              eq(websiteDatabases.id, dbId),
              eq(websiteDatabases.websiteId, access.website.id),
              eq(websiteDatabases.organizationId, req.auth!.organization.id)
            )
          )
          .limit(1);

        if (!row) return res.status(404).json({ error: 'Database connection not found.' });
        if (!isValidDatabaseProvider(row.provider)) {
          return res.status(400).json({ error: 'Unsupported stored database provider.' });
        }

        const config = JSON.parse(decryptSecret(row.encryptedConfigJson)) as Record<string, string>;
        const envSnippet = formatDatabaseEnvSnippet(row.provider, config);

        await logActivity({
          organizationId: req.auth!.organization.id,
          actorProfileId: req.auth!.profile.id,
          clientId: access.website.clientId,
          websiteId: access.website.id,
          action: 'website.database_credentials_revealed',
          entityType: 'website_database',
          entityId: row.id,
          details: { provider: row.provider, label: row.label },
        });

        return res.json({
          id: row.id,
          provider: row.provider,
          config,
          envSnippet,
        });
      } catch (error) {
        console.error('Error revealing database credentials:', error);
        return res.status(500).json({ error: 'Failed to decrypt database credentials.' });
      }
    }
  );

  app.delete(
    '/api/websites/:id/databases/:dbId',
    sensitiveActionRateLimitMiddleware,
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        const access = await verifyWebsiteAccess(req.auth!, String(req.params.id));
        if (!access) return res.status(404).json({ error: 'Website not found' });

        const role = req.auth!.membership.role;
        const canManage = isAdminRole(role) || isWorkspaceMemberRole(role) || access.canEditFiles;
        if (!canManage) {
          return res.status(403).json({ error: 'Insufficient permissions to remove database connections.' });
        }

        const dbId = String(req.params.dbId);
        if (!isValidUuid(dbId)) return res.status(400).json({ error: 'Invalid database connection ID.' });

        const [deleted] = await db
          .delete(websiteDatabases)
          .where(
            and(
              eq(websiteDatabases.id, dbId),
              eq(websiteDatabases.websiteId, access.website.id),
              eq(websiteDatabases.organizationId, req.auth!.organization.id)
            )
          )
          .returning();

        if (!deleted) return res.status(404).json({ error: 'Database connection not found.' });

        await logActivity({
          organizationId: req.auth!.organization.id,
          actorProfileId: req.auth!.profile.id,
          clientId: access.website.clientId,
          websiteId: access.website.id,
          action: 'website.database_removed',
          entityType: 'website_database',
          entityId: deleted.id,
          details: { provider: deleted.provider, label: deleted.label },
        });

        return res.json({ ok: true });
      } catch (error) {
        console.error('Error deleting website database connection:', error);
        return res.status(500).json({ error: 'Failed to remove database connection.' });
      }
    }
  );
}
