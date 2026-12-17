import { useCallback, useEffect, useState } from 'react';
import { BarChart3, Download } from 'lucide-react';
import { DashboardLayout } from '../../components/layouts/DashboardLayout.tsx';
import { formatInvoiceMoney } from '../../components/billing/InvoiceModal.tsx';
import { useAuth } from '../../context/AuthContext.tsx';
import { apiRequest } from '../../services/api.ts';
import type { WorkspaceAnalyticsResponse } from '../../types/index.ts';

export function ReportsPage() {
  const { getAuthToken } = useAuth();
  const [data, setData] = useState<WorkspaceAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [downloadingType, setDownloadingType] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAnalytics = useCallback(async () => {
    try {
      const res = await apiRequest<WorkspaceAnalyticsResponse>('/api/reports/analytics');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load workspace analytics.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAnalytics();
  }, [loadAnalytics]);

  const handleExportCsv = async (type: 'invoices' | 'payments' | 'clients' | 'websites') => {
    setDownloadingType(type);
    setError(null);
    try {
      const token = await getAuthToken();
      const res = await fetch(`/api/reports/export-csv?type=${type}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('CSV export failed.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `webmanager-${type}-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export CSV.');
    } finally {
      setDownloadingType(null);
    }
  };

  const s = data?.summary;
  const currency = data?.currency || 'KES';
  const netHostingMarginCents = (s?.hostingMonthlyChargeCents || 0) - (s?.hostingMonthlyCostCents || 0);

  return (
    <DashboardLayout
      breadcrumbs={[{ label: 'Agency Console', to: '/dashboard' }, { label: 'Reports & Analytics' }]}
    >
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Workspace Analytics &amp; Exports</h1>
          <p className="text-sm text-slate-600 mt-1">
            Real-time agency billing totals, hosting margin performance, operational health metrics, and CSV data exports.
          </p>
        </div>

        {error && (
          <div className="p-3 rounded-lg border border-red-200 bg-red-50 text-sm text-red-700">{error}</div>
        )}

        {loading ? (
          <div className="p-6 bg-white border border-slate-200 rounded-xl text-sm text-slate-500">
            Calculating workspace analytics…
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-4 rounded-xl bg-white border border-slate-200">
                <p className="text-xs font-medium text-slate-500">Paid Client Invoices</p>
                <p className="text-2xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
                  {formatInvoiceMoney(s?.paidInvoicesTotalCents ?? 0, currency)}
                </p>
                <p className="text-[11px] text-slate-500 mt-1">
                  {s?.succeededTransactionsCount ?? 0} gateway payment(s)
                </p>
              </div>
              <div className="p-4 rounded-xl bg-white border border-slate-200">
                <p className="text-xs font-medium text-slate-500">Outstanding Receivables</p>
                <p className="text-2xl font-bold font-mono tabular-nums text-amber-700 mt-1">
                  {formatInvoiceMoney(s?.pendingInvoicesTotalCents ?? 0, currency)}
                </p>
              </div>
              <div className="p-4 rounded-xl bg-white border border-slate-200">
                <p className="text-xs font-medium text-slate-500">Monthly Hosting Margin</p>
                <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                  {formatInvoiceMoney(netHostingMarginCents, currency)}
                </p>
                <p className="text-[11px] text-slate-500 mt-1">
                  {s?.hostingAccountsCount ?? 0} connected account(s)
                </p>
              </div>
              <div className="p-4 rounded-xl bg-white border border-slate-200">
                <p className="text-xs font-medium text-slate-500">Fleet Uptime Rate</p>
                <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                  {s?.uptimeRate ?? 100}%
                </p>
                <p className="text-[11px] text-slate-500 mt-1">
                  {s?.serversCount ?? 0} registered server(s)
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex items-center gap-2 border-b border-slate-100 pb-2.5">
                  <BarChart3 className="w-4 h-4 text-slate-600" />
                  <h2 className="text-sm font-bold text-slate-900">Portfolio Breakdown</h2>
                </div>
                <dl className="divide-y divide-slate-100 text-sm">
                  <div className="py-2.5 flex justify-between">
                    <dt className="text-slate-600">Clients (Active / Total)</dt>
                    <dd className="font-mono font-semibold text-slate-900">
                      {s?.activeClients ?? 0} / {s?.clientsTotal ?? 0}
                    </dd>
                  </div>
                  <div className="py-2.5 flex justify-between">
                    <dt className="text-slate-600">Websites (Active / Total)</dt>
                    <dd className="font-mono font-semibold text-slate-900">
                      {s?.activeWebsites ?? 0} / {s?.websitesTotal ?? 0}
                    </dd>
                  </div>
                  <div className="py-2.5 flex justify-between">
                    <dt className="text-slate-600">Hosting Revenue vs. Cost</dt>
                    <dd className="font-mono font-semibold text-slate-900">
                      {formatInvoiceMoney(s?.hostingMonthlyChargeCents ?? 0, currency)} /{' '}
                      {formatInvoiceMoney(s?.hostingMonthlyCostCents ?? 0, currency)}
                    </dd>
                  </div>
                  <div className="py-2.5 flex justify-between">
                    <dt className="text-slate-600">Support Tickets (Open / Resolved)</dt>
                    <dd className="font-mono font-semibold text-slate-900">
                      {s?.openTicketsCount ?? 0} / {s?.resolvedTicketsCount ?? 0}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="border-b border-slate-100 pb-2.5">
                  <h2 className="text-sm font-bold text-slate-900">Downloadable CSV Reports</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Export workspace-isolated operational datasets for accounting, client reviews, and audits.
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {(
                    [
                      { key: 'invoices', label: 'Client Invoices CSV', desc: 'Invoice numbers, taxes, paid totals' },
                      { key: 'payments', label: 'Payment Transactions CSV', desc: 'Paystack & manual invoice records' },
                      { key: 'clients', label: 'Client Directory CSV', desc: 'Profiles, countries & retainers' },
                      { key: 'websites', label: 'Websites Inventory CSV', desc: 'Domains, providers & uptime' },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      disabled={downloadingType === item.key}
                      onClick={() => handleExportCsv(item.key)}
                      className="p-3.5 rounded-lg border border-slate-200 hover:border-slate-300 bg-slate-50/70 hover:bg-white text-left space-y-1 transition-colors"
                    >
                      <div className="flex items-center justify-between text-xs font-bold text-slate-900">
                        <span>{item.label}</span>
                        <Download className="w-3.5 h-3.5 text-slate-500" />
                      </div>
                      <p className="text-[11px] text-slate-500">{item.desc}</p>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </DashboardLayout>
  );
}
