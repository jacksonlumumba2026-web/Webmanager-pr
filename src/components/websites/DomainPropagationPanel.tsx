import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Globe,
  Plus,
  RefreshCw,
  SearchCheck,
  X,
} from 'lucide-react';
import { apiRequest } from '../../services/api.ts';
import {
  subscribeWebsiteDomainStatuses,
  syncWebsiteDomainStatusToFirestore,
  type FirestoreDomainStatusRecord,
} from '../../services/firestoreDomainStatus.ts';
import type {
  DomainDnsSnapshot,
  DomainPropagationStatus,
  GlobalDnsResolverResult,
  WebsiteRecord,
} from '../../types/index.ts';

interface DomainPropagationPanelProps {
  websites: WebsiteRecord[];
  loading: boolean;
  onRefreshWebsites: () => Promise<void>;
  onAddWebsiteClick?: () => void;
}

type PropagationFilter = 'all' | DomainPropagationStatus;

const STATUS_META: Record<
  DomainPropagationStatus | 'error',
  { label: string; colorClass: string; icon: 'check' | 'clock' | 'warn' }
> = {
  propagated: {
    label: 'Propagated',
    colorClass: 'text-emerald-700',
    icon: 'check',
  },
  propagating: {
    label: 'Propagating',
    colorClass: 'text-amber-700',
    icon: 'clock',
  },
  not_configured: {
    label: 'Not configured',
    colorClass: 'text-red-700',
    icon: 'warn',
  },
  error: {
    label: 'Timeout',
    colorClass: 'text-slate-600',
    icon: 'warn',
  },
};

interface ConnectedDomainRow {
  website: WebsiteRecord;
  hostname: string;
  targetHost: string;
  cnameRecords: string[];
  aRecords: string[];
  verified: boolean;
  propagationStatus: DomainPropagationStatus;
  message: string;
  checkedAt: string | null;
  globalResolvers?: GlobalDnsResolverResult[];
}

function formatCheckedAt(iso: string | null): string {
  if (!iso) return 'Not checked yet';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Not checked yet';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function DomainPropagationPanel({
  websites,
  loading,
  onRefreshWebsites,
  onAddWebsiteClick,
}: DomainPropagationPanelProps) {
  const [filter, setFilter] = useState<PropagationFilter>('all');
  const [lookingUpIds, setLookingUpIds] = useState<Record<string, boolean>>({});
  const [runningGlobalAll, setRunningGlobalAll] = useState(false);
  const [selectedWebsiteId, setSelectedWebsiteId] = useState<string | null>(null);
  const [showGlobalResults, setShowGlobalResults] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [liveOverrides, setLiveOverrides] = useState<Record<string, DomainDnsSnapshot>>({});
  const [firestoreMap, setFirestoreMap] = useState<Record<string, FirestoreDomainStatusRecord>>({});

  useEffect(() => {
    const unsubscribe = subscribeWebsiteDomainStatuses(
      (records) => {
        setFirestoreMap(records);
      },
      (err) => {
        setError(err.message);
      }
    );
    return () => {
      if (unsubscribe) unsubscribe();
    };
  }, []);

  const connectedRows = useMemo<ConnectedDomainRow[]>(() => {
    const fallbackTarget =
      typeof window !== 'undefined' ? window.location.hostname : 'webmanager.app';

    const rows: ConnectedDomainRow[] = [];
    for (const site of websites) {
      const apiStatus = liveOverrides[site.id] ?? site.domainStatus ?? null;
      const fsStatus = firestoreMap[site.id];
      const hostname = (
        apiStatus?.hostname ||
        fsStatus?.hostname ||
        site.domain ||
        ''
      )
        .trim()
        .toLowerCase();

      if (!hostname) continue;

      const apiTime = apiStatus?.checkedAt ? Date.parse(apiStatus.checkedAt) : 0;
      const fsTime = fsStatus?.updatedAt ? Date.parse(fsStatus.updatedAt) : 0;
      const preferFirestore = Boolean(fsStatus && fsStatus.hostname === hostname && fsTime > apiTime);

      const propagationStatus: DomainPropagationStatus = preferFirestore
        ? fsStatus!.propagationStatus
        : apiStatus?.propagationStatus || 'not_configured';

      const cnameRecords = preferFirestore
        ? fsStatus!.cnameRecords
        : apiStatus?.cnameRecords || [];

      const aRecords = preferFirestore ? fsStatus!.aRecords : apiStatus?.aRecords || [];

      const targetHost =
        (preferFirestore ? fsStatus!.targetHost : apiStatus?.targetHost) || fallbackTarget;

      const verified = preferFirestore ? fsStatus!.verified : Boolean(apiStatus?.verified);

      const message =
        (preferFirestore ? fsStatus!.message : apiStatus?.message) ||
        `Point a CNAME record from ${hostname} to ${targetHost}.`;

      const checkedAt =
        (preferFirestore ? fsStatus!.updatedAt : apiStatus?.checkedAt) || null;

      rows.push({
        website: site,
        hostname,
        targetHost,
        cnameRecords,
        aRecords,
        verified,
        propagationStatus,
        message,
        checkedAt,
        globalResolvers: apiStatus?.globalResolvers,
      });
    }
    return rows;
  }, [websites, liveOverrides, firestoreMap]);

  const counts = useMemo(() => {
    let propagated = 0;
    let propagating = 0;
    let notConfigured = 0;
    for (const row of connectedRows) {
      if (row.propagationStatus === 'propagated') propagated += 1;
      else if (row.propagationStatus === 'propagating') propagating += 1;
      else notConfigured += 1;
    }
    return {
      total: connectedRows.length,
      propagated,
      propagating,
      notConfigured,
    };
  }, [connectedRows]);

  const filteredRows = useMemo(() => {
    if (filter === 'all') return connectedRows;
    return connectedRows.filter((row) => row.propagationStatus === filter);
  }, [connectedRows, filter]);

  const inspectedRow = useMemo(() => {
    if (!showGlobalResults || connectedRows.length === 0) return null;
    if (selectedWebsiteId) {
      const match = connectedRows.find((r) => r.website.id === selectedWebsiteId);
      if (match) return match;
    }
    return connectedRows.find((r) => (r.globalResolvers?.length ?? 0) > 0) || connectedRows[0];
  }, [showGlobalResults, connectedRows, selectedWebsiteId]);

  const runGlobalLookupForRow = async (row: ConnectedDomainRow) => {
    setLookingUpIds((prev) => ({ ...prev, [row.website.id]: true }));
    setError(null);
    try {
      const res = await apiRequest<{
        verified: boolean;
        propagationStatus: DomainPropagationStatus;
        hostname: string;
        targetHost: string;
        acceptedTargets?: string[];
        cnameRecords: string[];
        aRecords: string[];
        message: string;
        checkedAt: string;
        globalResolvers: GlobalDnsResolverResult[];
      }>(`/api/websites/${row.website.id}/dns-propagation`, {
        method: 'POST',
        body: JSON.stringify({ domain: row.hostname }),
      });

      const snapshot: DomainDnsSnapshot = {
        hostname: res.hostname,
        targetHost: res.targetHost,
        acceptedTargets: res.acceptedTargets || [res.targetHost],
        cnameRecords: res.cnameRecords || [],
        aRecords: res.aRecords || [],
        verified: res.verified,
        propagationStatus: res.propagationStatus,
        message: res.message,
        checkedAt: res.checkedAt || new Date().toISOString(),
        globalResolvers: res.globalResolvers || [],
      };

      setLiveOverrides((prev) => ({ ...prev, [row.website.id]: snapshot }));

      try {
        await syncWebsiteDomainStatusToFirestore({
          websiteId: row.website.id,
          organizationId: row.website.organizationId,
          domainStatus: snapshot,
        });
      } catch (fsErr) {
        console.warn('Firestore domain sync skipped or denied:', fsErr);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to run global DNS lookup for ${row.hostname}.`);
    } finally {
      setLookingUpIds((prev) => ({ ...prev, [row.website.id]: false }));
    }
  };

  const handleGlobalLookupOne = async (row: ConnectedDomainRow) => {
    setSelectedWebsiteId(row.website.id);
    setShowGlobalResults(true);
    await runGlobalLookupForRow(row);
    await onRefreshWebsites();
  };

  const handleRunGlobalLookupAll = async () => {
    if (connectedRows.length === 0) return;
    setRunningGlobalAll(true);
    setError(null);
    setShowGlobalResults(true);
    if (!selectedWebsiteId && connectedRows[0]) {
      setSelectedWebsiteId(connectedRows[0].website.id);
    }
    try {
      await Promise.all(connectedRows.map((row) => runGlobalLookupForRow(row)));
      await onRefreshWebsites();
    } finally {
      setRunningGlobalAll(false);
    }
  };

  const handleCopyTarget = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 1800);
    } catch {
      // Clipboard API unavailable
    }
  };

  const activeResolvers = inspectedRow?.globalResolvers || [];
  const activePropagatedCount = activeResolvers.filter((r) => r.status === 'propagated').length;
  const activeIsLoading =
    runningGlobalAll || (inspectedRow ? Boolean(lookingUpIds[inspectedRow.website.id]) : false);

  return (
    <section
      aria-labelledby="domain-propagation-heading"
      className="bg-white border border-slate-200 rounded-xl overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Globe className="w-4 h-4 text-slate-700 shrink-0" />
            <h2 id="domain-propagation-heading" className="text-base font-bold text-slate-900">
              Domain Propagation &amp; CNAME Records
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 tabular-nums">
            <span>{counts.total} connected</span>
            <span aria-hidden="true">·</span>
            <span className="text-emerald-700 font-medium">{counts.propagated} propagated</span>
            <span aria-hidden="true">·</span>
            <span className="text-amber-700 font-medium">{counts.propagating} propagating</span>
            <span aria-hidden="true">·</span>
            <span className="text-slate-600">{counts.notConfigured} unconfigured</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div
            role="tablist"
            aria-label="Filter connected domains by propagation status"
            className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto"
          >
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'propagated', label: 'Propagated' },
                { id: 'propagating', label: 'Propagating' },
                { id: 'not_configured', label: 'Not configured' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={filter === tab.id}
                onClick={() => setFilter(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  filter === tab.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {connectedRows.length > 0 && (
            <button
              type="button"
              disabled={runningGlobalAll}
              onClick={handleRunGlobalLookupAll}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {runningGlobalAll ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : (
                <SearchCheck className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{runningGlobalAll ? 'Checking Global DNS...' : 'Run Global DNS Lookup'}</span>
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="mx-5 mt-4 p-3 rounded-lg border border-red-200 bg-red-50 text-xs text-red-700">
          {error}
        </div>
      )}

      {loading ? (
        <div className="divide-y divide-slate-100">
          {[0, 1, 2].map((idx) => (
            <div key={idx} className="px-5 py-3.5 flex items-center justify-between gap-4">
              <div className="space-y-2 flex-1">
                <div className="h-4 w-44 bg-slate-100 rounded animate-pulse" />
                <div className="h-3 w-28 bg-slate-100 rounded animate-pulse" />
              </div>
              <div className="h-4 w-32 bg-slate-100 rounded animate-pulse" />
              <div className="h-4 w-48 bg-slate-100 rounded animate-pulse hidden md:block" />
              <div className="h-8 w-24 bg-slate-100 rounded-lg animate-pulse" />
            </div>
          ))}
        </div>
      ) : connectedRows.length === 0 ? (
        <div className="p-8 text-center space-y-3">
          <p className="text-sm text-slate-600">
            No custom domains connected yet. When you create a website with a domain, CNAME
            verification runs automatically and propagation details appear here.
          </p>
          {onAddWebsiteClick && (
            <button
              type="button"
              onClick={onAddWebsiteClick}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Website with Domain</span>
            </button>
          )}
        </div>
      ) : filteredRows.length === 0 ? (
        <div className="p-8 text-center space-y-3">
          <p className="text-sm text-slate-600">
            No connected domains match the selected propagation status.
          </p>
          <button
            type="button"
            onClick={() => setFilter('all')}
            className="px-3.5 py-2 text-xs font-semibold text-slate-900 border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            Show all domains
          </button>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                <th className="py-2.5 px-5">Connected Domain</th>
                <th className="py-2.5 px-4">Propagation Status</th>
                <th className="py-2.5 px-4">Observed CNAME Records</th>
                <th className="py-2.5 px-4">Required Target</th>
                <th className="py-2.5 px-5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filteredRows.map((row) => {
                const meta = STATUS_META[row.propagationStatus];
                const isLookingUp = Boolean(lookingUpIds[row.website.id]);
                const copyKey = `target:${row.website.id}`;
                const copied = copiedKey === copyKey;
                const isSelected = showGlobalResults && inspectedRow?.website.id === row.website.id;

                return (
                  <tr
                    key={row.website.id}
                    className={`align-top transition-colors ${
                      isSelected ? 'bg-slate-50' : 'hover:bg-slate-50/70'
                    }`}
                  >
                    <td className="py-3 px-5">
                      <p className="font-mono text-xs font-semibold text-slate-900 break-all">
                        {row.hostname}
                      </p>
                      <div className="mt-1 flex items-center gap-1.5 text-xs text-slate-500">
                        <Link
                          to={`/websites/${row.website.id}`}
                          className="font-medium text-blue-700 hover:underline truncate max-w-[180px]"
                        >
                          {row.website.name}
                        </Link>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize whitespace-nowrap">
                          {row.website.hostingProvider === 'managed_hosting'
                            ? 'WebManager Hosted'
                            : row.website.hostingProvider.replace('_', ' ')}
                        </span>
                      </div>
                    </td>

                    <td className="py-3 px-4">
                      <div className="space-y-1">
                        <span
                          className={`inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap ${meta.colorClass}`}
                        >
                          {meta.icon === 'check' && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                          {meta.icon === 'clock' && <Clock className="w-3.5 h-3.5 shrink-0" />}
                          {meta.icon === 'warn' && <AlertTriangle className="w-3.5 h-3.5 shrink-0" />}
                          <span>{meta.label}</span>
                        </span>
                        <p className="text-[11px] font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          Checked {formatCheckedAt(row.checkedAt)}
                        </p>
                      </div>
                    </td>

                    <td className="py-3 px-4 max-w-xs">
                      {row.cnameRecords.length > 0 ? (
                        <div className="space-y-1">
                          {row.cnameRecords.map((cname) => (
                            <p
                              key={cname}
                              className="font-mono text-xs text-slate-900 break-all"
                            >
                              {cname}
                            </p>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-slate-500">No CNAME record detected</p>
                      )}
                      {row.aRecords.length > 0 && (
                        <p className="mt-1 font-mono text-[11px] tabular-nums text-slate-500 break-all">
                          A: {row.aRecords.join(', ')}
                        </p>
                      )}
                    </td>

                    <td className="py-3 px-4 max-w-xs">
                      <div className="flex items-center gap-2">
                        <code className="font-mono text-xs text-slate-700 break-all">
                          {row.targetHost}
                        </code>
                        <button
                          type="button"
                          onClick={() => handleCopyTarget(copyKey, row.targetHost)}
                          aria-label={`Copy CNAME target for ${row.hostname}`}
                          className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100 shrink-0"
                        >
                          {copied ? (
                            <Check className="w-3.5 h-3.5 text-emerald-700" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </td>

                    <td className="py-3 px-5 text-right whitespace-nowrap">
                      <button
                        type="button"
                        disabled={isLookingUp || runningGlobalAll}
                        onClick={() => handleGlobalLookupOne(row)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-900 border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap shrink-0"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${isLookingUp ? 'animate-spin' : ''}`}
                        />
                        <span>{isLookingUp ? 'Checking...' : 'Check Propagation'}</span>
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {showGlobalResults && inspectedRow && (
        <div className="border-t border-slate-200 bg-slate-50/40">
          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold text-slate-900">
                  Global DNS Lookup Results
                </h3>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <span className="font-mono text-xs font-semibold text-slate-700">
                  {inspectedRow.hostname}
                </span>
              </div>
              <p className="text-xs text-slate-600 tabular-nums">
                {activeIsLoading
                  ? 'Querying public DNS resolvers across global regions...'
                  : activeResolvers.length > 0
                    ? `${activePropagatedCount} of ${activeResolvers.length} global resolvers pointing CNAME to ${inspectedRow.targetHost}`
                    : 'Run a check to inspect CNAME and A records across 5 global resolvers.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {connectedRows.length > 1 && (
                <select
                  aria-label="Select domain to inspect global DNS lookup results"
                  value={inspectedRow.website.id}
                  onChange={(e) => setSelectedWebsiteId(e.target.value)}
                  className="px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-lg text-slate-900"
                >
                  {connectedRows.map((row) => (
                    <option key={row.website.id} value={row.website.id}>
                      {row.hostname}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                disabled={activeIsLoading}
                onClick={() => handleGlobalLookupOne(inspectedRow)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-900 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${activeIsLoading ? 'animate-spin' : ''}`} />
                <span>{activeIsLoading ? 'Looking up...' : 'Re-run Lookup'}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowGlobalResults(false)}
                aria-label="Hide global DNS lookup results"
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {activeIsLoading && activeResolvers.length === 0 ? (
            <div className="divide-y divide-slate-100 bg-white">
              {[0, 1, 2, 3, 4].map((idx) => (
                <div key={idx} className="px-5 py-3 flex items-center justify-between gap-4">
                  <div className="h-4 w-40 bg-slate-100 rounded animate-pulse" />
                  <div className="h-4 w-24 bg-slate-100 rounded animate-pulse" />
                  <div className="h-4 w-36 bg-slate-100 rounded animate-pulse hidden sm:block" />
                  <div className="h-4 w-14 bg-slate-100 rounded animate-pulse" />
                </div>
              ))}
            </div>
          ) : activeResolvers.length === 0 ? (
            <div className="p-6 bg-white text-center space-y-3">
              <p className="text-xs text-slate-600">
                No multi-resolver results recorded yet for {inspectedRow.hostname}.
              </p>
              <button
                type="button"
                onClick={() => handleGlobalLookupOne(inspectedRow)}
                className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap"
              >
                Run Lookup for {inspectedRow.hostname}
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto bg-white">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                    <th className="py-2.5 px-5">DNS Resolver &amp; Region</th>
                    <th className="py-2.5 px-4">Propagation Status</th>
                    <th className="py-2.5 px-4">CNAME Record</th>
                    <th className="py-2.5 px-4">A Records</th>
                    <th className="py-2.5 px-5 text-right">Latency</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {activeResolvers.map((resolver) => {
                    const rMeta = STATUS_META[resolver.status];
                    return (
                      <tr key={resolver.resolverId} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-5">
                          <p className="font-semibold text-slate-900">{resolver.resolverName}</p>
                          <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                            {resolver.resolverIp} · {resolver.region}
                          </p>
                        </td>
                        <td className="py-2.5 px-4">
                          <span
                            className={`inline-flex items-center gap-1.5 font-semibold whitespace-nowrap ${rMeta.colorClass}`}
                          >
                            {rMeta.icon === 'check' && (
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            )}
                            {rMeta.icon === 'clock' && <Clock className="w-3.5 h-3.5 shrink-0" />}
                            {rMeta.icon === 'warn' && (
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            )}
                            <span>{rMeta.label}</span>
                          </span>
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-800 break-all">
                          {resolver.cnameRecords.length > 0
                            ? resolver.cnameRecords.join(', ')
                            : resolver.error
                              ? `Lookup error (${resolver.error})`
                              : '—'}
                        </td>
                        <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600 break-all">
                          {resolver.aRecords.length > 0 ? resolver.aRecords.join(', ') : '—'}
                        </td>
                        <td className="py-2.5 px-5 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {resolver.latencyMs} ms
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
