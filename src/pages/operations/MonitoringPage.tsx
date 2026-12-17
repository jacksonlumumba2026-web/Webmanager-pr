import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, AlertTriangle, ExternalLink, RefreshCw, ShieldCheck } from 'lucide-react';
import { DashboardLayout } from '../../components/layouts/DashboardLayout.tsx';
import { StatusText } from '../../components/common/StatusText.tsx';
import { useAuth } from '../../context/AuthContext.tsx';
import { apiRequest } from '../../services/api.ts';
import type { UptimeCheckRecord, WebsiteRecord } from '../../types/index.ts';

interface MonitoringOverviewResponse {
  websites: WebsiteRecord[];
  checks: UptimeCheckRecord[];
  incidents: UptimeCheckRecord[];
  summary: {
    totalMonitored: number;
    upCount: number;
    downCount: number;
    uptimeRate: number;
  };
}

export function MonitoringPage() {
  const { organization } = useAuth();
  const [data, setData] = useState<MonitoringOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [runningAll, setRunningAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const res = await apiRequest<MonitoringOverviewResponse>('/api/monitoring/overview');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load monitoring data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleRunAll = async () => {
    setRunningAll(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        checkedCount: number;
        results: Array<{ websiteId: string; name: string; ok: boolean; status?: string; error?: string }>;
      }>('/api/monitoring/run-all', { method: 'POST' });
      const up = res.results.filter((r) => r.ok).length;
      setNotice(`Checked ${res.checkedCount} website(s): ${up} online, ${res.checkedCount - up} unreachable.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Health check sweep failed.');
    } finally {
      setRunningAll(false);
    }
  };

  const siteMap = new Map((data?.websites || []).map((w) => [w.id, w]));

  return (
    <DashboardLayout
      breadcrumbs={[{ label: 'Agency Console', to: '/dashboard' }, { label: 'Uptime & SSL Monitor' }]}
      action={
        <div className="flex items-center gap-2">
          {organization?.slug && (
            <Link
              to={`/status/${organization.slug}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              <span>Public Status Page</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </Link>
          )}
          <button
            type="button"
            disabled={runningAll}
            onClick={handleRunAll}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${runningAll ? 'animate-spin' : ''}`} />
            <span>{runningAll ? 'Running Health Sweep…' : 'Run All Checks'}</span>
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Uptime, Latency &amp; SSL Health</h1>
          <p className="text-sm text-slate-600 mt-1">
            Live HTTP response checks, latency measurements, SSL certificate expiry alerts, and workspace incident history.
          </p>
        </div>

        {error && (
          <div className="p-3 rounded-lg border border-red-200 bg-red-50 text-sm text-red-700">{error}</div>
        )}
        {notice && (
          <div className="p-3 rounded-lg border border-blue-200 bg-blue-50 text-sm text-blue-900">{notice}</div>
        )}

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-4 rounded-xl bg-white border border-slate-200">
            <p className="text-xs font-medium text-slate-500">Websites Monitored</p>
            <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
              {data?.summary.totalMonitored ?? 0}
            </p>
          </div>
          <div className="p-4 rounded-xl bg-white border border-slate-200">
            <p className="text-xs font-medium text-slate-500">Confirmed Online</p>
            <p className="text-2xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
              {data?.summary.upCount ?? 0}
            </p>
          </div>
          <div className="p-4 rounded-xl bg-white border border-slate-200">
            <p className="text-xs font-medium text-slate-500">Down / Attention</p>
            <p className={`text-2xl font-bold font-mono tabular-nums mt-1 ${(data?.summary.downCount ?? 0) > 0 ? 'text-red-700' : 'text-slate-900'}`}>
              {data?.summary.downCount ?? 0}
            </p>
          </div>
          <div className="p-4 rounded-xl bg-white border border-slate-200">
            <p className="text-xs font-medium text-slate-500">Workspace Uptime Rate</p>
            <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
              {data?.summary.uptimeRate ?? 100}%
            </p>
          </div>
        </div>

        {/* Website Health Matrix */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center gap-2">
            <Activity className="w-4 h-4 text-slate-500" />
            <h2 className="text-sm font-bold text-slate-900">Website Status &amp; SSL Expiration</h2>
          </div>
          {loading ? (
            <div className="p-6 text-sm text-slate-500">Loading uptime checks…</div>
          ) : (data?.websites || []).length === 0 ? (
            <div className="p-6 text-sm text-slate-500">No websites found in this workspace.</div>
          ) : (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="py-2.5 px-4">Website</th>
                  <th className="py-2.5 px-4">Target Endpoint</th>
                  <th className="py-2.5 px-4">Health</th>
                  <th className="py-2.5 px-4">Latency</th>
                  <th className="py-2.5 px-4">SSL Expiry</th>
                  <th className="py-2.5 px-4">Interval</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data?.websites || []).map((site) => (
                  <tr key={site.id} className="hover:bg-slate-50/50">
                    <td className="py-2.5 px-4">
                      <Link to={`/websites/${site.id}`} className="font-semibold text-slate-900 hover:text-blue-700">
                        {site.name}
                      </Link>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-600 truncate max-w-[240px]">
                      {site.liveUrl || (site.domain ? `https://${site.domain}` : 'Not published')}
                    </td>
                    <td className="py-2.5 px-4">
                      {site.lastUptimeStatus ? (
                        <StatusText status={site.lastUptimeStatus} />
                      ) : (
                        <span className="text-slate-400">Unchecked</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-700">
                      {site.lastResponseTimeMs != null ? `${site.lastResponseTimeMs} ms` : '—'}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-600">
                      {site.sslExpiresAt ? (
                        <span className="inline-flex items-center gap-1">
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                          <span>{new Date(site.sslExpiresAt).toLocaleDateString()}</span>
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-500">
                      {site.monitoringIntervalMinutes ?? 15}m
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* Incident Log */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600" />
            <h2 className="text-sm font-bold text-slate-900">Downtime Incidents</h2>
          </div>
          {(data?.incidents || []).length === 0 ? (
            <p className="p-5 text-xs text-slate-500">No recent downtime incidents recorded.</p>
          ) : (
            <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
              {(data?.incidents || []).map((inc) => (
                <div key={inc.id} className="px-5 py-3 flex items-center justify-between gap-4 text-xs">
                  <div>
                    <p className="font-semibold text-red-700">
                      {siteMap.get(inc.websiteId)?.name || inc.targetUrl} — {inc.errorMessage || `HTTP ${inc.httpStatus ?? 'error'}`}
                    </p>
                    <p className="font-mono text-slate-500">{inc.targetUrl}</p>
                  </div>
                  <span className="font-mono text-slate-500 shrink-0">
                    {new Date(inc.checkedAt).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </DashboardLayout>
  );
}
