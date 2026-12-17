import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Activity, AlertTriangle, CheckCircle2, Globe, RefreshCw, ShieldCheck } from 'lucide-react';
import { apiRequest } from '../../services/api.ts';
import type { PublicStatusPageResponse } from '../../types/index.ts';

export function StatusPage() {
  const { slug } = useParams<{ slug: string }>();
  const [data, setData] = useState<PublicStatusPageResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    if (!slug) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<PublicStatusPageResponse>(
        `/api/public/status/${encodeURIComponent(slug)}`,
        { skipCacheFallback: true }
      );
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Status page could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center px-6">
        <div className="flex items-center gap-3 text-sm text-slate-600">
          <span className="h-4 w-4 rounded-full border-2 border-slate-300 border-t-slate-900 animate-spin" />
          <span>Loading live service status…</span>
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center px-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-8 text-center space-y-4">
          <AlertTriangle className="w-8 h-8 text-amber-600 mx-auto" />
          <h1 className="text-xl font-bold text-slate-900">Status Page Unavailable</h1>
          <p className="text-sm text-slate-600">{error || 'No organization matched this status link.'}</p>
          <Link
            to="/"
            className="inline-flex items-center justify-center px-4 py-2 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
          >
            Go to WebManager Pro
          </Link>
        </div>
      </div>
    );
  }

  const { organization, overallStatus, summary, services, generatedAt } = data;
  const accentColor = organization.accentColor || '#1D4ED8';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-5xl mx-auto px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            {organization.brandLogoUrl ? (
              <img
                src={organization.brandLogoUrl}
                alt={organization.name}
                referrerPolicy="no-referrer"
                className="w-8 h-8 rounded object-contain border border-slate-200 bg-white shrink-0"
              />
            ) : (
              <div
                className="w-8 h-8 rounded flex items-center justify-center text-white text-xs font-bold shrink-0"
                style={{ backgroundColor: accentColor }}
              >
                {organization.name.slice(0, 2).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <p className="text-base font-bold text-slate-900 truncate">{organization.name}</p>
              <p className="text-xs text-slate-500">Live Website &amp; SSL Status</p>
            </div>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={loadStatus}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
            <Link
              to="/login"
              className="px-3.5 py-1.5 text-xs font-semibold text-white rounded-lg"
              style={{ backgroundColor: accentColor }}
            >
              Client Portal
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-6 py-10 space-y-8">
        {/* Overall Banner */}
        <div
          className={`p-6 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
            overallStatus === 'operational'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
              : overallStatus === 'partial_outage'
                ? 'bg-amber-50 border-amber-200 text-amber-950'
                : 'bg-red-50 border-red-200 text-red-950'
          }`}
        >
          <div className="flex items-center gap-3">
            {overallStatus === 'operational' ? (
              <CheckCircle2 className="w-6 h-6 text-emerald-700 shrink-0" />
            ) : (
              <AlertTriangle
                className={`w-6 h-6 shrink-0 ${
                  overallStatus === 'partial_outage' ? 'text-amber-700' : 'text-red-700'
                }`}
              />
            )}
            <div>
              <h1 className="text-lg font-bold">
                {overallStatus === 'operational'
                  ? 'All Systems Operational'
                  : overallStatus === 'partial_outage'
                    ? 'Partial Service Disruption'
                    : 'Major Service Disruption'}
              </h1>
              <p className="text-xs opacity-80 mt-0.5">
                {summary.operationalCount} of {summary.totalServices} tracked websites reporting healthy · Updated{' '}
                {new Date(generatedAt).toLocaleTimeString()}
              </p>
            </div>
          </div>
          {organization.supportEmail && (
            <a
              href={`mailto:${organization.supportEmail}`}
              className="text-xs font-semibold underline shrink-0"
            >
              Support: {organization.supportEmail}
            </a>
          )}
        </div>

        {/* Service Cards */}
        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
          <div className="px-6 py-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-slate-600" />
              <h2 className="text-sm font-bold text-slate-900">Monitored Websites</h2>
            </div>
            <span className="text-xs text-slate-500">Recent 30 check ticks</span>
          </div>

          {services.length === 0 ? (
            <div className="px-6 py-10 text-center text-sm text-slate-500">
              No active websites are published on this status page yet.
            </div>
          ) : (
            services.map((service) => (
              <div key={service.id} className="p-6 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Globe className="w-4 h-4 text-slate-500 shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-slate-900 truncate">{service.name}</p>
                      {service.hostname && (
                        <p className="text-xs font-mono text-slate-500 truncate">{service.hostname}</p>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    {service.responseTimeMs != null && (
                      <span className="font-mono text-slate-600">{service.responseTimeMs} ms</span>
                    )}
                    {service.sslExpiresAt && (
                      <span className="inline-flex items-center gap-1 text-slate-600 font-mono">
                        <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                        <span>SSL {new Date(service.sslExpiresAt).toLocaleDateString()}</span>
                      </span>
                    )}
                    <span className="font-mono font-semibold text-slate-800">{service.uptimePercent}%</span>
                    <span
                      className={`px-2 py-0.5 rounded font-semibold ${
                        service.status === 'up'
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : service.status === 'down'
                            ? 'bg-red-50 text-red-700 border border-red-200'
                            : 'bg-slate-100 text-slate-600 border border-slate-200'
                      }`}
                    >
                      {service.status === 'up'
                        ? 'Operational'
                        : service.status === 'down'
                          ? 'Outage'
                          : 'Pending Check'}
                    </span>
                  </div>
                </div>

                {/* History Bar */}
                {service.history.length > 0 && (
                  <div className="flex items-center gap-1 pt-1" aria-label="Recent uptime check ticks">
                    {service.history.map((tick, idx) => (
                      <div
                        key={`${tick.checkedAt}-${idx}`}
                        title={`${new Date(tick.checkedAt).toLocaleString()} · ${tick.isUp ? 'Up' : 'Down'}${
                          tick.responseTimeMs != null ? ` (${tick.responseTimeMs} ms)` : ''
                        }`}
                        className={`h-5 flex-1 rounded-xs ${
                          tick.isUp ? 'bg-emerald-500' : 'bg-red-500'
                        }`}
                      />
                    ))}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-5xl mx-auto px-6 py-4 flex items-center justify-between text-xs text-slate-500">
          <span>{organization.name} Status Portal</span>
          <Link to="/" className="hover:text-slate-800">
            Powered by WebManager Pro
          </Link>
        </div>
      </footer>
    </div>
  );
}
