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

export interface PublicBrand {
  name: string;
  primaryColor: string;
  accentColor: string;
  brandLogoUrl: string | null;
  supportEmail: string | null;
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
  brandLogoUrl: string | null;
  primaryColor: string;
  accentColor: string;
  supportEmail: string | null;
  customDomain: string | null;
  country?: string;
  currency?: string;
  timezone?: string;
  language?: string;
  dateFormat?: string;
  whiteLabelEnabled?: boolean;
  status?: 'active' | 'suspended';
  suspensionReason?: string | null;
  ownerProfileId?: string | null;
  createdAt: string;
  updatedAt: string;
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

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  avatarUrl: string | null;
  phone: string | null;
  role: UserRole;
  isPlatformAdmin?: boolean;
  emailVerified?: boolean;
  totpEnabled?: boolean;
  activeOrganizationId?: string | null;
  status: string;
  hasPassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface OrganizationMembership {
  id: string;
  role: UserRole;
  permissions: Record<string, boolean>;
  status: string;
}

export interface ClientRecord {
  id: string;
  organizationId: string;
  profileId: string | null;
  fullName: string;
  businessName: string;
  email: string;
  phone: string | null;
  address?: string | null;
  country?: string | null;
  status: 'active' | 'suspended' | 'pending' | 'archived';
  notes: string | null;
  retainerPlan?: string;
  monthlyHoursIncluded?: number;
  hoursUsedThisMonth?: number;
  monthlyFeeCents?: number;
  currency?: string;
  renewalDate?: string | null;
  websiteCount?: number;
  createdAt: string;
  updatedAt: string;
}

export type DomainPropagationStatus = 'propagated' | 'propagating' | 'not_configured';

export interface GlobalDnsResolverResult {
  resolverId: string;
  resolverName: string;
  region: string;
  resolverIp: string;
  status: DomainPropagationStatus | 'error';
  cnameRecords: string[];
  aRecords: string[];
  latencyMs: number;
  error?: string | null;
}

export interface DomainDnsSnapshot {
  hostname: string;
  targetHost: string;
  acceptedTargets: string[];
  cnameRecords: string[];
  aRecords: string[];
  verified: boolean;
  propagationStatus: DomainPropagationStatus;
  message: string;
  checkedAt: string;
  globalResolvers?: GlobalDnsResolverResult[];
}

export interface WebsiteDomainStatusSummary {
  hostname: string;
  targetHost: string;
  acceptedTargets: string[];
  cnameRecords: string[];
  aRecords: string[];
  verified: boolean;
  propagationStatus: DomainPropagationStatus;
  message: string;
  checkedAt: string | null;
  globalResolvers?: GlobalDnsResolverResult[];
}

export interface WebsiteRecord {
  id: string;
  organizationId: string;
  clientId: string | null;
  clientName?: string | null;
  name: string;
  domain: string | null;
  liveUrl: string | null;
  repositoryUrl: string | null;
  hostingProvider:
    | 'managed_hosting'
    | 'github_pages'
    | 'custom_domain'
    | 'vercel'
    | 'netlify'
    | 'cpanel'
    | 'vps'
    | 'other';
  hostingType?: 'managed' | 'shared' | 'vps' | 'static' | 'serverless';
  hostingAccountId?: string | null;
  category?: 'business' | 'ecommerce' | 'saas' | 'portfolio' | 'landing' | 'blog';
  deploymentStatus?: string;
  expiresAt?: string | null;
  monitoringIntervalMinutes?: number;
  status: 'active' | 'pending' | 'attention' | 'archived';
  description: string | null;
  clientCanEdit?: boolean;
  clientCanInviteCollaborators?: boolean;
  hideSecrets?: boolean;
  lastPublishedAt: string | null;
  lastUptimeStatus?: 'up' | 'down' | null;
  lastResponseTimeMs?: number | null;
  sslExpiresAt?: string | null;
  lastCheckedAt?: string | null;
  domainStatus?: WebsiteDomainStatusSummary | null;
  guardianEnabled?: boolean;
  autoRestoreEnabled?: boolean;
  isQuarantined?: boolean;
  quarantineReason?: string | null;
  securityScore?: number;
  lastGuardianScanAt?: string | null;
  lastGuardianSummary?: string | null;
  verifiedBaselineAt?: string | null;
  lastRestoredAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UptimeCheckRecord {
  id: string;
  organizationId: string;
  websiteId: string;
  targetUrl: string;
  isUp: boolean;
  httpStatus: number | null;
  responseTimeMs: number | null;
  sslValid: boolean | null;
  sslExpiresAt: string | null;
  sslDaysRemaining: number | null;
  sslIssuer: string | null;
  errorMessage: string | null;
  checkedAt: string;
}

export interface InvoiceRecord {
  id: string;
  organizationId: string;
  clientId: string;
  clientBusinessName?: string;
  clientFullName?: string;
  clientEmail?: string;
  invoiceNumber: string;
  billingPeriod: string;
  description: string;
  subtotalCents?: number;
  taxBasisPoints?: number;
  taxCents?: number;
  discountCents?: number;
  amountCents: number;
  amountPaidCents?: number;
  refundedCents?: number;
  currency: string;
  status: 'pending' | 'paid' | 'overdue' | 'void' | 'refunded';
  dueDate: string | null;
  paidAt: string | null;
  paymentMethod: string | null;
  gatewayProvider?: string | null;
  gatewayReference?: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export type PaymentProviderId = 'paystack';

export interface SubscriptionPlanRecord {
  id: string;
  slug: string;
  name: string;
  tagline: string;
  description: string;
  monthlyPriceCents: number;
  annualPriceCents: number;
  currency: string;
  maxWebsites: number;
  maxClients: number;
  maxStaffSeats: number;
  maxStorageMb?: number;
  customPortalDomainAllowed: boolean;
  managedHostingIncluded: boolean;
  featuresJson: string[];
  isActive: boolean;
  isPublic: boolean;
  sortOrder: number;
}

export interface WorkspaceSubscriptionSummary {
  subscription: {
    id: string;
    organizationId: string;
    planId: string;
    status: string;
    billingCycle: 'monthly' | 'annual';
    provider: string;
    currentPeriodStart: string;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
  };
  plan: SubscriptionPlanRecord;
  usage: {
    websitesCount: number;
    clientsCount: number;
    staffCount: number;
    storageUsedBytes?: number;
    maxStorageMb?: number;
  };
}

export interface PaymentGatewaySummary {
  provider: PaymentProviderId;
  configured: boolean;
  isEnabled: boolean;
  mode: 'sandbox' | 'live';
  source: 'database' | 'env' | 'none';
  publicKey: string | null;
  maskedHint: string;
  webhookVerifiedAt: string | null;
}

export interface PaymentTransactionRecord {
  id: string;
  organizationId: string;
  organizationName?: string;
  clientId: string | null;
  invoiceId: string | null;
  subscriptionId: string | null;
  purpose: 'saas_subscription' | 'client_invoice' | 'managed_hosting';
  provider: string;
  mode: 'sandbox' | 'live';
  status: 'pending' | 'processing' | 'succeeded' | 'failed' | 'refunded';
  amountCents: number;
  currency: string;
  providerReference: string;
  checkoutRequestId: string | null;
  payerEmail: string | null;
  payerPhone: string | null;
  failureReason: string | null;
  paidAt: string | null;
  createdAt: string;
}

export interface PaymentRefundRecord {
  id: string;
  transactionId: string;
  organizationId: string;
  invoiceId: string | null;
  amountCents: number;
  currency: string;
  provider: string;
  providerRefundId: string | null;
  reason: string;
  status: string;
  createdAt: string;
}

export interface GlobalAnnouncementRecord {
  id: string;
  title: string;
  message: string;
  severity: 'info' | 'warning' | 'critical' | 'success';
  targetAudience: 'all' | 'admins' | 'clients';
  isActive: boolean;
  startsAt: string;
  endsAt: string | null;
  createdAt: string;
}

export interface PlatformOverviewResponse {
  metrics: {
    totalUsers: number;
    totalWorkspaces: number;
    activeWorkspaces: number;
    suspendedWorkspaces: number;
    activeSubscribers: number;
    freeSubscribers: number;
    paidSubscribers: number;
    cancelledSubscribers: number;
    mrrCents: number;
    arrCents: number;
    totalManagedWebsites: number;
    totalManagedClients: number;
    succeededTransactionsCount: number;
    failedPaymentsCount: number;
    totalTransactionVolumeCents: number;
    openSupportTicketsCount: number;
    highSecurityAlerts24h: number;
  };
  recentTransactions: PaymentTransactionRecord[];
  recentActivity: ActivityLogRecord[];
}

export interface PlatformTenantRecord {
  id: string;
  name: string;
  slug: string;
  status: 'active' | 'suspended';
  suspensionReason: string | null;
  country: string;
  currency: string;
  ownerEmail: string | null;
  ownerName: string | null;
  planSlug: string;
  planName: string;
  subscriptionStatus: string;
  billingCycle: string;
  monthlyPriceCents: number;
  websitesCount: number;
  clientsCount: number;
  membersCount: number;
  createdAt: string;
}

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

export interface WebsiteFileRecord {
  id: string;
  websiteId: string;
  path: string;
  name: string;
  isDirectory: boolean;
  mimeType: string;
  content: string;
  contentOmitted?: boolean;
  sizeBytes: number;
  isPublished: boolean;
  publishedContent: string | null;
  hasUnpublishedChanges: boolean;
  isSensitiveFile?: boolean;
  secretCount?: number;
  secretsMasked?: boolean;
  sourceSync?: SourceSyncResult;
  createdAt: string;
  updatedAt: string;
}

export type WebsiteSecretCategory = 'env' | 'api_key' | 'database' | 'certificate' | 'other';

export interface WebsiteSecretRecord {
  id: string;
  websiteId: string;
  keyName: string;
  category: WebsiteSecretCategory;
  maskedPreview: string;
  description: string | null;
  sourcePath: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SecretScanFindingSummary {
  fileId: string;
  filePath: string;
  ruleId: string;
  label: string;
  category: WebsiteSecretCategory;
  severity: 'high' | 'critical';
  line: number;
  keyName: string | null;
  maskedPreview: string;
  isSensitiveFile: boolean;
}

export interface WebsiteSecretsResponse {
  hideSecrets: boolean;
  canManageSecrets: boolean;
  canRevealSecrets: boolean;
  secrets: WebsiteSecretRecord[];
}

export type WebsiteDatabaseProviderId =
  | 'supabase'
  | 'firebase'
  | 'postgresql'
  | 'mysql'
  | 'mongodb'
  | 'turso'
  | 'upstash_redis'
  | 'custom';

export type WebsiteDatabaseEnvironment = 'production' | 'staging' | 'development';

export interface DatabaseProviderFieldDef {
  key: string;
  label: string;
  placeholder: string;
  required?: boolean;
  secret?: boolean;
  multiline?: boolean;
  defaultValue?: string;
  helpText?: string;
}

export interface WebsiteDatabaseProviderMeta {
  id: WebsiteDatabaseProviderId;
  name: string;
  tagline: string;
  defaultEnvKeys: string[];
  fields: DatabaseProviderFieldDef[];
}

export interface WebsiteDatabaseRecord {
  id: string;
  organizationId: string;
  websiteId: string;
  provider: WebsiteDatabaseProviderId;
  label: string;
  environment: WebsiteDatabaseEnvironment;
  hostOrUrl: string;
  databaseName: string;
  maskedPreview: string;
  envKeys: string[];
  status: 'connected' | 'untested' | 'error';
  lastError: string | null;
  lastLatencyMs: number | null;
  lastServerInfo: string | null;
  lastTestedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WebsiteDatabasesResponse {
  providers: WebsiteDatabaseProviderMeta[];
  canManage: boolean;
  canReveal: boolean;
  databases: WebsiteDatabaseRecord[];
}

export interface WebsiteRepositoryRecord {
  id: string;
  websiteId: string;
  ownershipMode: 'agency_managed' | 'client_owned';
  provider: string;
  repoOwner: string;
  repoName: string;
  defaultBranch: string;
  lastCommitSha: string | null;
  lastSyncedAt: string | null;
  webhookEnabled?: boolean;
  webhookConfigured?: boolean;
  lastWebhookAt?: string | null;
  lastWebhookStatus?: string | null;
}

export interface PublicStatusPageService {
  id: string;
  name: string;
  hostname: string | null;
  category: string;
  status: 'up' | 'down' | 'unknown';
  responseTimeMs: number | null;
  sslExpiresAt: string | null;
  lastCheckedAt: string | null;
  uptimePercent: number;
  history: Array<{
    isUp: boolean;
    responseTimeMs: number | null;
    checkedAt: string;
  }>;
}

export interface PublicStatusPageResponse {
  organization: {
    name: string;
    slug: string;
    brandLogoUrl: string | null;
    primaryColor: string;
    accentColor: string;
    supportEmail: string | null;
  };
  overallStatus: 'operational' | 'partial_outage' | 'major_outage';
  summary: {
    totalServices: number;
    operationalCount: number;
    downCount: number;
  };
  services: PublicStatusPageService[];
  generatedAt: string;
}

export interface DeploymentConfigRecord {
  id: string;
  websiteId: string;
  provider: 'managed_hosting' | 'github_pages' | 'vercel' | 'custom_domain' | 'other';
  branch: string;
  buildCommand: string;
  outputDir: string;
  customDomain: string | null;
  autoDeploy: boolean;
  domainVerified?: boolean;
  domainVerificationResult?: string | null;
  domainCheckedAt?: string | null;
  domainDnsRecordsJson?: DomainDnsSnapshot | null;
}

export interface DeploymentRecord {
  id: string;
  websiteId: string;
  provider: string;
  status: 'draft' | 'ready' | 'publishing' | 'published' | 'failed';
  commitSha: string | null;
  liveUrl: string | null;
  logOutput: string;
  errorMessage: string | null;
  hasSnapshot?: boolean;
  snapshotFileCount?: number;
  createdAt: string;
  completedAt: string | null;
}

export interface WebsiteCollaboratorRecord {
  id: string;
  profileId: string;
  accessLevel: 'owner' | 'editor' | 'viewer';
  fullName: string;
  email: string;
  role: string;
  createdAt: string;
}

export interface EmailServiceStatus {
  configured: boolean;
  provider: 'resend' | 'smtp' | 'none';
  fromAddress: string | null;
  resendConfigured?: boolean;
  smtpConfigured?: boolean;
  smtpHost?: string | null;
  smtpPort?: number | null;
  configWarning?: string | null;
}

export interface MaintenanceReportResponse {
  generatedAt: string;
  monthLabel: string;
  agencyName: string;
  client: ClientRecord;
  summary: {
    totalWebsites: number;
    activeWebsites: number;
    deploymentsThisMonth: number;
    resolvedRequestsThisMonth: number;
    openRequestsCount: number;
  };
  websites: Array<{
    id: string;
    name: string;
    domain: string | null;
    liveUrl: string | null;
    status: string;
    lastPublishedAt: string | null;
  }>;
  recentDeployments: Array<{
    id: string;
    websiteId: string;
    provider: string;
    status: string;
    liveUrl: string | null;
    createdAt: string;
  }>;
  recentRequests: ChangeRequestRecord[];
  recentActivities: ActivityLogRecord[];
}

export interface ChangeRequestAttachment {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  isImage?: boolean;
}

export interface ChangeRequestRecord {
  id: string;
  websiteId: string;
  clientId: string;
  websiteName?: string;
  clientBusiness?: string;
  title: string;
  description: string;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  status: 'open' | 'in_review' | 'in_progress' | 'resolved' | 'closed';
  adminResponse: string | null;
  attachments?: ChangeRequestAttachment[];
  createdAt: string;
  updatedAt: string;
}

export interface ActivityLogRecord {
  id: string;
  organizationId: string;
  actorProfileId: string | null;
  actorName?: string;
  actorEmail?: string | null;
  clientId: string | null;
  websiteId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  detailsJson: Record<string, unknown>;
  createdAt: string;
}

export interface StaffMemberRecord {
  memberId: string;
  profileId: string;
  fullName: string;
  email: string;
  role: UserRole;
  permissions: Record<string, boolean>;
  status: 'active' | 'suspended';
  lastLoginAt: string | null;
  createdAt: string;
}

export interface InvitationRecord {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  websiteId?: string | null;
  websiteAccessLevel?: string | null;
  token: string;
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  expiresAt: string;
  createdAt: string;
}

export interface GitHubStatus {
  configured: boolean;
  connected: boolean;
  connection: {
    id: string;
    githubLogin: string;
    scope: string;
    updatedAt: string;
  } | null;
  callbackUrl: string;
}

export interface GitHubRepoSummary {
  id: number;
  name: string;
  fullName: string;
  owner: string;
  isPrivate: boolean;
  htmlUrl: string;
  defaultBranch: string;
}

export interface SecurityEventRecord {
  id: string;
  organizationId: string | null;
  actorProfileId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  method: string;
  path: string;
  feature: string;
  eventType: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  actionTaken: 'logged' | 'throttled' | 'blocked';
  reason: string;
  detailsJson: Record<string, unknown>;
  createdAt: string;
}

export interface SecurityBlockRecord {
  id: string;
  organizationId: string | null;
  blockType: 'ip' | 'profile' | 'email';
  targetValue: string;
  reason: string;
  severity: string;
  isActive: boolean;
  autoBlocked: boolean;
  hitCount: number;
  expiresAt: string | null;
  createdByProfileId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SecurityLockedProfileRecord {
  memberId: string;
  role: UserRole;
  memberStatus: string;
  profileId: string;
  fullName: string;
  email: string;
  profileStatus: string;
  failedLoginAttempts: number;
  lockedUntil: string | null;
  lastLoginAt: string | null;
}

export interface SecurityOverviewResponse {
  metrics: {
    activeBlocksCount: number;
    blocked24hCount: number;
    highAlerts24hCount: number;
    lockedAccountsCount: number;
  };
  blocks: SecurityBlockRecord[];
  events: SecurityEventRecord[];
  lockedProfiles: SecurityLockedProfileRecord[];
}

export interface ClientCommunicationRecord {
  id: string;
  organizationId: string;
  clientId: string;
  channel: 'note' | 'email' | 'call' | 'meeting' | 'portal';
  subject: string;
  body: string;
  createdByProfileId: string | null;
  createdAt: string;
}

export interface WebsiteMaintenanceRecord {
  id: string;
  organizationId: string;
  websiteId: string;
  title: string;
  category: 'update' | 'security_patch' | 'performance' | 'content' | 'backup';
  notes: string;
  durationMinutes: number;
  performedByProfileId: string | null;
  performedAt: string;
  createdAt: string;
}

export interface HostingProviderCapability {
  label: string;
  arrangement: 'byoh' | 'managed';
  supportedOperations: string[];
  requiresCredentials: boolean;
  credentialFields: Array<{ key: string; label: string; placeholder: string; secret?: boolean }>;
}

export interface HostingAccountRecord {
  id: string;
  organizationId: string;
  clientId: string | null;
  provider: string;
  arrangement: 'byoh' | 'managed';
  accountLabel: string;
  planName: string;
  status: string;
  region: string;
  renewalDate: string | null;
  resourceLimitsJson: {
    diskGb?: number;
    bandwidthGb?: number;
    sitesLimit?: number;
    notes?: string;
  };
  monthlyCostCents: number;
  monthlyChargeCents: number;
  currency: string;
  maskedHint: string;
  connectionStatus: 'connected' | 'unverified' | 'error';
  lastVerifiedAt: string | null;
  hasCredentials?: boolean;
  capabilities?: HostingProviderCapability;
  createdAt: string;
  updatedAt: string;
}

export interface ManagedHostingPackageRecord {
  id: string;
  organizationId: string;
  name: string;
  description: string;
  cpuCores: number;
  ramGb: number;
  storageGb: number;
  bandwidthGb: number;
  maxWebsites: number;
  monthlyPriceCents: number;
  annualPriceCents: number;
  currency: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ServerRecord {
  id: string;
  organizationId: string;
  name: string;
  provider: string;
  ipAddress: string;
  operatingSystem: string;
  cpuModel: string;
  cpuCores: number;
  ramGb: number;
  storageGb: number;
  region: string;
  status: 'online' | 'degraded' | 'offline' | 'maintenance';
  agentTokenPrefix: string;
  cpuPercent: number;
  ramPercent: number;
  diskPercent: number;
  networkMbps: number;
  uptimeSeconds: number;
  lastHeartbeatAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ServerMetricRecord {
  id: string;
  organizationId: string;
  serverId: string;
  cpuPercent: number;
  ramPercent: number;
  diskPercent: number;
  networkMbps: number;
  uptimeSeconds: number;
  recordedAt: string;
}

export interface ServerMaintenanceRecord {
  id: string;
  organizationId: string;
  serverId: string;
  title: string;
  notes: string;
  status: 'scheduled' | 'completed';
  scheduledFor: string;
  completedAt: string | null;
  createdByProfileId: string | null;
  createdAt: string;
}

export interface DomainRecord {
  id: string;
  organizationId: string;
  clientId: string | null;
  websiteId: string | null;
  hostname: string;
  registrar: string;
  ownerName: string;
  ownerEmail: string | null;
  nameserversJson: string[];
  dnsRecordsJson: Array<{ type: string; name: string; value: string; ttl: number }>;
  verificationStatus: DomainPropagationStatus;
  sslStatus: 'active' | 'pending' | 'expiring' | 'expired';
  sslExpiresAt: string | null;
  expiresAt: string | null;
  autoRenew: boolean;
  lastCheckedAt: string | null;
  activityHistoryJson: Array<{ at: string; event: string; detail: string }>;
  createdAt: string;
  updatedAt: string;
}

export interface DeploymentPipelineRecord {
  id: string;
  organizationId: string;
  websiteId: string;
  environment: 'staging' | 'production';
  provider: string;
  repositoryUrl: string | null;
  branch: string;
  buildCommand: string;
  outputDirectory: string;
  previewUrl: string | null;
  lastStatus: 'idle' | 'building' | 'deployed' | 'failed' | 'rolled_back';
  lastCommitSha: string | null;
  lastDeployedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WebsiteBackupRecord {
  id: string;
  organizationId: string;
  websiteId: string;
  backupType: 'manual' | 'daily' | 'weekly';
  status: 'creating' | 'verifying' | 'verified' | 'failed' | 'restored';
  storageProvider: string;
  storageLocation: string;
  sizeBytes: number;
  checksumSha256: string;
  filesCount: number;
  retentionDays: number;
  verifiedAt: string | null;
  restoredAt: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface BackupScheduleRecord {
  id: string;
  organizationId: string;
  websiteId: string;
  frequency: 'manual' | 'daily' | 'weekly';
  retentionDays: number;
  offSiteTarget: string;
  isEnabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  updatedAt: string;
}

export interface SupportTicketRecord {
  id: string;
  organizationId: string;
  clientId: string | null;
  submittedByProfileId: string | null;
  subject: string;
  message: string;
  category: string;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  escalatedToPlatform: boolean;
  adminReply: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TicketMessageRecord {
  id: string;
  ticketId: string;
  organizationId: string;
  authorProfileId: string | null;
  authorName: string;
  authorRole: string;
  isInternalNote: boolean;
  message: string;
  createdAt: string;
}

export interface NotificationRecord {
  id: string;
  organizationId: string;
  recipientProfileId: string | null;
  clientId: string | null;
  type: 'payment' | 'uptime' | 'deployment' | 'backup' | 'domain' | 'ticket' | 'system';
  severity: 'info' | 'warning' | 'critical' | 'success';
  title: string;
  message: string;
  linkPath: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface WorkspaceAnalyticsResponse {
  currency: string;
  summary: {
    clientsTotal: number;
    activeClients: number;
    websitesTotal: number;
    activeWebsites: number;
    paidInvoicesTotalCents: number;
    pendingInvoicesTotalCents: number;
    succeededTransactionsCount: number;
    hostingAccountsCount: number;
    hostingMonthlyCostCents: number;
    hostingMonthlyChargeCents: number;
    serversCount: number;
    openTicketsCount: number;
    resolvedTicketsCount: number;
    uptimeRate: number;
  };
}

export type DiagnosticSeverity = 'critical' | 'high' | 'warning' | 'info';

export type DiagnosticCategory =
  | 'secret_leak'
  | 'html_bug'
  | 'mixed_content'
  | 'broken_asset'
  | 'js_bug'
  | 'empty_site'
  | 'deployment_stuck'
  | 'backup_stuck'
  | 'payment_reconcile'
  | 'security_block'
  | 'server_health'
  | 'uptime_ssl';

export interface DiagnosticFinding {
  id: string;
  category: DiagnosticCategory;
  severity: DiagnosticSeverity;
  entityType: 'website' | 'deployment' | 'backup' | 'payment' | 'security_block' | 'server' | 'domain';
  entityId: string;
  entityName: string;
  filePath?: string | null;
  title: string;
  description: string;
  autoFixable: boolean;
  fixed: boolean;
  fixSummary?: string | null;
}

export interface DiagnosticRunSummary {
  organizationId: string;
  autoFixRequested: boolean;
  aiPatchingAvailable: boolean;
  scannedAt: string;
  websitesScanned: number;
  filesScanned: number;
  issuesFound: number;
  issuesFixed: number;
  backupsCreated: number;
  findings: DiagnosticFinding[];
}

export interface AutoFixChangeRequestResult {
  requestId: string;
  websiteId: string;
  websiteName: string;
  status: 'resolved' | 'in_review';
  appliedChanges: boolean;
  aiUsed: boolean;
  aiConfigured: boolean;
  deterministicFixesApplied: number;
  filesModified: string[];
  backupId: string | null;
  summary: string;
}

export interface DiagnosticsOverviewResponse {
  scan: DiagnosticRunSummary;
  aiPatchingAvailable: boolean;
  openChangeRequests: Array<{
    id: string;
    websiteId: string;
    websiteName: string;
    clientId: string;
    clientBusiness: string;
    title: string;
    description: string;
    priority: string;
    status: string;
    adminResponse: string | null;
    createdAt: string;
    updatedAt: string;
  }>;
  repairHistory: Array<{
    id: string;
    action: string;
    entityType: string;
    entityId: string | null;
    websiteId: string | null;
    detailsJson: Record<string, unknown>;
    createdAt: string;
    actorName: string;
  }>;
  maintenanceHistory: Array<{
    id: string;
    websiteId: string;
    websiteName: string;
    title: string;
    category: string;
    notes: string;
    performedAt: string;
  }>;
}

export interface GuardianFindingRecord {
  id: string;
  category: 'malware' | 'breakage' | 'secret' | 'headers' | 'ssl' | 'exposure' | 'defacement';
  severity: 'critical' | 'high' | 'medium' | 'low';
  filePath: string | null;
  title: string;
  description: string;
  blocked: boolean;
}

export interface WebsiteSecurityScanRecord {
  id: string;
  organizationId: string;
  websiteId: string;
  websiteName?: string;
  triggerType: string;
  status: 'passed' | 'warning' | 'blocked' | 'rolled_back' | 'restored' | 'quarantined';
  score: number;
  malwareCount: number;
  breakageCount: number;
  headerScore: number;
  autoRolledBack: boolean;
  autoRestored?: boolean;
  findingsJson: GuardianFindingRecord[];
  summary: string;
  createdAt: string;
}

export interface WebsiteGuardianStatusResponse {
  guardianEnabled: boolean;
  autoRestoreEnabled?: boolean;
  isQuarantined: boolean;
  quarantineReason: string | null;
  securityScore: number;
  lastGuardianScanAt: string | null;
  lastGuardianSummary: string | null;
  hasVerifiedBaseline?: boolean;
  verifiedBaselineAt?: string | null;
  lastRestoredAt?: string | null;
  scans: WebsiteSecurityScanRecord[];
}

export interface GuardianOverviewResponse {
  metrics: {
    averageScore: number;
    protectedSitesCount: number;
    totalSitesCount: number;
    quarantinedCount: number;
    blockedPublishesCount: number;
    autoRollbacksCount: number;
    autoRestoredCount?: number;
  };
  sites: Array<{
    id: string;
    name: string;
    domain: string | null;
    liveUrl: string | null;
    status: string;
    hostingProvider: string;
    guardianEnabled: boolean;
    autoRestoreEnabled?: boolean;
    isQuarantined: boolean;
    quarantineReason: string | null;
    securityScore: number;
    lastGuardianScanAt: string | null;
    lastGuardianSummary: string | null;
    hasVerifiedBaseline?: boolean;
    verifiedBaselineAt?: string | null;
    lastRestoredAt?: string | null;
  }>;
  scans: WebsiteSecurityScanRecord[];
}
