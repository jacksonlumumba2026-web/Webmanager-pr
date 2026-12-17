import dns, { Resolver } from 'node:dns/promises';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { deploymentConfigs } from '../db/schema.ts';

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

export const GLOBAL_DNS_RESOLVERS = [
  {
    id: 'google',
    name: 'Google Public DNS',
    region: 'Global Anycast (US / EU / APAC)',
    ip: '8.8.8.8',
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare DNS',
    region: 'Global Edge Network',
    ip: '1.1.1.1',
  },
  {
    id: 'quad9',
    name: 'Quad9 DNS',
    region: 'Zurich / Global',
    ip: '9.9.9.9',
  },
  {
    id: 'opendns',
    name: 'Cisco OpenDNS',
    region: 'North America / Global',
    ip: '208.67.222.222',
  },
  {
    id: 'adguard',
    name: 'AdGuard DNS',
    region: 'Europe / Frankfurt',
    ip: '94.140.14.14',
  },
] as const;

const DOMAIN_REGEX = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

export function normalizeDomainHostname(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .split('?')[0]
    .split('#')[0]
    .replace(/:\d+$/, '')
    .replace(/\.+$/, '');
  if (!cleaned || !DOMAIN_REGEX.test(cleaned)) return null;
  return cleaned;
}

export function buildAcceptedTargets(targetHost: string, extraTargets: string[] = []): string[] {
  const normalizedTarget = targetHost.trim().toLowerCase().replace(/\.+$/, '');
  const set = new Set<string>();
  if (normalizedTarget) {
    set.add(normalizedTarget);
    if (normalizedTarget.startsWith('ais-dev-')) {
      set.add(normalizedTarget.replace(/^ais-dev-/, 'ais-pre-'));
    } else if (normalizedTarget.startsWith('ais-pre-')) {
      set.add(normalizedTarget.replace(/^ais-pre-/, 'ais-dev-'));
    }
  }
  for (const extra of extraTargets) {
    const clean = extra.trim().toLowerCase().replace(/\.+$/, '');
    if (clean) set.add(clean);
  }
  return Array.from(set);
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function matchesAcceptedTarget(cnameRecords: string[], acceptedTargets: string[]): boolean {
  return cnameRecords.some((cname) =>
    acceptedTargets.some(
      (target) => cname === target || cname.endsWith(`.${target}`) || cname.includes(target)
    )
  );
}

function normalizeCnameList(rawCnames: string[]): string[] {
  return Array.from(
    new Set(
      rawCnames
        .map((c) => String(c || '').trim().toLowerCase().replace(/\.+$/, ''))
        .filter(Boolean)
    )
  );
}

function normalizeARecordList(rawAs: string[]): string[] {
  return Array.from(new Set(rawAs.map((a) => String(a || '').trim()).filter(Boolean)));
}

function isVercelEdgeIp(ip: string): boolean {
  const clean = String(ip || '').trim();
  return (
    clean === '76.76.21.21' ||
    clean.startsWith('76.76.21.') ||
    clean.startsWith('64.29.17.') ||
    clean.startsWith('216.198.79.')
  );
}

function isDomainVerifiedForProvider(params: {
  cleanHost: string;
  cnameRecords: string[];
  aRecords: string[];
  acceptedTargets: string[];
  provider?: string | null;
}): boolean {
  const { cleanHost, cnameRecords, aRecords, acceptedTargets, provider } = params;
  if (matchesAcceptedTarget(cnameRecords, acceptedTargets)) {
    return true;
  }
  if (provider === 'vercel') {
    if (cleanHost.endsWith('.vercel.app') && aRecords.length > 0) {
      return true;
    }
    if (aRecords.some(isVercelEdgeIp)) {
      return true;
    }
  }
  return false;
}

export async function resolveDomainDnsRecords(
  hostname: string,
  targetHost: string,
  options?: { extraTargets?: string[]; timeoutMs?: number; provider?: string | null }
): Promise<DomainDnsSnapshot> {
  const cleanHost = normalizeDomainHostname(hostname);
  if (!cleanHost) {
    throw new Error('Invalid domain name');
  }

  const timeoutMs = options?.timeoutMs ?? 3500;
  const provider = options?.provider || null;
  const providerExtra =
    provider === 'vercel'
      ? ['cname.vercel-dns.com', 'vercel-dns.com', ...(options?.extraTargets || [])]
      : options?.extraTargets;
  const acceptedTargets = buildAcceptedTargets(targetHost, providerExtra);
  const preferredTarget =
    provider === 'vercel'
      ? 'cname.vercel-dns.com'
      : acceptedTargets.find((t) => t.startsWith('ais-pre-')) || acceptedTargets[0] || targetHost;

  const [rawCnames, rawAs] = await Promise.all([
    withTimeout(
      dns.resolveCname(cleanHost).catch(() => [] as string[]),
      timeoutMs,
      [] as string[]
    ),
    withTimeout(
      dns.resolve4(cleanHost).catch(() => [] as string[]),
      timeoutMs,
      [] as string[]
    ),
  ]);

  const cnameRecords = normalizeCnameList(rawCnames);
  const aRecords = normalizeARecordList(rawAs);

  const verified = isDomainVerifiedForProvider({
    cleanHost,
    cnameRecords,
    aRecords,
    acceptedTargets,
    provider,
  });
  const hasAnyDns = cnameRecords.length > 0 || aRecords.length > 0;
  const propagationStatus: DomainPropagationStatus = verified
    ? 'propagated'
    : hasAnyDns
      ? 'propagating'
      : 'not_configured';

  const message = verified
    ? provider === 'vercel'
      ? cnameRecords[0]
        ? `Verified: CNAME points to Vercel (${cnameRecords[0]})`
        : `Verified: Domain resolves on Vercel Edge (${aRecords.join(', ')})`
      : `Verified: CNAME points to ${cnameRecords[0] || preferredTarget}`
    : hasAnyDns
      ? provider === 'vercel'
        ? `DNS found (A: ${aRecords.join(', ') || 'none'}; CNAME: ${cnameRecords.join(', ') || 'none'}). For custom domains on Vercel, point an A record to 76.76.21.21 or CNAME to cname.vercel-dns.com.`
        : `DNS found (A: ${aRecords.join(', ') || 'none'}; CNAME: ${cnameRecords.join(', ') || 'none'}). Update CNAME to ${preferredTarget} when routing through WebManager Pro.`
      : `No public A or CNAME records found yet for ${cleanHost}.`;

  return {
    hostname: cleanHost,
    targetHost: preferredTarget,
    acceptedTargets,
    cnameRecords,
    aRecords,
    verified,
    propagationStatus,
    message,
    checkedAt: new Date().toISOString(),
  };
}

export async function runGlobalDnsPropagationCheck(
  hostname: string,
  targetHost: string,
  options?: { extraTargets?: string[]; timeoutMs?: number; provider?: string | null }
): Promise<DomainDnsSnapshot> {
  const cleanHost = normalizeDomainHostname(hostname);
  if (!cleanHost) {
    throw new Error('Invalid domain name');
  }

  const timeoutMs = options?.timeoutMs ?? 3000;
  const provider = options?.provider || null;
  const providerExtra =
    provider === 'vercel'
      ? ['cname.vercel-dns.com', 'vercel-dns.com', ...(options?.extraTargets || [])]
      : options?.extraTargets;
  const acceptedTargets = buildAcceptedTargets(targetHost, providerExtra);
  const preferredTarget =
    provider === 'vercel'
      ? 'cname.vercel-dns.com'
      : acceptedTargets.find((t) => t.startsWith('ais-pre-')) || acceptedTargets[0] || targetHost;

  const globalResolvers = await Promise.all(
    GLOBAL_DNS_RESOLVERS.map(async (resolverDef): Promise<GlobalDnsResolverResult> => {
      const resolver = new Resolver({ timeout: timeoutMs, tries: 1 });
      resolver.setServers([resolverDef.ip]);
      const startedAt = Date.now();
      let cnameErrCode: string | null = null;
      let aErrCode: string | null = null;

      const [rawCnames, rawAs] = await Promise.all([
        withTimeout(
          resolver.resolveCname(cleanHost).catch((err: NodeJS.ErrnoException) => {
            cnameErrCode = err?.code || 'ERR';
            return [] as string[];
          }),
          timeoutMs + 250,
          [] as string[]
        ),
        withTimeout(
          resolver.resolve4(cleanHost).catch((err: NodeJS.ErrnoException) => {
            aErrCode = err?.code || 'ERR';
            return [] as string[];
          }),
          timeoutMs + 250,
          [] as string[]
        ),
      ]);

      const latencyMs = Math.max(1, Date.now() - startedAt);
      const cnameRecords = normalizeCnameList(rawCnames);
      const aRecords = normalizeARecordList(rawAs);

      const isTimeoutOrNetworkErr =
        cnameRecords.length === 0 &&
        aRecords.length === 0 &&
        Boolean(cnameErrCode && ['ETIMEOUT', 'ECONNREFUSED', 'SERVFAIL'].includes(cnameErrCode)) &&
        Boolean(aErrCode && ['ETIMEOUT', 'ECONNREFUSED', 'SERVFAIL'].includes(aErrCode));

      const resolverVerified = isDomainVerifiedForProvider({
        cleanHost,
        cnameRecords,
        aRecords,
        acceptedTargets,
        provider,
      });
      const hasAny = cnameRecords.length > 0 || aRecords.length > 0;

      const status: GlobalDnsResolverResult['status'] = isTimeoutOrNetworkErr
        ? 'error'
        : resolverVerified
          ? 'propagated'
          : hasAny
            ? 'propagating'
            : 'not_configured';

      return {
        resolverId: resolverDef.id,
        resolverName: resolverDef.name,
        region: resolverDef.region,
        resolverIp: resolverDef.ip,
        status,
        cnameRecords,
        aRecords,
        latencyMs,
        error: isTimeoutOrNetworkErr ? cnameErrCode || aErrCode || 'Lookup timed out' : null,
      };
    })
  );

  const mergedCnames = Array.from(
    new Set(globalResolvers.flatMap((r) => r.cnameRecords))
  );
  const mergedAs = Array.from(new Set(globalResolvers.flatMap((r) => r.aRecords)));
  const propagatedCount = globalResolvers.filter((r) => r.status === 'propagated').length;
  const anyDnsCount = globalResolvers.filter(
    (r) => r.cnameRecords.length > 0 || r.aRecords.length > 0
  ).length;

  const verified = propagatedCount > 0 && propagatedCount === globalResolvers.filter((r) => r.status !== 'error').length
    ? true
    : propagatedCount > 0 &&
      isDomainVerifiedForProvider({
        cleanHost,
        cnameRecords: mergedCnames,
        aRecords: mergedAs,
        acceptedTargets,
        provider,
      });

  const propagationStatus: DomainPropagationStatus = verified
    ? 'propagated'
    : anyDnsCount > 0
      ? 'propagating'
      : 'not_configured';

  const message = verified
    ? `Global lookup: ${propagatedCount}/${globalResolvers.length} resolvers verified for ${provider === 'vercel' ? 'Vercel' : preferredTarget}.`
    : anyDnsCount > 0
      ? `Global lookup: ${propagatedCount}/${globalResolvers.length} resolvers match ${preferredTarget} (observed CNAME: ${mergedCnames.join(', ') || 'none'}; A: ${mergedAs.join(', ') || 'none'}).`
      : `No public A or CNAME records found across ${globalResolvers.length} global DNS resolvers for ${cleanHost}.`;

  return {
    hostname: cleanHost,
    targetHost: preferredTarget,
    acceptedTargets,
    cnameRecords: mergedCnames,
    aRecords: mergedAs,
    verified,
    propagationStatus,
    message,
    checkedAt: new Date().toISOString(),
    globalResolvers,
  };
}

async function persistDomainSnapshot(params: {
  websiteId: string;
  provider?: string | null;
  branch?: string | null;
  snapshot: DomainDnsSnapshot;
}): Promise<DomainDnsSnapshot> {
  const [existingCfg] = await db
    .select()
    .from(deploymentConfigs)
    .where(eq(deploymentConfigs.websiteId, params.websiteId));

  const resolvedProvider = existingCfg?.provider || params.provider || 'managed_hosting';
  const resolvedBranch =
    existingCfg?.branch ||
    params.branch ||
    (resolvedProvider === 'github_pages' ? 'gh-pages' : 'main');

  const checkedDate = new Date(params.snapshot.checkedAt);

  await db
    .insert(deploymentConfigs)
    .values({
      websiteId: params.websiteId,
      provider: resolvedProvider,
      branch: resolvedBranch,
      customDomain: params.snapshot.hostname,
      domainVerified: params.snapshot.verified,
      domainVerificationResult: params.snapshot.message,
      domainCheckedAt: checkedDate,
      domainDnsRecordsJson: params.snapshot,
    })
    .onConflictDoUpdate({
      target: deploymentConfigs.websiteId,
      set: {
        customDomain: params.snapshot.hostname,
        domainVerified: params.snapshot.verified,
        domainVerificationResult: params.snapshot.message,
        domainCheckedAt: checkedDate,
        domainDnsRecordsJson: params.snapshot,
        updatedAt: new Date(),
      },
    });

  return params.snapshot;
}

export async function verifyAndPersistWebsiteDomain(params: {
  websiteId: string;
  domain: string | null | undefined;
  provider?: string | null;
  branch?: string | null;
  targetHost: string;
  extraTargets?: string[];
  timeoutMs?: number;
}): Promise<DomainDnsSnapshot | null> {
  const cleanHost = normalizeDomainHostname(params.domain);
  if (!cleanHost) return null;

  const snapshot = await resolveDomainDnsRecords(cleanHost, params.targetHost, {
    extraTargets: params.extraTargets,
    timeoutMs: params.timeoutMs,
    provider: params.provider,
  });

  return persistDomainSnapshot({
    websiteId: params.websiteId,
    provider: params.provider,
    branch: params.branch,
    snapshot,
  });
}

export async function verifyAndPersistGlobalWebsiteDomain(params: {
  websiteId: string;
  domain: string | null | undefined;
  provider?: string | null;
  branch?: string | null;
  targetHost: string;
  extraTargets?: string[];
  timeoutMs?: number;
}): Promise<DomainDnsSnapshot | null> {
  const cleanHost = normalizeDomainHostname(params.domain);
  if (!cleanHost) return null;

  const snapshot = await runGlobalDnsPropagationCheck(cleanHost, params.targetHost, {
    extraTargets: params.extraTargets,
    timeoutMs: params.timeoutMs,
    provider: params.provider,
  });

  return persistDomainSnapshot({
    websiteId: params.websiteId,
    provider: params.provider,
    branch: params.branch,
    snapshot,
  });
}
