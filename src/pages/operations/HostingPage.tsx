import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, HardDrive, Layers, Plus, RefreshCw, ShieldCheck, Trash2, X } from 'lucide-react';
import { DashboardLayout } from '../../components/layouts/DashboardLayout.tsx';
import { StatusText } from '../../components/common/StatusText.tsx';
import { formatInvoiceMoney } from '../../components/billing/InvoiceModal.tsx';
import { useAuth } from '../../context/AuthContext.tsx';
import { apiRequest } from '../../services/api.ts';
import type {
  ClientRecord,
  HostingAccountRecord,
  HostingProviderCapability,
  ManagedHostingPackageRecord,
} from '../../types/index.ts';

export function HostingPage() {
  const { organization } = useAuth();
  const [capabilities, setCapabilities] = useState<Record<string, HostingProviderCapability>>({});
  const [accounts, setAccounts] = useState<HostingAccountRecord[]>([]);
  const [packages, setPackages] = useState<ManagedHostingPackageRecord[]>([]);
  const [clients, setClients] = useState<ClientRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);

  // Add Hosting Account modal
  const [showAddAccount, setShowAddAccount] = useState(false);
  const [provider, setProvider] = useState('vercel');
  const [accountLabel, setAccountLabel] = useState('');
  const [planName, setPlanName] = useState('Pro');
  const [clientId, setClientId] = useState('');
  const [region, setRegion] = useState('global');
  const [renewalDate, setRenewalDate] = useState('');
  const [diskGb, setDiskGb] = useState('50');
  const [bandwidthGb, setBandwidthGb] = useState('500');
  const [sitesLimit, setSitesLimit] = useState('10');
  const [monthlyCost, setMonthlyCost] = useState('0');
  const [monthlyCharge, setMonthlyCharge] = useState('25');
  const [credentialValues, setCredentialValues] = useState<Record<string, string>>({});
  const [savingAccount, setSavingAccount] = useState(false);

  // Add Managed Package modal
  const [showAddPackage, setShowAddPackage] = useState(false);
  const [pkgName, setPkgName] = useState('');
  const [pkgDesc, setPkgDesc] = useState('');
  const [pkgCpu, setPkgCpu] = useState('2');
  const [pkgRam, setPkgRam] = useState('4');
  const [pkgStorage, setPkgStorage] = useState('40');
  const [pkgBandwidth, setPkgBandwidth] = useState('500');
  const [pkgMaxSites, setPkgMaxSites] = useState('5');
  const [pkgMonthlyPrice, setPkgMonthlyPrice] = useState('2500');
  const [pkgAnnualPrice, setPkgAnnualPrice] = useState('25000');
  const [savingPkg, setSavingPkg] = useState(false);

  const currency = organization?.currency || 'KES';

  const loadData = useCallback(async () => {
    try {
      const [caps, accs, pkgs, cli] = await Promise.all([
        apiRequest<Record<string, HostingProviderCapability>>('/api/hosting/capabilities'),
        apiRequest<HostingAccountRecord[]>('/api/hosting/accounts'),
        apiRequest<ManagedHostingPackageRecord[]>('/api/hosting/packages'),
        apiRequest<ClientRecord[]>('/api/clients').catch(() => [] as ClientRecord[]),
      ]);
      setCapabilities(caps);
      setAccounts(accs);
      setPackages(pkgs);
      setClients(cli);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load hosting providers.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const activeCap = capabilities[provider];

  const handleAddAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAccount(true);
    setError(null);
    setNotice(null);
    try {
      const cleanCreds: Record<string, string> = {};
      for (const field of activeCap?.credentialFields || []) {
        const val = credentialValues[field.key]?.trim();
        if (val) cleanCreds[field.key] = val;
      }

      await apiRequest('/api/hosting/accounts', {
        method: 'POST',
        body: JSON.stringify({
          provider,
          arrangement: activeCap?.arrangement || 'byoh',
          accountLabel,
          planName,
          clientId: clientId || null,
          region,
          renewalDate: renewalDate || null,
          resourceLimits: {
            diskGb: Number(diskGb || 20),
            bandwidthGb: Number(bandwidthGb || 250),
            sitesLimit: Number(sitesLimit || 10),
          },
          monthlyCostCents: Math.round((Number.parseFloat(monthlyCost) || 0) * 100),
          monthlyChargeCents: Math.round((Number.parseFloat(monthlyCharge) || 0) * 100),
          currency,
          credentials: Object.keys(cleanCreds).length > 0 ? cleanCreds : undefined,
        }),
      });
      setShowAddAccount(false);
      setAccountLabel('');
      setCredentialValues({});
      setNotice('Hosting provider account saved securely.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add hosting account.');
    } finally {
      setSavingAccount(false);
    }
  };

  const handleVerifyAccount = async (accId: string) => {
    setVerifyingId(accId);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ verified: boolean; message: string }>(
        `/api/hosting/accounts/${accId}/verify`,
        { method: 'POST' }
      );
      setNotice(res.message);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setVerifyingId(null);
    }
  };

  const handleDeleteAccount = async (accId: string) => {
    setError(null);
    try {
      await apiRequest(`/api/hosting/accounts/${accId}`, { method: 'DELETE' });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove hosting account.');
    }
  };

  const handleAddPackage = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPkg(true);
    setError(null);
    try {
      await apiRequest('/api/hosting/packages', {
        method: 'POST',
        body: JSON.stringify({
          name: pkgName,
          description: pkgDesc,
          cpuCores: Number(pkgCpu || 2),
          ramGb: Number(pkgRam || 4),
          storageGb: Number(pkgStorage || 40),
          bandwidthGb: Number(pkgBandwidth || 500),
          maxWebsites: Number(pkgMaxSites || 5),
          monthlyPriceCents: Math.round((Number.parseFloat(pkgMonthlyPrice) || 0) * 100),
          annualPriceCents: Math.round((Number.parseFloat(pkgAnnualPrice) || 0) * 100),
          currency,
        }),
      });
      setShowAddPackage(false);
      setPkgName('');
      setPkgDesc('');
      setNotice('Managed hosting package created.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create hosting package.');
    } finally {
      setSavingPkg(false);
    }
  };

  const handleDeletePackage = async (pkgId: string) => {
    try {
      await apiRequest(`/api/hosting/packages/${pkgId}`, { method: 'DELETE' });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove package.');
    }
  };

  const totalCostCents = accounts.reduce((sum, a) => sum + a.monthlyCostCents, 0);
  const totalChargeCents = accounts.reduce((sum, a) => sum + a.monthlyChargeCents, 0);

  return (
    <DashboardLayout
      breadcrumbs={[{ label: 'Agency Console', to: '/dashboard' }, { label: 'Hosting Management' }]}
      action={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAddPackage(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
          >
            <Layers className="w-3.5 h-3.5" />
            <span>New Managed Package</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAddAccount(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Connect Provider</span>
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Hosting Provider &amp; Package Hub</h1>
          <p className="text-sm text-slate-600 mt-1">
            Connect Bring-Your-Own-Hosting accounts (GitHub Pages, Vercel, Netlify, cPanel, VPS) or configure WebManager Pro managed hosting tiers. Credentials remain AES-256-GCM encrypted.
          </p>
        </div>

        {error && (
          <div className="p-3 rounded-lg border border-red-200 bg-red-50 text-sm text-red-700">{error}</div>
        )}
        {notice && (
          <div className="p-3 rounded-lg border border-emerald-200 bg-emerald-50 text-sm text-emerald-700">
            {notice}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="p-4 rounded-xl bg-white border border-slate-200">
            <p className="text-xs font-medium text-slate-500">Connected Hosting Accounts</p>
            <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
              {accounts.length}
            </p>
          </div>
          <div className="p-4 rounded-xl bg-white border border-slate-200">
            <p className="text-xs font-medium text-slate-500">Monthly Infrastructure Cost</p>
            <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
              {formatInvoiceMoney(totalCostCents, currency)}
            </p>
          </div>
          <div className="p-4 rounded-xl bg-white border border-slate-200">
            <p className="text-xs font-medium text-slate-500">Monthly Hosting Revenue</p>
            <p className="text-2xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
              {formatInvoiceMoney(totalChargeCents, currency)}
            </p>
          </div>
        </div>

        {/* Connected Providers */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-slate-500" />
              <h2 className="text-sm font-bold text-slate-900">Connected Hosting Accounts (BYOH &amp; Managed)</h2>
            </div>
          </div>

          {loading ? (
            <div className="p-6 text-sm text-slate-500">Loading hosting providers…</div>
          ) : accounts.length === 0 ? (
            <div className="p-8 text-center space-y-3">
              <p className="text-sm text-slate-600">
                No external or managed hosting accounts registered yet.
              </p>
              <button
                type="button"
                onClick={() => setShowAddAccount(true)}
                className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg"
              >
                Connect First Hosting Account
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {accounts.map((acc) => {
                const cap = acc.capabilities || capabilities[acc.provider];
                const ops = cap?.supportedOperations || [];
                const clientObj = clients.find((c) => c.id === acc.clientId);
                return (
                  <div
                    key={acc.id}
                    className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/50"
                  >
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <span className="text-sm font-bold text-slate-900">{acc.accountLabel}</span>
                        <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                          {cap?.label || acc.provider}
                        </span>
                        <StatusText status={acc.connectionStatus} />
                      </div>
                      <p className="text-xs text-slate-600">
                        Plan: <strong>{acc.planName}</strong> · Region: <span className="font-mono">{acc.region}</span>
                        {clientObj ? ` · Client: ${clientObj.businessName}` : ''} ·{' '}
                        <span className="font-mono">
                          Cost {formatInvoiceMoney(acc.monthlyCostCents, acc.currency)} / Charge{' '}
                          {formatInvoiceMoney(acc.monthlyChargeCents, acc.currency)}
                        </span>
                      </p>
                      <p className="text-[11px] text-slate-500 font-mono">
                        Quotas: {acc.resourceLimitsJson?.diskGb ?? 20} GB disk ·{' '}
                        {acc.resourceLimitsJson?.bandwidthGb ?? 250} GB bandwidth ·{' '}
                        {acc.resourceLimitsJson?.sitesLimit ?? 10} sites · Secret:{' '}
                        <span className="inline-flex items-center gap-1 text-emerald-700">
                          <ShieldCheck className="w-3 h-3" /> {acc.maskedHint || 'Encrypted'}
                        </span>
                      </p>
                      {ops.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {ops.map((op) => (
                            <span
                              key={op}
                              className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-slate-200 text-slate-600 bg-white"
                            >
                              {op.replace(/_/g, ' ')}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={verifyingId === acc.id}
                        onClick={() => handleVerifyAccount(acc.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 border border-slate-300 rounded-lg hover:bg-white disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${verifyingId === acc.id ? 'animate-spin' : ''}`} />
                        <span>{verifyingId === acc.id ? 'Verifying…' : 'Verify Connection'}</span>
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${acc.accountLabel}`}
                        onClick={() => handleDeleteAccount(acc.id)}
                        className="p-2 text-slate-400 hover:text-red-700"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Managed Hosting Packages */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900">
              WebManager Pro Managed Hosting Reseller Tiers
            </h2>
            <span className="text-xs text-slate-500 font-mono">{packages.length} packages</span>
          </div>
          {packages.length === 0 ? (
            <div className="p-6 text-xs text-slate-500">
              No custom reseller hosting packages defined yet. Click &ldquo;New Managed Package&rdquo; to publish hosting tiers for your clients.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 p-5">
              {packages.map((pkg) => (
                <div key={pkg.id} className="p-4 rounded-xl border border-slate-200 bg-slate-50/50 space-y-2.5 flex flex-col justify-between">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-bold text-slate-900">{pkg.name}</h3>
                      <button
                        type="button"
                        onClick={() => handleDeletePackage(pkg.id)}
                        className="text-slate-400 hover:text-red-700"
                        aria-label={`Delete ${pkg.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <p className="text-xs text-slate-600">{pkg.description || 'Managed production container & SSL.'}</p>
                    <p className="text-lg font-bold font-mono tabular-nums text-slate-900 pt-1">
                      {formatInvoiceMoney(pkg.monthlyPriceCents, pkg.currency)}
                      <span className="text-xs font-normal text-slate-500"> / mo</span>
                    </p>
                  </div>
                  <div className="text-[11px] font-mono text-slate-600 space-y-0.5 pt-2 border-t border-slate-200">
                    <p className="flex items-center gap-1.5">
                      <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                      <span>{pkg.cpuCores} vCPU · {pkg.ramGb} GB RAM · {pkg.storageGb} GB NVMe</span>
                    </p>
                    <p>{pkg.bandwidthGb} GB Bandwidth · Up to {pkg.maxWebsites} website(s)</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Add Hosting Account Modal */}
      {showAddAccount && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 overflow-y-auto">
          <div className="w-full max-w-lg bg-white rounded-xl border border-slate-200 p-6 space-y-4 my-8">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">Connect Hosting Provider</h2>
              <button type="button" onClick={() => setShowAddAccount(false)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleAddAccount} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Provider</label>
                  <select
                    value={provider}
                    onChange={(e) => {
                      setProvider(e.target.value);
                      setCredentialValues({});
                    }}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {Object.entries(capabilities).map(([key, cap]) => (
                      <option key={key} value={key}>
                        {cap.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Account Label</label>
                  <input
                    type="text"
                    required
                    value={accountLabel}
                    onChange={(e) => setAccountLabel(e.target.value)}
                    placeholder="Production Vercel Team"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              {activeCap && (
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                  <p className="text-[11px] font-semibold text-slate-700">
                    Supported Operations: {activeCap.supportedOperations.map((o) => o.replace(/_/g, ' ')).join(' · ')}
                  </p>
                  {activeCap.credentialFields.map((field) => (
                    <div key={field.key}>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">{field.label}</label>
                      <input
                        type={field.secret ? 'password' : 'text'}
                        value={credentialValues[field.key] || ''}
                        onChange={(e) =>
                          setCredentialValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                        }
                        placeholder={field.placeholder}
                        className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-lg"
                      />
                    </div>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Plan Name</label>
                  <input
                    type="text"
                    value={planName}
                    onChange={(e) => setPlanName(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Region</label>
                  <input
                    type="text"
                    value={region}
                    onChange={(e) => setRegion(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Renewal Date</label>
                  <input
                    type="date"
                    value={renewalDate}
                    onChange={(e) => setRenewalDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Disk (GB)</label>
                  <input type="number" value={diskGb} onChange={(e) => setDiskGb(e.target.value)} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">BW (GB)</label>
                  <input type="number" value={bandwidthGb} onChange={(e) => setBandwidthGb(e.target.value)} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Cost / mo</label>
                  <input type="number" step="0.01" value={monthlyCost} onChange={(e) => setMonthlyCost(e.target.value)} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Charge / mo</label>
                  <input type="number" step="0.01" value={monthlyCharge} onChange={(e) => setMonthlyCharge(e.target.value)} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg" />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Assign Client (Optional)</label>
                  <select
                    value={clientId}
                    onChange={(e) => setClientId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Shared Agency Account</option>
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>{c.businessName}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Sites Limit</label>
                  <input type="number" value={sitesLimit} onChange={(e) => setSitesLimit(e.target.value)} className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg" />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowAddAccount(false)} className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg">
                  Cancel
                </button>
                <button type="submit" disabled={savingAccount} className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50">
                  {savingAccount ? 'Saving…' : 'Save Provider'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Managed Package Modal */}
      {showAddPackage && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 overflow-y-auto">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">Create Managed Hosting Tier</h2>
              <button type="button" onClick={() => setShowAddPackage(false)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleAddPackage} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Package Name</label>
                <input type="text" required value={pkgName} onChange={(e) => setPkgName(e.target.value)} placeholder="Managed Business NVMe" className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
                <input type="text" value={pkgDesc} onChange={(e) => setPkgDesc(e.target.value)} placeholder="Daily backups, managed SSL, global CDN" className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">vCPU</label>
                  <input type="number" value={pkgCpu} onChange={(e) => setPkgCpu(e.target.value)} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">RAM (GB)</label>
                  <input type="number" value={pkgRam} onChange={(e) => setPkgRam(e.target.value)} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">Disk (GB)</label>
                  <input type="number" value={pkgStorage} onChange={(e) => setPkgStorage(e.target.value)} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">Bandwidth (GB)</label>
                  <input type="number" value={pkgBandwidth} onChange={(e) => setPkgBandwidth(e.target.value)} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">Max Websites</label>
                  <input type="number" value={pkgMaxSites} onChange={(e) => setPkgMaxSites(e.target.value)} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">Monthly Price ({currency})</label>
                  <input type="number" step="0.01" value={pkgMonthlyPrice} onChange={(e) => setPkgMonthlyPrice(e.target.value)} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">Annual Price ({currency})</label>
                  <input type="number" step="0.01" value={pkgAnnualPrice} onChange={(e) => setPkgAnnualPrice(e.target.value)} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowAddPackage(false)} className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg">Cancel</button>
                <button type="submit" disabled={savingPkg} className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50">
                  {savingPkg ? 'Saving…' : 'Create Tier'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
}
