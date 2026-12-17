import { relations } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const organizations = pgTable('organizations', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  brandLogoUrl: text('brand_logo_url'),
  primaryColor: text('primary_color').default('#0F172A').notNull(),
  accentColor: text('accent_color').default('#1D4ED8').notNull(),
  supportEmail: text('support_email'),
  customDomain: text('custom_domain'),
  country: text('country').default('KE').notNull(),
  currency: text('currency').default('KES').notNull(),
  timezone: text('timezone').default('Africa/Nairobi').notNull(),
  language: text('language').default('en').notNull(),
  dateFormat: text('date_format').default('YYYY-MM-DD').notNull(),
  whiteLabelEnabled: boolean('white_label_enabled').default(false).notNull(),
  status: text('status').default('active').notNull(), // 'active' | 'suspended'
  suspensionReason: text('suspension_reason'),
  ownerProfileId: uuid('owner_profile_id'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const profiles = pgTable(
  'profiles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    firebaseUid: text('firebase_uid').unique(),
    email: text('email').notNull().unique(),
    fullName: text('full_name').notNull(),
    avatarUrl: text('avatar_url'),
    phone: text('phone'),
    role: text('role').default('client').notNull(), // 'super_admin' | 'agency_admin' | 'staff' | 'client'
    isPlatformAdmin: boolean('is_platform_admin').default(false).notNull(),
    emailVerified: boolean('email_verified').default(false).notNull(),
    emailVerificationToken: text('email_verification_token'),
    emailVerificationExpiresAt: timestamp('email_verification_expires_at'),
    passwordResetToken: text('password_reset_token'),
    passwordResetExpiresAt: timestamp('password_reset_expires_at'),
    activeOrganizationId: uuid('active_organization_id'),
    passwordHash: text('password_hash'),
    status: text('status').default('active').notNull(), // 'active' | 'suspended' | 'invited'
    failedLoginAttempts: integer('failed_login_attempts').default(0).notNull(),
    lockedUntil: timestamp('locked_until'),
    tokenValidAfter: timestamp('token_valid_after'),
    totpEnabled: boolean('totp_enabled').default(false).notNull(),
    totpSecretEncrypted: text('totp_secret_encrypted'),
    totpPendingSecretEncrypted: text('totp_pending_secret_encrypted'),
    totpBackupCodesJson: jsonb('totp_backup_codes_json').$type<string[]>().default([]).notNull(),
    totpVerifiedAt: timestamp('totp_verified_at'),
    lastLoginAt: timestamp('last_login_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_profiles_email').on(table.email),
    index('idx_profiles_role').on(table.role),
    index('idx_profiles_platform_admin').on(table.isPlatformAdmin),
  ]
);

export const organizationMembers = pgTable(
  'organization_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    profileId: uuid('profile_id')
      .references(() => profiles.id, { onDelete: 'cascade' })
      .notNull(),
    role: text('role').default('staff').notNull(), // 'super_admin' | 'agency_admin' | 'staff' | 'client'
    permissionsJson: jsonb('permissions_json').$type<Record<string, boolean>>().default({}).notNull(),
    status: text('status').default('active').notNull(), // 'active' | 'suspended'
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_org_member').on(table.organizationId, table.profileId),
    index('idx_org_members_org').on(table.organizationId),
    index('idx_org_members_profile').on(table.profileId),
  ]
);

export const clients = pgTable(
  'clients',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    profileId: uuid('profile_id').references(() => profiles.id, { onDelete: 'set null' }),
    fullName: text('full_name').notNull(),
    businessName: text('business_name').notNull(),
    email: text('email').notNull(),
    phone: text('phone'),
    address: text('address'),
    country: text('country').default('KE').notNull(),
    status: text('status').default('active').notNull(), // 'active' | 'suspended' | 'pending' | 'archived'
    notes: text('notes'),
    retainerPlan: text('retainer_plan').default('Standard Care').notNull(),
    monthlyHoursIncluded: integer('monthly_hours_included').default(4).notNull(),
    hoursUsedThisMonth: integer('hours_used_this_month').default(0).notNull(),
    monthlyFeeCents: integer('monthly_fee_cents').default(0).notNull(),
    currency: text('currency').default('KES').notNull(),
    renewalDate: timestamp('renewal_date'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_clients_org').on(table.organizationId),
    index('idx_clients_email').on(table.email),
    index('idx_clients_profile').on(table.profileId),
  ]
);

export const websites = pgTable(
  'websites',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    domain: text('domain'),
    liveUrl: text('live_url'),
    repositoryUrl: text('repository_url'),
    hostingProvider: text('hosting_provider').default('managed_hosting').notNull(), // 'managed_hosting' | 'github_pages' | 'custom_domain' | 'vercel' | 'netlify' | 'cpanel' | 'vps' | 'other'
    hostingType: text('hosting_type').default('managed').notNull(), // 'managed' | 'shared' | 'vps' | 'static' | 'serverless'
    hostingAccountId: uuid('hosting_account_id'),
    category: text('category').default('business').notNull(), // 'business' | 'ecommerce' | 'saas' | 'portfolio' | 'landing' | 'blog'
    deploymentStatus: text('deployment_status').default('idle').notNull(), // 'idle' | 'building' | 'deployed' | 'failed'
    status: text('status').default('pending').notNull(), // 'active' | 'pending' | 'attention' | 'archived'
    description: text('description'),
    clientCanEdit: boolean('client_can_edit').default(false).notNull(),
    clientCanInviteCollaborators: boolean('client_can_invite_collaborators').default(false).notNull(),
    hideSecrets: boolean('hide_secrets').default(true).notNull(),
    expiresAt: timestamp('expires_at'),
    monitoringIntervalMinutes: integer('monitoring_interval_minutes').default(15).notNull(),
    lastPublishedAt: timestamp('last_published_at'),
    lastUptimeStatus: text('last_uptime_status'), // 'up' | 'down'
    lastResponseTimeMs: integer('last_response_time_ms'),
    sslExpiresAt: timestamp('ssl_expires_at'),
    lastCheckedAt: timestamp('last_checked_at'),
    guardianEnabled: boolean('guardian_enabled').default(true).notNull(),
    isQuarantined: boolean('is_quarantined').default(false).notNull(),
    quarantineReason: text('quarantine_reason'),
    securityScore: integer('security_score').default(100).notNull(),
    lastGuardianScanAt: timestamp('last_guardian_scan_at'),
    lastGuardianSummary: text('last_guardian_summary'),
    lastContentFingerprint: text('last_content_fingerprint'),
    autoRestoreEnabled: boolean('auto_restore_enabled').default(true).notNull(),
    verifiedBaselineJson: jsonb('verified_baseline_json')
      .$type<Array<{ path: string; name: string; mimeType: string; content: string; sizeBytes: number }> | null>(),
    verifiedBaselineHash: text('verified_baseline_hash'),
    verifiedBaselineAt: timestamp('verified_baseline_at'),
    lastRestoredAt: timestamp('last_restored_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_websites_org').on(table.organizationId),
    index('idx_websites_client').on(table.clientId),
    index('idx_websites_status').on(table.status),
  ]
);

export const websiteMembers = pgTable(
  'website_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    websiteId: uuid('website_id')
      .references(() => websites.id, { onDelete: 'cascade' })
      .notNull(),
    profileId: uuid('profile_id')
      .references(() => profiles.id, { onDelete: 'cascade' })
      .notNull(),
    accessLevel: text('access_level').default('viewer').notNull(), // 'owner' | 'editor' | 'viewer'
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_website_member').on(table.websiteId, table.profileId),
    index('idx_website_members_website').on(table.websiteId),
  ]
);

export const websiteRepositories = pgTable(
  'website_repositories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    websiteId: uuid('website_id')
      .references(() => websites.id, { onDelete: 'cascade' })
      .notNull(),
    ownershipMode: text('ownership_mode').default('agency_managed').notNull(), // 'agency_managed' | 'client_owned'
    provider: text('provider').default('github').notNull(),
    repoOwner: text('repo_owner').notNull(),
    repoName: text('repo_name').notNull(),
    defaultBranch: text('default_branch').default('main').notNull(),
    lastCommitSha: text('last_commit_sha'),
    lastSyncedAt: timestamp('last_synced_at'),
    webhookEnabled: boolean('webhook_enabled').default(false).notNull(),
    webhookSecretEncrypted: text('webhook_secret_encrypted'),
    lastWebhookAt: timestamp('last_webhook_at'),
    lastWebhookStatus: text('last_webhook_status'),
    connectedByProfileId: uuid('connected_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_website_repo').on(table.websiteId),
    index('idx_website_repos_website').on(table.websiteId),
  ]
);

export const websiteFiles = pgTable(
  'website_files',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    websiteId: uuid('website_id')
      .references(() => websites.id, { onDelete: 'cascade' })
      .notNull(),
    path: text('path').notNull(),
    name: text('name').notNull(),
    isDirectory: boolean('is_directory').default(false).notNull(),
    mimeType: text('mime_type').default('text/plain').notNull(),
    content: text('content').default('').notNull(),
    sizeBytes: integer('size_bytes').default(0).notNull(),
    isPublished: boolean('is_published').default(false).notNull(),
    publishedContent: text('published_content'),
    updatedByProfileId: uuid('updated_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_website_file_path').on(table.websiteId, table.path),
    index('idx_website_files_website').on(table.websiteId),
  ]
);

export const websiteSecrets = pgTable(
  'website_secrets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    websiteId: uuid('website_id')
      .references(() => websites.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    keyName: text('key_name').notNull(),
    category: text('category').default('env').notNull(), // 'env' | 'api_key' | 'database' | 'certificate' | 'other'
    encryptedValue: text('encrypted_value').notNull(),
    maskedPreview: text('masked_preview').notNull(),
    description: text('description'),
    sourcePath: text('source_path'),
    createdByProfileId: uuid('created_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_website_secret_key').on(table.websiteId, table.keyName),
    index('idx_website_secrets_website').on(table.websiteId),
    index('idx_website_secrets_org').on(table.organizationId),
  ]
);

export const websiteDatabases = pgTable(
  'website_databases',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    websiteId: uuid('website_id')
      .references(() => websites.id, { onDelete: 'cascade' })
      .notNull(),
    provider: text('provider').notNull(), // 'supabase' | 'firebase' | 'postgresql' | 'mysql' | 'mongodb' | 'turso' | 'upstash_redis' | 'custom'
    label: text('label').notNull(),
    environment: text('environment').default('production').notNull(), // 'production' | 'staging' | 'development'
    hostOrUrl: text('host_or_url').default('').notNull(),
    databaseName: text('database_name').default('').notNull(),
    encryptedConfigJson: text('encrypted_config_json').notNull(),
    maskedPreview: text('masked_preview').notNull(),
    envMappingsJson: jsonb('env_mappings_json').$type<Record<string, string>>().default({}).notNull(),
    status: text('status').default('untested').notNull(), // 'connected' | 'untested' | 'error'
    lastError: text('last_error'),
    lastLatencyMs: integer('last_latency_ms'),
    lastServerInfo: text('last_server_info'),
    lastTestedAt: timestamp('last_tested_at'),
    createdByProfileId: uuid('created_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_website_dbs_website').on(table.websiteId),
    index('idx_website_dbs_org').on(table.organizationId),
    index('idx_website_dbs_provider').on(table.provider),
  ]
);

export const deploymentConfigs = pgTable(
  'deployment_configs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    websiteId: uuid('website_id')
      .references(() => websites.id, { onDelete: 'cascade' })
      .notNull(),
    provider: text('provider').default('github_pages').notNull(), // 'github_pages' | 'custom_domain' | 'other'
    branch: text('branch').default('gh-pages').notNull(),
    buildCommand: text('build_command').default('').notNull(),
    outputDir: text('output_dir').default('/').notNull(),
    customDomain: text('custom_domain'),
    autoDeploy: boolean('auto_deploy').default(false).notNull(),
    domainVerified: boolean('domain_verified').default(false).notNull(),
    domainVerificationResult: text('domain_verification_result'),
    domainCheckedAt: timestamp('domain_checked_at'),
    domainDnsRecordsJson: jsonb('domain_dns_records_json').$type<{
      hostname: string;
      targetHost: string;
      acceptedTargets: string[];
      cnameRecords: string[];
      aRecords: string[];
      verified: boolean;
      propagationStatus: 'propagated' | 'propagating' | 'not_configured';
      message: string;
      checkedAt: string;
      globalResolvers?: Array<{
        resolverId: string;
        resolverName: string;
        region: string;
        resolverIp: string;
        status: 'propagated' | 'propagating' | 'not_configured' | 'error';
        cnameRecords: string[];
        aRecords: string[];
        latencyMs: number;
        error?: string | null;
      }>;
    } | null>(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('uq_deployment_config_website').on(table.websiteId)]
);

export const deployments = pgTable(
  'deployments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    websiteId: uuid('website_id')
      .references(() => websites.id, { onDelete: 'cascade' })
      .notNull(),
    triggeredByProfileId: uuid('triggered_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    provider: text('provider').default('github_pages').notNull(),
    status: text('status').default('draft').notNull(), // 'draft' | 'ready' | 'publishing' | 'published' | 'failed'
    commitSha: text('commit_sha'),
    liveUrl: text('live_url'),
    logOutput: text('log_output').default('').notNull(),
    errorMessage: text('error_message'),
    snapshotFilesJson: jsonb('snapshot_files_json')
      .$type<Array<{ path: string; name: string; mimeType: string; content: string; sizeBytes: number }>>()
      .default([]),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    completedAt: timestamp('completed_at'),
  },
  (table) => [
    index('idx_deployments_website').on(table.websiteId),
    index('idx_deployments_status').on(table.status),
  ]
);

export const changeRequests = pgTable(
  'change_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    websiteId: uuid('website_id')
      .references(() => websites.id, { onDelete: 'cascade' })
      .notNull(),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    submittedByProfileId: uuid('submitted_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    title: text('title').notNull(),
    description: text('description').notNull(),
    priority: text('priority').default('normal').notNull(), // 'low' | 'normal' | 'high' | 'urgent'
    status: text('status').default('open').notNull(), // 'open' | 'in_review' | 'in_progress' | 'resolved' | 'closed'
    adminResponse: text('admin_response'),
    attachmentsJson: jsonb('attachments_json')
      .$type<Array<{ id: string; name: string; mimeType: string; sizeBytes: number; dataUrl: string }>>()
      .default([])
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_change_requests_website').on(table.websiteId),
    index('idx_change_requests_client').on(table.clientId),
    index('idx_change_requests_status').on(table.status),
  ]
);

export const activityLogs = pgTable(
  'activity_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    actorProfileId: uuid('actor_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    websiteId: uuid('website_id').references(() => websites.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    detailsJson: jsonb('details_json').$type<Record<string, unknown>>().default({}).notNull(),
    ipAddress: text('ip_address'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_activity_logs_org').on(table.organizationId),
    index('idx_activity_logs_client').on(table.clientId),
    index('idx_activity_logs_website').on(table.websiteId),
    index('idx_activity_logs_created').on(table.createdAt),
  ]
);

export const invitations = pgTable(
  'invitations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    email: text('email').notNull(),
    fullName: text('full_name').notNull(),
    role: text('role').default('client').notNull(), // 'agency_admin' | 'staff' | 'client'
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    websiteId: uuid('website_id').references(() => websites.id, { onDelete: 'cascade' }),
    websiteAccessLevel: text('website_access_level'), // 'owner' | 'editor' | 'viewer'
    token: text('token').notNull().unique(),
    invitedByProfileId: uuid('invited_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    status: text('status').default('pending').notNull(), // 'pending' | 'accepted' | 'revoked' | 'expired'
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_invitations_org').on(table.organizationId),
    index('idx_invitations_email').on(table.email),
    index('idx_invitations_token').on(table.token),
  ]
);

export const contactInquiries = pgTable('contact_inquiries', {
  id: uuid('id').defaultRandom().primaryKey(),
  fullName: text('full_name').notNull(),
  email: text('email').notNull(),
  company: text('company'),
  subject: text('subject').notNull(),
  message: text('message').notNull(),
  status: text('status').default('new').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const githubConnections = pgTable(
  'github_connections',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    profileId: uuid('profile_id')
      .references(() => profiles.id, { onDelete: 'cascade' })
      .notNull(),
    scope: text('scope').default('agency').notNull(), // 'agency' | 'client'
    githubUserId: text('github_user_id').notNull(),
    githubLogin: text('github_login').notNull(),
    encryptedAccessToken: text('encrypted_access_token').notNull(),
    tokenScope: text('token_scope'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_github_conn_org_profile').on(table.organizationId, table.profileId),
  ]
);

export const uptimeChecks = pgTable(
  'uptime_checks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    websiteId: uuid('website_id')
      .references(() => websites.id, { onDelete: 'cascade' })
      .notNull(),
    targetUrl: text('target_url').notNull(),
    isUp: boolean('is_up').notNull(),
    httpStatus: integer('http_status'),
    responseTimeMs: integer('response_time_ms'),
    sslValid: boolean('ssl_valid'),
    sslExpiresAt: timestamp('ssl_expires_at'),
    sslDaysRemaining: integer('ssl_days_remaining'),
    sslIssuer: text('ssl_issuer'),
    errorMessage: text('error_message'),
    checkedAt: timestamp('checked_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_uptime_checks_website').on(table.websiteId),
    index('idx_uptime_checks_org').on(table.organizationId),
    index('idx_uptime_checks_checked').on(table.checkedAt),
  ]
);

export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    clientId: uuid('client_id')
      .references(() => clients.id, { onDelete: 'cascade' })
      .notNull(),
    invoiceNumber: text('invoice_number').notNull(),
    billingPeriod: text('billing_period').notNull(),
    description: text('description').notNull(),
    subtotalCents: integer('subtotal_cents').default(0).notNull(),
    taxBasisPoints: integer('tax_basis_points').default(0).notNull(),
    taxCents: integer('tax_cents').default(0).notNull(),
    discountCents: integer('discount_cents').default(0).notNull(),
    amountCents: integer('amount_cents').notNull(),
    amountPaidCents: integer('amount_paid_cents').default(0).notNull(),
    refundedCents: integer('refunded_cents').default(0).notNull(),
    currency: text('currency').default('KES').notNull(),
    status: text('status').default('pending').notNull(), // 'pending' | 'paid' | 'overdue' | 'void' | 'refunded'
    dueDate: timestamp('due_date'),
    paidAt: timestamp('paid_at'),
    paymentMethod: text('payment_method'),
    paymentToken: text('payment_token'),
    gatewayProvider: text('gateway_provider'),
    gatewayReference: text('gateway_reference'),
    notes: text('notes'),
    createdByProfileId: uuid('created_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_invoices_org').on(table.organizationId),
    index('idx_invoices_client').on(table.clientId),
    index('idx_invoices_status').on(table.status),
  ]
);

export const subscriptionPlans = pgTable(
  'subscription_plans',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    slug: text('slug').notNull().unique(), // 'free' | 'starter' | 'pro' | 'business' | 'enterprise'
    name: text('name').notNull(),
    tagline: text('tagline').default('').notNull(),
    description: text('description').default('').notNull(),
    monthlyPriceCents: integer('monthly_price_cents').default(0).notNull(),
    annualPriceCents: integer('annual_price_cents').default(0).notNull(),
    currency: text('currency').default('KES').notNull(),
    maxWebsites: integer('max_websites').default(2).notNull(), // -1 = unlimited
    maxClients: integer('max_clients').default(2).notNull(), // -1 = unlimited
    maxStaffSeats: integer('max_staff_seats').default(1).notNull(), // -1 = unlimited
    customPortalDomainAllowed: boolean('custom_portal_domain_allowed').default(false).notNull(),
    managedHostingIncluded: boolean('managed_hosting_included').default(false).notNull(),
    featuresJson: jsonb('features_json').$type<string[]>().default([]).notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    isPublic: boolean('is_public').default(true).notNull(),
    sortOrder: integer('sort_order').default(0).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('idx_sub_plans_active').on(table.isActive, table.sortOrder)]
);

export const workspaceSubscriptions = pgTable(
  'workspace_subscriptions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    planId: uuid('plan_id')
      .references(() => subscriptionPlans.id)
      .notNull(),
    status: text('status').default('active').notNull(), // 'active' | 'trialing' | 'past_due' | 'cancelled' | 'expired'
    billingCycle: text('billing_cycle').default('monthly').notNull(), // 'monthly' | 'annual'
    provider: text('provider').default('free').notNull(), // 'free' | 'stripe' | 'paystack' | 'mpesa' | 'manual'
    providerCustomerId: text('provider_customer_id'),
    providerSubscriptionId: text('provider_subscription_id'),
    currentPeriodStart: timestamp('current_period_start').defaultNow().notNull(),
    currentPeriodEnd: timestamp('current_period_end'),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').default(false).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_workspace_subs_org').on(table.organizationId),
    index('idx_workspace_subs_status').on(table.status),
  ]
);

export const paymentGatewayConfigs = pgTable(
  'payment_gateway_configs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    scopeKey: text('scope_key').notNull(), // 'platform' or 'org:<uuid>'
    organizationId: uuid('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    provider: text('provider').notNull(), // 'stripe' | 'paystack' | 'mpesa'
    isEnabled: boolean('is_enabled').default(false).notNull(),
    mode: text('mode').default('sandbox').notNull(), // 'sandbox' | 'live'
    publicKey: text('public_key'),
    encryptedCredentialsJson: text('encrypted_credentials_json').notNull(),
    maskedHint: text('masked_hint').default('').notNull(),
    webhookVerifiedAt: timestamp('webhook_verified_at'),
    updatedByProfileId: uuid('updated_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_payment_gateway_scope_provider').on(table.scopeKey, table.provider),
    index('idx_payment_gateways_org').on(table.organizationId),
  ]
);

export const paymentTransactions = pgTable(
  'payment_transactions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    invoiceId: uuid('invoice_id').references(() => invoices.id, { onDelete: 'set null' }),
    subscriptionId: uuid('subscription_id').references(() => workspaceSubscriptions.id, {
      onDelete: 'set null',
    }),
    purpose: text('purpose').notNull(), // 'saas_subscription' | 'client_invoice' | 'managed_hosting'
    provider: text('provider').notNull(), // 'stripe' | 'paystack' | 'mpesa' | 'manual'
    mode: text('mode').default('sandbox').notNull(), // 'sandbox' | 'live'
    status: text('status').default('pending').notNull(), // 'pending' | 'processing' | 'succeeded' | 'failed' | 'refunded'
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').default('KES').notNull(),
    providerReference: text('provider_reference').notNull(),
    checkoutRequestId: text('checkout_request_id'),
    payerEmail: text('payer_email'),
    payerPhone: text('payer_phone'),
    failureReason: text('failure_reason'),
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().default({}).notNull(),
    paidAt: timestamp('paid_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_payment_tx_ref').on(table.provider, table.providerReference),
    index('idx_payment_tx_org').on(table.organizationId),
    index('idx_payment_tx_invoice').on(table.invoiceId),
    index('idx_payment_tx_status').on(table.status),
    index('idx_payment_tx_checkout_req').on(table.checkoutRequestId),
  ]
);

export const paymentRefunds = pgTable(
  'payment_refunds',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    transactionId: uuid('transaction_id')
      .references(() => paymentTransactions.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    invoiceId: uuid('invoice_id').references(() => invoices.id, { onDelete: 'set null' }),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').default('KES').notNull(),
    provider: text('provider').notNull(),
    providerRefundId: text('provider_refund_id'),
    reason: text('reason').notNull(),
    status: text('status').default('succeeded').notNull(), // 'pending' | 'succeeded' | 'failed'
    createdByProfileId: uuid('created_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_payment_refunds_org').on(table.organizationId),
    index('idx_payment_refunds_tx').on(table.transactionId),
  ]
);

export const globalAnnouncements = pgTable(
  'global_announcements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    title: text('title').notNull(),
    message: text('message').notNull(),
    severity: text('severity').default('info').notNull(), // 'info' | 'warning' | 'critical' | 'success'
    targetAudience: text('target_audience').default('all').notNull(), // 'all' | 'admins' | 'clients'
    isActive: boolean('is_active').default(true).notNull(),
    startsAt: timestamp('starts_at').defaultNow().notNull(),
    endsAt: timestamp('ends_at'),
    createdByProfileId: uuid('created_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('idx_global_announcements_active').on(table.isActive)]
);

export const supportTickets = pgTable(
  'support_tickets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    submittedByProfileId: uuid('submitted_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    subject: text('subject').notNull(),
    message: text('message').notNull(),
    category: text('category').default('general').notNull(),
    priority: text('priority').default('normal').notNull(), // 'low' | 'normal' | 'high' | 'urgent'
    status: text('status').default('open').notNull(), // 'open' | 'in_progress' | 'resolved' | 'closed'
    escalatedToPlatform: boolean('escalated_to_platform').default(false).notNull(),
    adminReply: text('admin_reply'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_support_tickets_org').on(table.organizationId),
    index('idx_support_tickets_status').on(table.status),
    index('idx_support_tickets_platform').on(table.escalatedToPlatform),
  ]
);

export const securityEvents = pgTable(
  'security_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    actorProfileId: uuid('actor_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    method: text('method').default('GET').notNull(),
    path: text('path').default('/').notNull(),
    feature: text('feature').default('system').notNull(),
    eventType: text('event_type').notNull(),
    severity: text('severity').default('medium').notNull(), // 'low' | 'medium' | 'high' | 'critical'
    actionTaken: text('action_taken').default('logged').notNull(), // 'logged' | 'throttled' | 'blocked'
    reason: text('reason').notNull(),
    detailsJson: jsonb('details_json').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_security_events_org').on(table.organizationId),
    index('idx_security_events_ip').on(table.ipAddress),
    index('idx_security_events_severity').on(table.severity),
    index('idx_security_events_created').on(table.createdAt),
  ]
);

export const securityBlocks = pgTable(
  'security_blocks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    blockType: text('block_type').notNull(), // 'ip' | 'profile' | 'email'
    targetValue: text('target_value').notNull(),
    reason: text('reason').notNull(),
    severity: text('severity').default('high').notNull(), // 'medium' | 'high' | 'critical'
    isActive: boolean('is_active').default(true).notNull(),
    autoBlocked: boolean('auto_blocked').default(true).notNull(),
    hitCount: integer('hit_count').default(0).notNull(),
    expiresAt: timestamp('expires_at'),
    createdByProfileId: uuid('created_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_security_blocks_target').on(table.blockType, table.targetValue),
    index('idx_security_blocks_active').on(table.isActive),
    index('idx_security_blocks_org').on(table.organizationId),
  ]
);

export const clientCommunications = pgTable(
  'client_communications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    clientId: uuid('client_id')
      .references(() => clients.id, { onDelete: 'cascade' })
      .notNull(),
    channel: text('channel').default('note').notNull(), // 'note' | 'email' | 'call' | 'meeting' | 'portal'
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    createdByProfileId: uuid('created_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_client_comms_org').on(table.organizationId),
    index('idx_client_comms_client').on(table.clientId),
  ]
);

export const websiteMaintenanceRecords = pgTable(
  'website_maintenance_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    websiteId: uuid('website_id')
      .references(() => websites.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull(),
    category: text('category').default('update').notNull(), // 'update' | 'security_patch' | 'performance' | 'content' | 'backup'
    notes: text('notes').notNull(),
    durationMinutes: integer('duration_minutes').default(30).notNull(),
    performedByProfileId: uuid('performed_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    performedAt: timestamp('performed_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_site_maint_org').on(table.organizationId),
    index('idx_site_maint_website').on(table.websiteId),
  ]
);

export const hostingAccounts = pgTable(
  'hosting_accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    provider: text('provider').notNull(), // 'github_pages' | 'vercel' | 'netlify' | 'cpanel' | 'vps' | 'webmanager_managed'
    arrangement: text('arrangement').default('byoh').notNull(), // 'byoh' | 'managed'
    accountLabel: text('account_label').notNull(),
    planName: text('plan_name').default('Standard').notNull(),
    status: text('status').default('active').notNull(), // 'active' | 'pending' | 'suspended' | 'cancelled'
    region: text('region').default('global').notNull(),
    renewalDate: timestamp('renewal_date'),
    resourceLimitsJson: jsonb('resource_limits_json')
      .$type<{ diskGb?: number; bandwidthGb?: number; sitesLimit?: number; notes?: string }>()
      .default({})
      .notNull(),
    monthlyCostCents: integer('monthly_cost_cents').default(0).notNull(),
    monthlyChargeCents: integer('monthly_charge_cents').default(0).notNull(),
    currency: text('currency').default('KES').notNull(),
    encryptedCredentialsJson: text('encrypted_credentials_json'),
    maskedHint: text('masked_hint').default('').notNull(),
    connectionStatus: text('connection_status').default('connected').notNull(), // 'connected' | 'unverified' | 'error'
    lastVerifiedAt: timestamp('last_verified_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_hosting_accounts_org').on(table.organizationId),
    index('idx_hosting_accounts_provider').on(table.provider),
  ]
);

export const managedHostingPackages = pgTable(
  'managed_hosting_packages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    description: text('description').default('').notNull(),
    cpuCores: integer('cpu_cores').default(2).notNull(),
    ramGb: integer('ram_gb').default(4).notNull(),
    storageGb: integer('storage_gb').default(40).notNull(),
    bandwidthGb: integer('bandwidth_gb').default(500).notNull(),
    maxWebsites: integer('max_websites').default(5).notNull(),
    monthlyPriceCents: integer('monthly_price_cents').default(250000).notNull(),
    annualPriceCents: integer('annual_price_cents').default(2500000).notNull(),
    currency: text('currency').default('KES').notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('idx_managed_pkg_org').on(table.organizationId)]
);

export const servers = pgTable(
  'servers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    provider: text('provider').default('DigitalOcean').notNull(),
    ipAddress: text('ip_address').notNull(),
    operatingSystem: text('operating_system').default('Ubuntu 24.04 LTS').notNull(),
    cpuModel: text('cpu_model').default('vCPU').notNull(),
    cpuCores: integer('cpu_cores').default(2).notNull(),
    ramGb: integer('ram_gb').default(4).notNull(),
    storageGb: integer('storage_gb').default(80).notNull(),
    region: text('region').default('fra1').notNull(),
    status: text('status').default('online').notNull(), // 'online' | 'degraded' | 'offline' | 'maintenance'
    agentTokenHash: text('agent_token_hash').notNull(),
    agentTokenPrefix: text('agent_token_prefix').notNull(),
    cpuPercent: integer('cpu_percent').default(0).notNull(),
    ramPercent: integer('ram_percent').default(0).notNull(),
    diskPercent: integer('disk_percent').default(0).notNull(),
    networkMbps: integer('network_mbps').default(0).notNull(),
    uptimeSeconds: integer('uptime_seconds').default(0).notNull(),
    lastHeartbeatAt: timestamp('last_heartbeat_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_servers_org').on(table.organizationId),
    index('idx_servers_status').on(table.status),
  ]
);

export const serverMetrics = pgTable(
  'server_metrics',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    serverId: uuid('server_id')
      .references(() => servers.id, { onDelete: 'cascade' })
      .notNull(),
    cpuPercent: integer('cpu_percent').notNull(),
    ramPercent: integer('ram_percent').notNull(),
    diskPercent: integer('disk_percent').notNull(),
    networkMbps: integer('network_mbps').default(0).notNull(),
    uptimeSeconds: integer('uptime_seconds').default(0).notNull(),
    recordedAt: timestamp('recorded_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_server_metrics_server').on(table.serverId),
    index('idx_server_metrics_recorded').on(table.recordedAt),
  ]
);

export const serverMaintenanceRecords = pgTable(
  'server_maintenance_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    serverId: uuid('server_id')
      .references(() => servers.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull(),
    notes: text('notes').notNull(),
    status: text('status').default('completed').notNull(), // 'scheduled' | 'completed'
    scheduledFor: timestamp('scheduled_for').defaultNow().notNull(),
    completedAt: timestamp('completed_at'),
    createdByProfileId: uuid('created_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('idx_server_maint_server').on(table.serverId)]
);

export const domains = pgTable(
  'domains',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'set null' }),
    websiteId: uuid('website_id').references(() => websites.id, { onDelete: 'set null' }),
    hostname: text('hostname').notNull(),
    registrar: text('registrar').default('Cloudflare Registrar').notNull(),
    ownerName: text('owner_name').default('Client Retained').notNull(),
    ownerEmail: text('owner_email'),
    nameserversJson: jsonb('nameservers_json').$type<string[]>().default([]).notNull(),
    dnsRecordsJson: jsonb('dns_records_json')
      .$type<Array<{ type: string; name: string; value: string; ttl: number }>>()
      .default([])
      .notNull(),
    verificationStatus: text('verification_status').default('not_configured').notNull(), // 'propagated' | 'propagating' | 'not_configured'
    sslStatus: text('ssl_status').default('pending').notNull(), // 'active' | 'pending' | 'expiring' | 'expired'
    sslExpiresAt: timestamp('ssl_expires_at'),
    expiresAt: timestamp('expires_at'),
    autoRenew: boolean('auto_renew').default(true).notNull(),
    lastCheckedAt: timestamp('last_checked_at'),
    activityHistoryJson: jsonb('activity_history_json')
      .$type<Array<{ at: string; event: string; detail: string }>>()
      .default([])
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_domain_org_hostname').on(table.organizationId, table.hostname),
    index('idx_domains_org').on(table.organizationId),
    index('idx_domains_website').on(table.websiteId),
  ]
);

export const deploymentPipelines = pgTable(
  'deployment_pipelines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    websiteId: uuid('website_id')
      .references(() => websites.id, { onDelete: 'cascade' })
      .notNull(),
    environment: text('environment').default('production').notNull(), // 'staging' | 'production'
    provider: text('provider').default('managed_hosting').notNull(),
    repositoryUrl: text('repository_url'),
    branch: text('branch').default('main').notNull(),
    buildCommand: text('build_command').default('npm run build').notNull(),
    outputDirectory: text('output_directory').default('dist').notNull(),
    previewUrl: text('preview_url'),
    lastStatus: text('last_status').default('idle').notNull(), // 'idle' | 'building' | 'deployed' | 'failed' | 'rolled_back'
    lastCommitSha: text('last_commit_sha'),
    lastDeployedAt: timestamp('last_deployed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_pipeline_site_env').on(table.websiteId, table.environment),
    index('idx_pipelines_org').on(table.organizationId),
  ]
);

export const websiteBackups = pgTable(
  'website_backups',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    websiteId: uuid('website_id')
      .references(() => websites.id, { onDelete: 'cascade' })
      .notNull(),
    backupType: text('backup_type').default('manual').notNull(), // 'manual' | 'daily' | 'weekly'
    status: text('status').default('creating').notNull(), // 'creating' | 'verifying' | 'verified' | 'failed' | 'restored'
    storageProvider: text('storage_provider').default('offsite_vault').notNull(),
    storageLocation: text('storage_location').notNull(),
    sizeBytes: integer('size_bytes').default(0).notNull(),
    checksumSha256: text('checksum_sha256').notNull(),
    filesCount: integer('files_count').default(0).notNull(),
    snapshotJson: jsonb('snapshot_json')
      .$type<Array<{ path: string; name: string; mimeType: string; content: string; sizeBytes: number }>>()
      .default([])
      .notNull(),
    retentionDays: integer('retention_days').default(30).notNull(),
    verifiedAt: timestamp('verified_at'),
    restoredAt: timestamp('restored_at'),
    errorMessage: text('error_message'),
    createdByProfileId: uuid('created_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_backups_org').on(table.organizationId),
    index('idx_backups_website').on(table.websiteId),
  ]
);

export const backupSchedules = pgTable(
  'backup_schedules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    websiteId: uuid('website_id')
      .references(() => websites.id, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    frequency: text('frequency').default('weekly').notNull(), // 'manual' | 'daily' | 'weekly'
    retentionDays: integer('retention_days').default(30).notNull(),
    offSiteTarget: text('off_site_target').default('Cloud SQL Off-Site Encrypted Vault').notNull(),
    isEnabled: boolean('is_enabled').default(true).notNull(),
    lastRunAt: timestamp('last_run_at'),
    nextRunAt: timestamp('next_run_at'),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('idx_backup_sched_org').on(table.organizationId)]
);

export const ticketMessages = pgTable(
  'ticket_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ticketId: uuid('ticket_id')
      .references(() => supportTickets.id, { onDelete: 'cascade' })
      .notNull(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    authorProfileId: uuid('author_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    authorName: text('author_name').notNull(),
    authorRole: text('author_role').default('staff').notNull(),
    isInternalNote: boolean('is_internal_note').default(false).notNull(),
    message: text('message').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_ticket_msgs_ticket').on(table.ticketId),
    index('idx_ticket_msgs_org').on(table.organizationId),
  ]
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    recipientProfileId: uuid('recipient_profile_id').references(() => profiles.id, {
      onDelete: 'cascade',
    }),
    clientId: uuid('client_id').references(() => clients.id, { onDelete: 'cascade' }),
    type: text('type').default('system').notNull(), // 'payment' | 'uptime' | 'deployment' | 'backup' | 'domain' | 'ticket' | 'system'
    severity: text('severity').default('info').notNull(), // 'info' | 'warning' | 'critical' | 'success'
    title: text('title').notNull(),
    message: text('message').notNull(),
    linkPath: text('link_path'),
    isRead: boolean('is_read').default(false).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_notifications_org').on(table.organizationId),
    index('idx_notifications_recipient').on(table.recipientProfileId),
    index('idx_notifications_read').on(table.isRead),
  ]
);

export const websiteSecurityScans = pgTable(
  'website_security_scans',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    organizationId: uuid('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    websiteId: uuid('website_id')
      .references(() => websites.id, { onDelete: 'cascade' })
      .notNull(),
    triggerType: text('trigger_type').default('manual').notNull(), // 'manual' | 'upload_guard' | 'pre_publish' | 'post_publish_verify' | 'scheduled_audit' | 'webhook_sync' | 'auto_heal' | 'manual_restore'
    status: text('status').default('passed').notNull(), // 'passed' | 'warning' | 'blocked' | 'rolled_back' | 'restored' | 'quarantined'
    score: integer('score').default(100).notNull(),
    malwareCount: integer('malware_count').default(0).notNull(),
    breakageCount: integer('breakage_count').default(0).notNull(),
    headerScore: integer('header_score').default(100).notNull(),
    autoRolledBack: boolean('auto_rolled_back').default(false).notNull(),
    autoRestored: boolean('auto_restored').default(false).notNull(),
    findingsJson: jsonb('findings_json')
      .$type<
        Array<{
          id: string;
          category: 'malware' | 'breakage' | 'secret' | 'headers' | 'ssl' | 'exposure' | 'defacement';
          severity: 'critical' | 'high' | 'medium' | 'low';
          filePath: string | null;
          title: string;
          description: string;
          blocked: boolean;
        }>
      >()
      .default([])
      .notNull(),
    summary: text('summary').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_guardian_scans_org').on(table.organizationId),
    index('idx_guardian_scans_website').on(table.websiteId),
    index('idx_guardian_scans_created').on(table.createdAt),
  ]
);

export const organizationsRelations = relations(organizations, ({ many }) => ({
  members: many(organizationMembers),
  clients: many(clients),
  websites: many(websites),
  invitations: many(invitations),
  activityLogs: many(activityLogs),
}));

export const profilesRelations = relations(profiles, ({ many }) => ({
  memberships: many(organizationMembers),
  clientProfiles: many(clients),
  activityLogs: many(activityLogs),
}));

export const clientsRelations = relations(clients, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [clients.organizationId],
    references: [organizations.id],
  }),
  profile: one(profiles, {
    fields: [clients.profileId],
    references: [profiles.id],
  }),
  websites: many(websites),
  changeRequests: many(changeRequests),
}));

export const websitesRelations = relations(websites, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [websites.organizationId],
    references: [organizations.id],
  }),
  client: one(clients, {
    fields: [websites.clientId],
    references: [clients.id],
  }),
  files: many(websiteFiles),
  databases: many(websiteDatabases),
  deployments: many(deployments),
  changeRequests: many(changeRequests),
}));
