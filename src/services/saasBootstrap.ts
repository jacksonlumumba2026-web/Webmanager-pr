import { and, count, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { ensureTenantRlsPolicies } from '../db/rls.ts';
import {
  clients,
  organizationMembers,
  organizations,
  profiles,
  subscriptionPlans,
  websiteFiles,
  websites,
  workspaceSubscriptions,
} from '../db/schema.ts';

export const PLATFORM_OWNER_EMAIL = 'jacksonlumumba275@gmail.com';

const PLAN_STORAGE_LIMITS_MB: Record<string, number> = {
  free: 50,
  starter: 250,
  pro: 2048,
  business: 10240,
  enterprise: -1,
};

export function getPlanStorageLimitMb(planSlug: string): number {
  const normalized = (planSlug || '').trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(PLAN_STORAGE_LIMITS_MB, normalized)) {
    return PLAN_STORAGE_LIMITS_MB[normalized];
  }
  return 250;
}

const DEFAULT_PLANS = [
  {
    slug: 'free',
    name: 'Free',
    tagline: 'For solo exploration & first client launch',
    description: 'Start managing up to 2 websites with isolated client access and secret protection.',
    monthlyPriceCents: 0,
    annualPriceCents: 0,
    currency: 'KES',
    maxWebsites: 2,
    maxClients: 2,
    maxStaffSeats: 1,
    customPortalDomainAllowed: false,
    managedHostingIncluded: false,
    featuresJson: [
      'Up to 2 client websites',
      'Up to 2 client accounts',
      '1 workspace team seat',
      'Automated CNAME DNS verification',
      'Website secret vault protection',
    ],
    isActive: true,
    isPublic: true,
    sortOrder: 1,
  },
  {
    slug: 'starter',
    name: 'Starter',
    tagline: 'For freelancers & boutique studios',
    description: 'Accept online invoice payments in KES, manage multiple clients, and deploy with GitHub sync.',
    monthlyPriceCents: 120000,
    annualPriceCents: 1200000,
    currency: 'KES',
    maxWebsites: 10,
    maxClients: 10,
    maxStaffSeats: 3,
    customPortalDomainAllowed: false,
    managedHostingIncluded: false,
    featuresJson: [
      'Up to 10 client websites',
      'Up to 10 client portals',
      '3 agency team seats',
      'Paystack client checkout (KES)',
      'GitHub repository & Pages deployment',
    ],
    isActive: true,
    isPublic: true,
    sortOrder: 2,
  },
  {
    slug: 'pro',
    name: 'Pro',
    tagline: 'For growing web & marketing agencies',
    description: 'Unlock white-label branding, custom portal domains, and expanded client portfolios.',
    monthlyPriceCents: 380000,
    annualPriceCents: 3800000,
    currency: 'KES',
    maxWebsites: 50,
    maxClients: 50,
    maxStaffSeats: 10,
    customPortalDomainAllowed: true,
    managedHostingIncluded: false,
    featuresJson: [
      'Up to 50 active websites',
      'Up to 50 client accounts',
      '10 team seats with granular RBAC',
      'White-label colors, logo & custom domain',
      'Uptime & SSL monitoring + security shield',
    ],
    isActive: true,
    isPublic: true,
    sortOrder: 3,
  },
  {
    slug: 'business',
    name: 'Business',
    tagline: 'For scaling agencies & hosting resellers',
    description: 'High-capacity multi-site management, unlimited clients, and managed hosting automation.',
    monthlyPriceCents: 1000000,
    annualPriceCents: 10000000,
    currency: 'KES',
    maxWebsites: 250,
    maxClients: -1,
    maxStaffSeats: 30,
    customPortalDomainAllowed: true,
    managedHostingIncluded: true,
    featuresJson: [
      'Up to 250 active websites',
      'Unlimited client accounts',
      '30 agency & support seats',
      'Managed hosting & reseller billing ready',
      'Priority support & full audit trails',
    ],
    isActive: true,
    isPublic: true,
    sortOrder: 4,
  },
  {
    slug: 'enterprise',
    name: 'Enterprise',
    tagline: 'For global agency groups & networks',
    description: 'Unlimited websites, unlimited seats, dedicated tenant isolation, and priority SLA.',
    monthlyPriceCents: 3800000,
    annualPriceCents: 38000000,
    currency: 'KES',
    maxWebsites: -1,
    maxClients: -1,
    maxStaffSeats: -1,
    customPortalDomainAllowed: true,
    managedHostingIncluded: true,
    featuresJson: [
      'Unlimited websites & client portals',
      'Unlimited staff & workspace members',
      'PostgreSQL Row Level Security isolation',
      'Kenyan Shilling (KES) & multi-currency portals',
      'Dedicated onboarding & priority SLA',
    ],
    isActive: true,
    isPublic: true,
    sortOrder: 5,
  },
];

let bootstrapped = false;

export async function runSaasBootstrap(): Promise<void> {
  if (bootstrapped) return;

  try {
    // 1. Seed default subscription plans idempotently
    for (const plan of DEFAULT_PLANS) {
      await db
        .insert(subscriptionPlans)
        .values(plan)
        .onConflictDoNothing({ target: subscriptionPlans.slug });
    }

    const plans = await db.select().from(subscriptionPlans);
    for (const defaultPlan of DEFAULT_PLANS) {
      const existingPlan = plans.find((p) => p.slug === defaultPlan.slug);
      if (!existingPlan) continue;
      const isLegacyUsdDefault =
        existingPlan.currency === 'USD' &&
        ((defaultPlan.slug === 'free' && existingPlan.monthlyPriceCents === 0) ||
          (defaultPlan.slug === 'starter' && existingPlan.monthlyPriceCents === 900) ||
          (defaultPlan.slug === 'pro' && existingPlan.monthlyPriceCents === 2900) ||
          (defaultPlan.slug === 'business' && existingPlan.monthlyPriceCents === 7900) ||
          (defaultPlan.slug === 'enterprise' && existingPlan.monthlyPriceCents === 29900));
      if (isLegacyUsdDefault) {
        await db
          .update(subscriptionPlans)
          .set({
            currency: 'KES',
            monthlyPriceCents: defaultPlan.monthlyPriceCents,
            annualPriceCents: defaultPlan.annualPriceCents,
            description: defaultPlan.description,
            featuresJson: defaultPlan.featuresJson,
            updatedAt: new Date(),
          })
          .where(eq(subscriptionPlans.id, existingPlan.id));
        existingPlan.currency = 'KES';
        existingPlan.monthlyPriceCents = defaultPlan.monthlyPriceCents;
        existingPlan.annualPriceCents = defaultPlan.annualPriceCents;
      }
    }
    const starterPlan = plans.find((p) => p.slug === 'starter');
    if (
      starterPlan &&
      Array.isArray(starterPlan.featuresJson) &&
      starterPlan.featuresJson.some((f) => f.includes('Stripe') || f.includes('M-Pesa'))
    ) {
      await db
        .update(subscriptionPlans)
        .set({
          featuresJson: starterPlan.featuresJson.map((f) =>
            f.includes('Stripe') || f.includes('M-Pesa') ? 'Paystack client checkout (KES)' : f
          ),
          updatedAt: new Date(),
        })
        .where(eq(subscriptionPlans.id, starterPlan.id));
    }
    const freePlan = plans.find((p) => p.slug === 'free') || plans[0];
    const enterprisePlan = plans.find((p) => p.slug === 'enterprise') || freePlan;

    // 2. Promote platform owner account without altering existing workspace data
    const ownerEmail = (process.env.PLATFORM_OWNER_EMAIL || PLATFORM_OWNER_EMAIL).trim().toLowerCase();
    const [ownerProfile] = await db
      .select()
      .from(profiles)
      .where(sql`lower(${profiles.email}) = ${ownerEmail}`);

    if (ownerProfile && !ownerProfile.isPlatformAdmin) {
      await db
        .update(profiles)
        .set({
          isPlatformAdmin: true,
          emailVerified: true,
          updatedAt: new Date(),
        })
        .where(eq(profiles.id, ownerProfile.id));
    }

    // 3. Ensure every existing organization has an ownerProfileId & subscription
    if (freePlan) {
      const allOrgs = await db.select().from(organizations);
      const existingSubs = await db.select().from(workspaceSubscriptions);
      const subByOrgId = new Set(existingSubs.map((s) => s.organizationId));

      for (const org of allOrgs) {
        if (!org.ownerProfileId) {
          const admins = await db
            .select()
            .from(organizationMembers)
            .where(
              and(
                eq(organizationMembers.organizationId, org.id),
                inArray(organizationMembers.role, ['owner', 'super_admin', 'agency_admin'])
              )
            )
            .limit(1);
          if (admins[0]) {
            await db
              .update(organizations)
              .set({ ownerProfileId: admins[0].profileId, updatedAt: new Date() })
              .where(eq(organizations.id, org.id));
          }
        }

        if (!subByOrgId.has(org.id)) {
          const isJacksonStudio =
            org.name.toLowerCase().includes('jackson') ||
            (ownerProfile && org.ownerProfileId === ownerProfile.id);
          const chosenPlan = isJacksonStudio && enterprisePlan ? enterprisePlan : freePlan;

          await db
            .insert(workspaceSubscriptions)
            .values({
              organizationId: org.id,
              planId: chosenPlan.id,
              status: 'active',
              billingCycle: 'monthly',
              provider: isJacksonStudio ? 'manual' : 'free',
              currentPeriodStart: new Date(),
            })
            .onConflictDoNothing({ target: workspaceSubscriptions.organizationId });
        }
      }
    }

    // 4. Initialize PostgreSQL Row Level Security policies idempotently
    await ensureTenantRlsPolicies();

    bootstrapped = true;
  } catch (err) {
    console.error('SaaS bootstrap encountered an error:', err);
  }
}

export async function getWorkspaceUsage(organizationId: string) {
  const [
    [{ value: websitesCount }],
    [{ value: clientsCount }],
    [{ value: staffCount }],
    storageRows,
  ] = await Promise.all([
    db
      .select({ value: count() })
      .from(websites)
      .where(eq(websites.organizationId, organizationId)),
    db
      .select({ value: count() })
      .from(clients)
      .where(eq(clients.organizationId, organizationId)),
    db
      .select({ value: count() })
      .from(organizationMembers)
      .where(
        and(
          eq(organizationMembers.organizationId, organizationId),
          inArray(organizationMembers.role, [
            'owner',
            'super_admin',
            'agency_admin',
            'developer',
            'hosting_manager',
            'billing_manager',
            'support_staff',
            'staff',
          ])
        )
      ),
    db
      .select({
        totalBytes: sql<string>`coalesce(sum(coalesce(${websiteFiles.sizeBytes}, 0)), 0)`,
      })
      .from(websiteFiles)
      .innerJoin(websites, eq(websiteFiles.websiteId, websites.id))
      .where(eq(websites.organizationId, organizationId)),
  ]);

  return {
    websitesCount: Number(websitesCount || 0),
    clientsCount: Number(clientsCount || 0),
    staffCount: Number(staffCount || 0),
    storageUsedBytes: Number(storageRows[0]?.totalBytes || 0),
  };
}

export async function getWorkspaceSubscriptionSummary(organizationId: string) {
  await runSaasBootstrap();
  const rows = await db
    .select({
      subscription: workspaceSubscriptions,
      plan: subscriptionPlans,
    })
    .from(workspaceSubscriptions)
    .innerJoin(subscriptionPlans, eq(workspaceSubscriptions.planId, subscriptionPlans.id))
    .where(eq(workspaceSubscriptions.organizationId, organizationId))
    .limit(1);

  const usage = await getWorkspaceUsage(organizationId);

  if (rows.length > 0) {
    const maxStorageMb = getPlanStorageLimitMb(rows[0].plan.slug);
    return {
      subscription: rows[0].subscription,
      plan: { ...rows[0].plan, maxStorageMb },
      usage: { ...usage, maxStorageMb },
    };
  }

  const [freePlan] = await db
    .select()
    .from(subscriptionPlans)
    .where(eq(subscriptionPlans.slug, 'free'))
    .limit(1);

  if (!freePlan) {
    throw new Error('Default subscription plans are not initialized.');
  }

  const [created] = await db
    .insert(workspaceSubscriptions)
    .values({
      organizationId,
      planId: freePlan.id,
      status: 'active',
      billingCycle: 'monthly',
      provider: 'free',
      currentPeriodStart: new Date(),
    })
    .onConflictDoNothing({ target: workspaceSubscriptions.organizationId })
    .returning();

  const resolvedSub =
    created ||
    (
      await db
        .select()
        .from(workspaceSubscriptions)
        .where(eq(workspaceSubscriptions.organizationId, organizationId))
        .limit(1)
    )[0];

  const maxStorageMb = getPlanStorageLimitMb(freePlan.slug);
  return {
    subscription: resolvedSub,
    plan: { ...freePlan, maxStorageMb },
    usage: { ...usage, maxStorageMb },
  };
}

export async function checkWorkspaceStorageQuota(
  organizationId: string,
  additionalBytes: number
): Promise<{
  allowed: boolean;
  planName: string;
  planSlug: string;
  maxStorageMb: number;
  currentBytes: number;
  limitBytes: number;
  projectedBytes: number;
}> {
  const { plan, usage } = await getWorkspaceSubscriptionSummary(organizationId);
  const maxStorageMb = getPlanStorageLimitMb(plan.slug);
  const currentBytes = Number(usage.storageUsedBytes || 0);
  const delta = Math.max(0, Number(additionalBytes) || 0);
  const projectedBytes = currentBytes + delta;
  const limitBytes = maxStorageMb < 0 ? -1 : maxStorageMb * 1024 * 1024;
  return {
    allowed: limitBytes < 0 || projectedBytes <= limitBytes,
    planName: plan.name,
    planSlug: plan.slug,
    maxStorageMb,
    currentBytes,
    limitBytes,
    projectedBytes,
  };
}

export async function checkWorkspaceQuota(
  organizationId: string,
  resource: 'websites' | 'clients' | 'staff'
): Promise<{
  allowed: boolean;
  planName: string;
  planSlug: string;
  limit: number;
  currentCount: number;
}> {
  const { plan, usage } = await getWorkspaceSubscriptionSummary(organizationId);

  if (resource === 'websites') {
    const limit = plan.maxWebsites;
    return {
      allowed: limit < 0 || usage.websitesCount < limit,
      planName: plan.name,
      planSlug: plan.slug,
      limit,
      currentCount: usage.websitesCount,
    };
  }
  if (resource === 'clients') {
    const limit = plan.maxClients;
    return {
      allowed: limit < 0 || usage.clientsCount < limit,
      planName: plan.name,
      planSlug: plan.slug,
      limit,
      currentCount: usage.clientsCount,
    };
  }

  const limit = plan.maxStaffSeats;
  return {
    allowed: limit < 0 || usage.staffCount < limit,
    planName: plan.name,
    planSlug: plan.slug,
    limit,
    currentCount: usage.staffCount,
  };
}
