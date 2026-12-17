import { sql } from 'drizzle-orm';
import { db } from './index.ts';

const TENANT_SCOPED_TABLES = [
  'clients',
  'websites',
  'website_secrets',
  'website_databases',
  'invoices',
  'payment_transactions',
  'payment_refunds',
  'payment_gateway_configs',
  'workspace_subscriptions',
  'activity_logs',
  'invitations',
  'uptime_checks',
  'support_tickets',
  'client_communications',
  'website_maintenance_records',
  'hosting_accounts',
  'managed_hosting_packages',
  'servers',
  'server_metrics',
  'server_maintenance_records',
  'domains',
  'deployment_pipelines',
  'website_backups',
  'backup_schedules',
  'ticket_messages',
  'notifications',
] as const;

let rlsInitialized = false;

export async function ensureTenantRlsPolicies(): Promise<void> {
  if (rlsInitialized) return;
  try {
    const check = await db.execute(sql`
      SELECT
        (tableowner = current_user) AS is_owner,
        rowsecurity AS rls_enabled
      FROM pg_tables
      WHERE schemaname = 'public' AND tablename = 'clients'
      LIMIT 1
    `);

    const row = (check.rows?.[0] ?? null) as
      | { is_owner?: boolean; rls_enabled?: boolean }
      | null;

    if (!row) {
      return;
    }

    // If RLS is already provisioned by the schema owner (e.g. Cloud SQL admin migration)
    // or if the runtime role is a non-owner app user, skip runtime DDL cleanly.
    if (row.rls_enabled || !row.is_owner) {
      rlsInitialized = true;
      return;
    }

    await db.execute(sql.raw(`
      CREATE OR REPLACE FUNCTION wmp_rls_allows_org(row_org_id uuid)
      RETURNS boolean
      LANGUAGE sql
      STABLE
      AS $$
        SELECT
          COALESCE(current_setting('app.is_platform_admin', true), 'false') = 'true'
          OR COALESCE(current_setting('app.current_org_id', true), '') = ''
          OR row_org_id::text = current_setting('app.current_org_id', true);
      $$;
    `));

    for (const table of TENANT_SCOPED_TABLES) {
      await db.execute(sql.raw(`
        ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS "wmp_tenant_isolation_${table}" ON "${table}";
        CREATE POLICY "wmp_tenant_isolation_${table}" ON "${table}"
          USING (wmp_rls_allows_org(organization_id))
          WITH CHECK (wmp_rls_allows_org(organization_id));
      `));
    }

    rlsInitialized = true;
  } catch (err) {
    console.warn(
      'PostgreSQL RLS verification skipped:',
      err instanceof Error ? err.message : String(err)
    );
  }
}

export async function withTenantContext<T>(
  organizationId: string,
  isPlatformAdmin: boolean,
  fn: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<T>
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT set_config('app.current_org_id', ${organizationId}, true), set_config('app.is_platform_admin', ${isPlatformAdmin ? 'true' : 'false'}, true)`
    );
    return fn(tx);
  });
}
