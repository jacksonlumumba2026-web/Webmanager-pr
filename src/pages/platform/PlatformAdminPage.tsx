import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Building2,
  CreditCard,
  Crown,
  Globe,
  Megaphone,
  PauseCircle,
  PlayCircle,
  Search,
  Settings2,
  ShieldAlert,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { DashboardLayout } from '../../components/layouts/DashboardLayout.tsx';
import { StatusText } from '../../components/common/StatusText.tsx';
import { formatInvoiceMoney } from '../../components/billing/InvoiceModal.tsx';
import { apiRequest } from '../../services/api.ts';
import type {
  GlobalAnnouncementRecord,
  PaymentGatewaySummary,
  PaymentProviderId,
  PaymentTransactionRecord,
  PlatformOverviewResponse,
  PlatformTenantRecord,
  SecurityBlockRecord,
  SecurityEventRecord,
  SubscriptionPlanRecord,
} from '../../types/index.ts';

type PlatformTab = 'overview' | 'tenants' | 'plans' | 'gateways' | 'announcements';

export function PlatformAdminPage() {
  const [activeTab, setActiveTab] = useState<PlatformTab>('overview');
  const [overview, setOverview] = useState<PlatformOverviewResponse | null>(null);
  const [tenants, setTenants] = useState<PlatformTenantRecord[]>([]);
  const [plans, setPlans] = useState<SubscriptionPlanRecord[]>([]);
  const [gateways, setGateways] = useState<PaymentGatewaySummary[]>([]);
  const [transactions, setTransactions] = useState<PaymentTransactionRecord[]>([]);
  const [announcements, setAnnouncements] = useState<GlobalAnnouncementRecord[]>([]);
  const [securityData, setSecurityData] = useState<{
    events: SecurityEventRecord[];
    blocks: SecurityBlockRecord[];
  } | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tenantSearch, setTenantSearch] = useState('');

  // Suspend modal
  const [suspendTarget, setSuspendTarget] = useState<PlatformTenantRecord | null>(null);
  const [suspendReason, setSuspendReason] = useState('');

  // Announcement composer
  const [annTitle, setAnnTitle] = useState('');
  const [annMessage, setAnnMessage] = useState('');
  const [annSeverity, setAnnSeverity] = useState<'info' | 'warning' | 'critical' | 'success'>('info');
  const [annAudience, setAnnAudience] = useState<'all' | 'admins' | 'clients'>('all');

  // Gateway modal
  const [editingGw, setEditingGw] = useState<PaymentProviderId | null>(null);
  const [gwEnabled, setGwEnabled] = useState(true);
  const [gwMode, setGwMode] = useState<'sandbox' | 'live'>('sandbox');
  const [gwPublicKey, setGwPublicKey] = useState('');
  const [gwSecretKey, setGwSecretKey] = useState('');

  const loadAll = useCallback(async () => {
    try {
      const [ov, tn, pl, gw, tx, an, sec] = await Promise.all([
        apiRequest<PlatformOverviewResponse>('/api/platform/overview'),
        apiRequest<PlatformTenantRecord[]>('/api/platform/tenants'),
        apiRequest<SubscriptionPlanRecord[]>('/api/platform/plans'),
        apiRequest<PaymentGatewaySummary[]>('/api/platform/gateways'),
        apiRequest<PaymentTransactionRecord[]>('/api/platform/transactions'),
        apiRequest<GlobalAnnouncementRecord[]>('/api/platform/announcements'),
        apiRequest<{ events: SecurityEventRecord[]; blocks: SecurityBlockRecord[] }>(
          '/api/platform/security'
        ),
      ]);
      setOverview(ov);
      setTenants(tn);
      setPlans(pl);
      setGateways(gw);
      setTransactions(tx);
      setAnnouncements(an);
      setSecurityData(sec);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Platform Super Admin data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const filteredTenants = useMemo(() => {
    const q = tenantSearch.trim().toLowerCase();
    if (!q) return tenants;
    return tenants.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.slug.toLowerCase().includes(q) ||
        (t.ownerEmail || '').toLowerCase().includes(q)
    );
  }, [tenants, tenantSearch]);

  const handleToggleTenantStatus = async (
    tenant: PlatformTenantRecord,
    nextStatus: 'active' | 'suspended',
    reason?: string
  ) => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/platform/tenants/${tenant.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus, suspensionReason: reason }),
      });
      setSuspendTarget(null);
      setSuspendReason('');
      setNotice(`Workspace "${tenant.name}" updated to ${nextStatus}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update workspace status.');
    }
  };

  const handleAssignTenantPlan = async (tenantId: string, planSlug: string) => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/platform/tenants/${tenantId}`, {
        method: 'PATCH',
        body: JSON.stringify({ planSlug }),
      });
      setNotice(`Workspace assigned to ${planSlug.toUpperCase()} plan.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to assign plan.');
    }
  };

  const handleUpdatePlan = async (plan: SubscriptionPlanRecord, patch: Partial<SubscriptionPlanRecord>) => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/platform/plans/${plan.id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      setNotice(`Updated plan "${plan.name}".`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update plan.');
    }
  };

  const handleCreateAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/platform/announcements', {
        method: 'POST',
        body: JSON.stringify({
          title: annTitle,
          message: annMessage,
          severity: annSeverity,
          targetAudience: annAudience,
        }),
      });
      setAnnTitle('');
      setAnnMessage('');
      setNotice('Global announcement published.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to publish announcement.');
    }
  };

  const handleSavePlatformGateway = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingGw) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/platform/gateways/${editingGw}`, {
        method: 'PUT',
        body: JSON.stringify({
          isEnabled: gwEnabled,
          mode: gwMode,
          publicKey: gwPublicKey,
          credentials: {
            secretKey: gwSecretKey,
            publicKey: gwPublicKey,
          },
        }),
      });
      setEditingGw(null);
      setNotice('Platform PAYSTACK credentials saved securely.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save platform gateway.');
    }
  };

  const m = overview?.metrics;

  return (
    <DashboardLayout
      breadcrumbs={[
        { label: 'Platform Super Admin', to: '/platform' },
        { label: 'Commercial SaaS Control Plane' },
      ]}
    >
      <div className="space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Crown className="w-5 h-5 text-blue-700" />
              <h1 className="text-2xl font-bold text-slate-900">Platform Super Admin Console</h1>
            </div>
            <p className="text-sm text-slate-600 mt-1">
              Global governance for WebManager Pro subscribers, tenants, recurring revenue, payment
              gateways, and platform health.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 border border-slate-200 rounded-lg overflow-x-auto self-start">
            {(
              [
                ['overview', 'Overview & MRR'],
                ['tenants', 'Tenants'],
                ['plans', 'Plans & Quotas'],
                ['gateways', 'Platform Gateways'],
                ['announcements', 'Announcements & Alerts'],
              ] as Array<[PlatformTab, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap ${
                  activeTab === key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div className="p-3 rounded-lg border border-red-200 bg-red-50 text-sm text-red-700">
            {error}
          </div>
        )}
        {notice && (
          <div className="p-3 rounded-lg border border-emerald-200 bg-emerald-50 text-sm text-emerald-700">
            {notice}
          </div>
        )}

        {loading ? (
          <div className="p-10 bg-white border border-slate-200 rounded-xl text-sm text-slate-500">
            Loading platform telemetry…
          </div>
        ) : (
          <>
            {activeTab === 'overview' && m && (
              <div className="space-y-6">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="p-5 rounded-xl bg-white border border-slate-200">
                    <p className="text-xs font-medium text-slate-500">Monthly Recurring Revenue</p>
                    <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                      {formatInvoiceMoney(m.mrrCents, 'KES')}
                    </p>
                    <p className="text-xs font-mono text-slate-500 mt-1">
                      ARR: {formatInvoiceMoney(m.arrCents, 'KES')}
                    </p>
                  </div>
                  <div className="p-5 rounded-xl bg-white border border-slate-200">
                    <p className="text-xs font-medium text-slate-500">Workspaces &amp; Subscribers</p>
                    <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                      {m.totalWorkspaces}
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      {m.paidSubscribers} paid · {m.freeSubscribers} free · {m.cancelledSubscribers} cancelled
                    </p>
                  </div>
                  <div className="p-5 rounded-xl bg-white border border-slate-200">
                    <p className="text-xs font-medium text-slate-500">Users &amp; Managed Assets</p>
                    <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                      {m.totalUsers} users
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      {m.totalManagedWebsites} websites · {m.totalManagedClients} clients
                    </p>
                  </div>
                  <div className="p-5 rounded-xl bg-white border border-slate-200">
                    <p className="text-xs font-medium text-slate-500">Payments &amp; Platform Health</p>
                    <p className="text-2xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
                      {formatInvoiceMoney(m.totalTransactionVolumeCents, 'KES')}
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      {m.failedPaymentsCount} failed payments · {m.highSecurityAlerts24h} security alerts
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                    <div className="flex items-center gap-2">
                      <CreditCard className="w-4 h-4 text-blue-700" />
                      <h2 className="text-sm font-bold text-slate-900">Recent Platform Transactions</h2>
                    </div>
                    {overview.recentTransactions.length === 0 ? (
                      <p className="text-xs text-slate-500 py-4">No transactions recorded yet.</p>
                    ) : (
                      <div className="divide-y divide-slate-100 text-xs">
                        {overview.recentTransactions.map((tx) => (
                          <div key={tx.id} className="py-2.5 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <p className="font-semibold text-slate-900 truncate">
                                {tx.organizationName} · {tx.purpose.replace('_', ' ')}
                              </p>
                              <p className="font-mono text-slate-500 truncate">
                                {tx.provider.toUpperCase()} ({tx.mode}) · {tx.providerReference}
                              </p>
                            </div>
                            <div className="text-right shrink-0">
                              <p className="font-mono font-semibold text-slate-900">
                                {formatInvoiceMoney(tx.amountCents, tx.currency)}
                              </p>
                              <StatusText status={tx.status} />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                    <div className="flex items-center gap-2">
                      <Activity className="w-4 h-4 text-blue-700" />
                      <h2 className="text-sm font-bold text-slate-900">Recent Platform Activity</h2>
                    </div>
                    <div className="divide-y divide-slate-100 text-xs">
                      {overview.recentActivity.map((log) => (
                        <div key={log.id} className="py-2 flex items-center justify-between gap-3">
                          <span className="font-mono text-slate-800">{log.action}</span>
                          <span className="font-mono text-slate-500 whitespace-nowrap">
                            {new Date(log.createdAt).toLocaleString()}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'tenants' && (
              <div className="space-y-4">
                <div className="relative max-w-sm">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={tenantSearch}
                    onChange={(e) => setTenantSearch(e.target.value)}
                    placeholder="Search workspaces or owner email..."
                    className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-lg"
                  />
                </div>

                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                        <th className="py-3 px-4">Workspace</th>
                        <th className="py-3 px-4">Owner</th>
                        <th className="py-3 px-4">Plan Tier</th>
                        <th className="py-3 px-4">Usage</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4 text-right">Controls</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {filteredTenants.map((t) => (
                        <tr key={t.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4">
                            <p className="font-semibold text-slate-900 flex items-center gap-1.5">
                              <Building2 className="w-3.5 h-3.5 text-slate-400" />
                              <span>{t.name}</span>
                            </p>
                            <p className="font-mono text-slate-500">
                              {t.slug} · {t.currency} ({t.country})
                            </p>
                          </td>
                          <td className="py-3 px-4 text-slate-700">{t.ownerEmail || '—'}</td>
                          <td className="py-3 px-4">
                            <select
                              value={t.planSlug}
                              onChange={(e) => handleAssignTenantPlan(t.id, e.target.value)}
                              className="px-2 py-1 text-xs font-mono border border-slate-300 rounded bg-white"
                            >
                              {plans.map((p) => (
                                <option key={p.id} value={p.slug}>
                                  {p.name}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-600 whitespace-nowrap">
                            <span className="inline-flex items-center gap-1 mr-2">
                              <Globe className="w-3 h-3" /> {t.websitesCount}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <Users className="w-3 h-3" /> {t.clientsCount}
                            </span>
                          </td>
                          <td className="py-3 px-4">
                            <StatusText status={t.status} />
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            {t.status === 'active' ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setSuspendReason('');
                                  setSuspendTarget(t);
                                }}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-red-700 hover:underline"
                              >
                                <PauseCircle className="w-3.5 h-3.5" />
                                <span>Suspend</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleToggleTenantStatus(t, 'active')}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline"
                              >
                                <PlayCircle className="w-3.5 h-3.5" />
                                <span>Reactivate</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {activeTab === 'plans' && (
              <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <th className="py-3 px-4">Plan</th>
                      <th className="py-3 px-4">Monthly (KES)</th>
                      <th className="py-3 px-4">Annual (KES)</th>
                      <th className="py-3 px-4">Websites Limit</th>
                      <th className="py-3 px-4">Clients Limit</th>
                      <th className="py-3 px-4">Seats Limit</th>
                      <th className="py-3 px-4">Active</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {plans.map((plan) => (
                      <tr key={plan.id}>
                        <td className="py-3 px-4">
                          <p className="font-bold text-slate-900">{plan.name}</p>
                          <p className="font-mono text-slate-500">{plan.slug}</p>
                        </td>
                        <td className="py-3 px-4">
                          <input
                            type="number"
                            defaultValue={(plan.monthlyPriceCents / 100).toFixed(2)}
                            onBlur={(e) => {
                              const cents = Math.round((Number.parseFloat(e.target.value) || 0) * 100);
                              if (cents !== plan.monthlyPriceCents) {
                                handleUpdatePlan(plan, { monthlyPriceCents: cents });
                              }
                            }}
                            className="w-24 px-2 py-1 font-mono border border-slate-300 rounded"
                          />
                        </td>
                        <td className="py-3 px-4">
                          <input
                            type="number"
                            defaultValue={(plan.annualPriceCents / 100).toFixed(2)}
                            onBlur={(e) => {
                              const cents = Math.round((Number.parseFloat(e.target.value) || 0) * 100);
                              if (cents !== plan.annualPriceCents) {
                                handleUpdatePlan(plan, { annualPriceCents: cents });
                              }
                            }}
                            className="w-24 px-2 py-1 font-mono border border-slate-300 rounded"
                          />
                        </td>
                        <td className="py-3 px-4">
                          <input
                            type="number"
                            defaultValue={plan.maxWebsites}
                            onBlur={(e) => {
                              const val = Math.round(Number.parseFloat(e.target.value) || 0);
                              if (val !== plan.maxWebsites) {
                                handleUpdatePlan(plan, { maxWebsites: val });
                              }
                            }}
                            className="w-20 px-2 py-1 font-mono border border-slate-300 rounded"
                          />
                        </td>
                        <td className="py-3 px-4">
                          <input
                            type="number"
                            defaultValue={plan.maxClients}
                            onBlur={(e) => {
                              const val = Math.round(Number.parseFloat(e.target.value) || 0);
                              if (val !== plan.maxClients) {
                                handleUpdatePlan(plan, { maxClients: val });
                              }
                            }}
                            className="w-20 px-2 py-1 font-mono border border-slate-300 rounded"
                          />
                        </td>
                        <td className="py-3 px-4">
                          <input
                            type="number"
                            defaultValue={plan.maxStaffSeats}
                            onBlur={(e) => {
                              const val = Math.round(Number.parseFloat(e.target.value) || 0);
                              if (val !== plan.maxStaffSeats) {
                                handleUpdatePlan(plan, { maxStaffSeats: val });
                              }
                            }}
                            className="w-20 px-2 py-1 font-mono border border-slate-300 rounded"
                          />
                        </td>
                        <td className="py-3 px-4">
                          <input
                            type="checkbox"
                            checked={plan.isActive}
                            onChange={(e) => handleUpdatePlan(plan, { isActive: e.target.checked })}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {activeTab === 'gateways' && (
              <div className="space-y-6">
                <div className="grid grid-cols-1 max-w-xl gap-4">
                  {gateways.map((gw) => (
                    <div
                      key={gw.provider}
                      className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4"
                    >
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <h3 className="text-base font-bold text-slate-900 uppercase">
                            Platform {gw.provider}
                          </h3>
                          <span
                            className={`text-[11px] font-mono uppercase px-2 py-0.5 rounded border ${
                              gw.configured && gw.isEnabled
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'bg-slate-100 text-slate-600 border-slate-200'
                            }`}
                          >
                            {gw.configured && gw.isEnabled ? `${gw.mode} Active` : 'Inactive'}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600">
                          Collects SaaS plan subscriptions &amp; WebManager Pro managed hosting fees
                          via Paystack.
                        </p>
                        {gw.maskedHint && (
                          <p className="text-xs font-mono text-slate-700 bg-slate-50 px-2.5 py-1.5 rounded border border-slate-200">
                            {gw.maskedHint} ({gw.source})
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingGw(gw.provider);
                          setGwEnabled(gw.configured ? gw.isEnabled : true);
                          setGwMode(gw.mode);
                          setGwPublicKey(gw.publicKey || '');
                          setGwSecretKey('');
                        }}
                        className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-900 border border-slate-300 rounded-lg hover:bg-slate-50"
                      >
                        <Settings2 className="w-3.5 h-3.5" />
                        <span>Configure Platform {gw.provider.toUpperCase()}</span>
                      </button>
                    </div>
                  ))}
                </div>

                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <div className="px-4 py-3 border-b border-slate-200">
                    <h3 className="text-sm font-bold text-slate-900">All Platform Transactions</h3>
                  </div>
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                        <th className="py-2.5 px-4">Workspace</th>
                        <th className="py-2.5 px-4">Purpose</th>
                        <th className="py-2.5 px-4">Gateway</th>
                        <th className="py-2.5 px-4">Amount</th>
                        <th className="py-2.5 px-4">Status</th>
                        <th className="py-2.5 px-4">Date</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {transactions.map((tx) => (
                        <tr key={tx.id}>
                          <td className="py-2.5 px-4 font-semibold text-slate-900">
                            {tx.organizationName || 'Workspace'}
                          </td>
                          <td className="py-2.5 px-4 capitalize">{tx.purpose.replace('_', ' ')}</td>
                          <td className="py-2.5 px-4 font-mono uppercase">{tx.provider}</td>
                          <td className="py-2.5 px-4 font-mono font-semibold">
                            {formatInvoiceMoney(tx.amountCents, tx.currency)}
                          </td>
                          <td className="py-2.5 px-4">
                            <StatusText status={tx.status} />
                          </td>
                          <td className="py-2.5 px-4 font-mono text-slate-500">
                            {new Date(tx.createdAt).toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {activeTab === 'announcements' && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <form
                  onSubmit={handleCreateAnnouncement}
                  className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
                >
                  <div className="flex items-center gap-2">
                    <Megaphone className="w-4 h-4 text-blue-700" />
                    <h2 className="text-sm font-bold text-slate-900">Publish Global Announcement</h2>
                  </div>
                  <input
                    type="text"
                    required
                    value={annTitle}
                    onChange={(e) => setAnnTitle(e.target.value)}
                    placeholder="Scheduled maintenance or new feature alert"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                  <textarea
                    rows={3}
                    required
                    value={annMessage}
                    onChange={(e) => setAnnMessage(e.target.value)}
                    placeholder="Announcement details shown across workspaces..."
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                  <div className="grid grid-cols-2 gap-3">
                    <select
                      value={annSeverity}
                      onChange={(e) =>
                        setAnnSeverity(e.target.value as 'info' | 'warning' | 'critical' | 'success')
                      }
                      className="px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="info">Info</option>
                      <option value="success">Success</option>
                      <option value="warning">Warning</option>
                      <option value="critical">Critical</option>
                    </select>
                    <select
                      value={annAudience}
                      onChange={(e) => setAnnAudience(e.target.value as 'all' | 'admins' | 'clients')}
                      className="px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="all">All Users</option>
                      <option value="admins">Agency Admins Only</option>
                      <option value="clients">Client Portals Only</option>
                    </select>
                  </div>
                  <button
                    type="submit"
                    className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
                  >
                    Broadcast Announcement
                  </button>

                  {announcements.length > 0 && (
                    <div className="pt-4 border-t border-slate-200 space-y-2">
                      {announcements.map((a) => (
                        <div
                          key={a.id}
                          className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex items-start justify-between gap-3 text-xs"
                        >
                          <div>
                            <p className="font-semibold text-slate-900">{a.title}</p>
                            <p className="text-slate-600 mt-0.5">{a.message}</p>
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              await apiRequest(`/api/platform/announcements/${a.id}`, {
                                method: 'DELETE',
                              });
                              await loadAll();
                            }}
                            className="p-1 text-slate-400 hover:text-red-700"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </form>

                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                  <div className="flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4 text-red-700" />
                    <h2 className="text-sm font-bold text-slate-900">
                      Platform Security Telemetry ({securityData?.blocks.length || 0} active blocks)
                    </h2>
                  </div>
                  <div className="divide-y divide-slate-100 text-xs max-h-96 overflow-y-auto">
                    {(securityData?.events || []).slice(0, 20).map((ev) => (
                      <div key={ev.id} className="py-2.5 space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-slate-900">{ev.eventType}</span>
                          <span className="font-mono text-slate-500">
                            {ev.severity} · {ev.actionTaken}
                          </span>
                        </div>
                        <p className="text-slate-600">{ev.reason}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Suspend Tenant Modal */}
      {suspendTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">
                Suspend Workspace · {suspendTarget.name}
              </h2>
              <button type="button" onClick={() => setSuspendTarget(null)}>
                <X className="w-4 h-4 text-slate-400" />
              </button>
            </div>
            <input
              type="text"
              value={suspendReason}
              onChange={(e) => setSuspendReason(e.target.value)}
              placeholder="Reason for suspension (billing past due, abuse report...)"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSuspendTarget(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() =>
                  handleToggleTenantStatus(
                    suspendTarget,
                    'suspended',
                    suspendReason || 'Suspended by Platform Super Admin'
                  )
                }
                className="px-4 py-2 text-xs font-semibold text-white bg-red-700 rounded-lg"
              >
                Suspend Workspace
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Platform Payment Gateway Modal */}
      {editingGw && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900 uppercase">
                Platform {editingGw} Config
              </h2>
              <button type="button" onClick={() => setEditingGw(null)}>
                <X className="w-4 h-4 text-slate-400" />
              </button>
            </div>
            <form onSubmit={handleSavePlatformGateway} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <label className="flex items-center gap-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg p-2.5">
                  <input
                    type="checkbox"
                    checked={gwEnabled}
                    onChange={(e) => setGwEnabled(e.target.checked)}
                  />
                  <span>Enable Gateway</span>
                </label>
                <select
                  value={gwMode}
                  onChange={(e) => setGwMode(e.target.value === 'live' ? 'live' : 'sandbox')}
                  className="px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg bg-white"
                >
                  <option value="sandbox">Sandbox</option>
                  <option value="live">Live</option>
                </select>
              </div>
              <input
                type="text"
                value={gwPublicKey}
                onChange={(e) => setGwPublicKey(e.target.value)}
                placeholder="Paystack Public Key (pk_live_... or pk_test_...)"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
              />
              <input
                type="password"
                value={gwSecretKey}
                onChange={(e) => setGwSecretKey(e.target.value)}
                placeholder="Paystack Secret Key (sk_live_... or sk_test_...)"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
              />
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingGw(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg"
                >
                  Save Gateway
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
}
