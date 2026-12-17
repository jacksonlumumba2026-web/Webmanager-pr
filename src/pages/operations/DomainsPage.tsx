import React, { useCallback, useEffect, useState } from 'react';
import { Globe2, Info, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { DashboardLayout } from '../../components/layouts/DashboardLayout.tsx';
import { StatusText } from '../../components/common/StatusText.tsx';
import { apiRequest } from '../../services/api.ts';
import type {
  ClientRecord,
  DomainDnsSnapshot,
  DomainRecord,
  WebsiteRecord,
} from '../../types/index.ts';

export function DomainsPage() {
  const [domainsList, setDomainsList] = useState<DomainRecord[]>([]);
  const [clients, setClients] = useState<ClientRecord[]>([]);
  const [websites, setWebsites] = useState<WebsiteRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [activeSnapshot, setActiveSnapshot] = useState<{
    hostname: string;
    snapshot: DomainDnsSnapshot;
  } | null>(null);

  const [showAdd, setShowAdd] = useState(false);
  const [hostname, setHostname] = useState('');
  const [clientId, setClientId] = useState('');
  const [websiteId, setWebsiteId] = useState('');
  const [registrar, setRegistrar] = useState('Cloudflare Registrar');
  const [ownerName, setOwnerName] = useState('Client Retained');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [nameserversText, setNameserversText] = useState('ns1.cloudflare.com, ns2.cloudflare.com');
  const [expiresAt, setExpiresAt] = useState('');
  const [autoRenew, setAutoRenew] = useState(true);
  const [saving, setSaving] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [doms, clis, sites] = await Promise.all([
        apiRequest<DomainRecord[]>('/api/domains'),
        apiRequest<ClientRecord[]>('/api/clients').catch(() => [] as ClientRecord[]),
        apiRequest<WebsiteRecord[]>('/api/websites').catch(() => [] as WebsiteRecord[]),
      ]);
      setDomainsList(doms);
      setClients(clis);
      setWebsites(sites);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load domains.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleRegisterDomain = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/domains', {
        method: 'POST',
        body: JSON.stringify({
          hostname,
          clientId: clientId || null,
          websiteId: websiteId || null,
          registrar,
          ownerName,
          ownerEmail: ownerEmail || null,
          nameservers: nameserversText
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          expiresAt: expiresAt || null,
          autoRenew,
        }),
      });
      setShowAdd(false);
      setHostname('');
      setNotice('Domain record saved. Run DNS Propagation Check below to verify pointing.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register domain.');
    } finally {
      setSaving(false);
    }
  };

  const handleVerifyDns = async (dom: DomainRecord) => {
    setVerifyingId(dom.id);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ domain: DomainRecord; snapshot: DomainDnsSnapshot }>(
        `/api/domains/${dom.id}/verify`,
        { method: 'POST' }
      );
      setActiveSnapshot({ hostname: dom.hostname, snapshot: res.snapshot });
      setNotice(res.snapshot.message);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'DNS check failed.');
    } finally {
      setVerifyingId(null);
    }
  };

  const handleDeleteDomain = async (domId: string) => {
    try {
      await apiRequest(`/api/domains/${domId}`, { method: 'DELETE' });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove domain.');
    }
  };

  return (
    <DashboardLayout
      breadcrumbs={[{ label: 'Agency Console', to: '/dashboard' }, { label: 'Domains & DNS' }]}
      action={
        <button
          type="button"
          onClick={() => setShowAdd(true)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Register Domain</span>
        </button>
      }
    >
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Domain Registry &amp; Guided DNS</h1>
          <p className="text-sm text-slate-600 mt-1">
            Track registrar ownership, renewal dates, nameservers, SSL certificates, and live global DNS propagation while clients retain domain ownership.
          </p>
        </div>

        {error && (
          <div className="p-3 rounded-lg border border-red-200 bg-red-50 text-sm text-red-700">{error}</div>
        )}
        {notice && (
          <div className="p-3 rounded-lg border border-blue-200 bg-blue-50 text-sm text-blue-900">{notice}</div>
        )}

        {/* Guided DNS Instructions */}
        <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex items-start gap-3 text-xs text-slate-700">
          <Info className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold text-slate-900">Guided DNS Configuration</p>
            <p>
              To connect a client-owned domain without transferring ownership, instruct the domain holder to create a{' '}
              <span className="font-mono font-semibold">CNAME</span> record pointing <span className="font-mono">www</span> (or subdomain) to{' '}
              <span className="font-mono font-semibold">{window.location.hostname}</span>, then click{' '}
              <strong>Verify DNS</strong> below.
            </p>
          </div>
        </div>

        {/* Registry Table */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
          {loading ? (
            <div className="p-6 text-sm text-slate-500">Loading domains…</div>
          ) : domainsList.length === 0 ? (
            <div className="p-8 text-center space-y-3">
              <Globe2 className="w-8 h-8 text-slate-400 mx-auto" />
              <p className="text-sm text-slate-600">No domain records added yet.</p>
              <button type="button" onClick={() => setShowAdd(true)} className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg">
                Register First Domain
              </button>
            </div>
          ) : (
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Domain</th>
                  <th className="py-3 px-4">Client / Website</th>
                  <th className="py-3 px-4">Registrar &amp; Owner</th>
                  <th className="py-3 px-4">DNS Status</th>
                  <th className="py-3 px-4">Expiry</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {domainsList.map((dom) => {
                  const clientObj = clients.find((c) => c.id === dom.clientId);
                  const siteObj = websites.find((w) => w.id === dom.websiteId);
                  return (
                    <tr key={dom.id} className="hover:bg-slate-50/50">
                      <td className="py-3 px-4">
                        <p className="font-mono font-semibold text-slate-900">{dom.hostname}</p>
                        {dom.nameserversJson.length > 0 && (
                          <p className="text-[11px] font-mono text-slate-500 truncate max-w-[220px]">
                            NS: {dom.nameserversJson.join(', ')}
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700">
                        <p>{clientObj?.businessName || 'Unassigned'}</p>
                        <p className="text-slate-500">{siteObj?.name || 'No linked site'}</p>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600">
                        <p>{dom.registrar}</p>
                        <p className="text-slate-500">Owner: {dom.ownerName}</p>
                      </td>
                      <td className="py-3 px-4">
                        <StatusText status={dom.verificationStatus} />
                        {dom.dnsRecordsJson.length > 0 && (
                          <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                            {dom.dnsRecordsJson.slice(0, 2).map((r) => `${r.type}: ${r.value}`).join(' · ')}
                          </p>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs font-mono text-slate-600 whitespace-nowrap">
                        {dom.expiresAt ? new Date(dom.expiresAt).toLocaleDateString() : '—'}
                        <span className="block text-[10px] text-slate-400">
                          {dom.autoRenew ? 'Auto-renew on' : 'Manual renewal'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                        <button
                          type="button"
                          disabled={verifyingId === dom.id}
                          onClick={() => handleVerifyDns(dom)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-blue-700 border border-blue-200 bg-blue-50 rounded-md hover:bg-blue-100 disabled:opacity-50"
                        >
                          <RefreshCw className={`w-3 h-3 ${verifyingId === dom.id ? 'animate-spin' : ''}`} />
                          <span>{verifyingId === dom.id ? 'Checking…' : 'Verify DNS'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteDomain(dom.id)}
                          className="p-1.5 text-slate-400 hover:text-red-700 align-middle"
                          aria-label={`Delete ${dom.hostname}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Global Propagation Inspection Table */}
        {activeSnapshot && (
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  Global DNS Lookup — {activeSnapshot.hostname}
                </h2>
                <p className="text-xs text-slate-500">{activeSnapshot.snapshot.message}</p>
              </div>
              <button type="button" onClick={() => setActiveSnapshot(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="py-2.5 px-4">Resolver</th>
                    <th className="py-2.5 px-4">Region</th>
                    <th className="py-2.5 px-4">CNAME Records</th>
                    <th className="py-2.5 px-4">A Records</th>
                    <th className="py-2.5 px-4">Latency</th>
                    <th className="py-2.5 px-4">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono">
                  {(activeSnapshot.snapshot.globalResolvers || []).map((r) => (
                    <tr key={r.resolverId}>
                      <td className="py-2 px-4 text-slate-900">{r.resolverName}</td>
                      <td className="py-2 px-4 text-slate-600 font-sans">{r.region}</td>
                      <td className="py-2 px-4 text-slate-700">{r.cnameRecords.join(', ') || '—'}</td>
                      <td className="py-2 px-4 text-slate-700">{r.aRecords.join(', ') || '—'}</td>
                      <td className="py-2 px-4 text-slate-500">{r.latencyMs} ms</td>
                      <td className="py-2 px-4 font-sans"><StatusText status={r.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 overflow-y-auto">
          <div className="w-full max-w-lg bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">Register Domain Record</h2>
              <button type="button" onClick={() => setShowAdd(false)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleRegisterDomain} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Domain Hostname</label>
                <input type="text" required value={hostname} onChange={(e) => setHostname(e.target.value)} placeholder="www.clientdomain.com" className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Client</label>
                  <select value={clientId} onChange={(e) => setClientId(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
                    <option value="">Unassigned</option>
                    {clients.map((c) => (<option key={c.id} value={c.id}>{c.businessName}</option>))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Website</label>
                  <select value={websiteId} onChange={(e) => setWebsiteId(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
                    <option value="">Unlinked</option>
                    {websites.map((w) => (<option key={w.id} value={w.id}>{w.name}</option>))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Registrar</label>
                  <input type="text" value={registrar} onChange={(e) => setRegistrar(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Owner Name</label>
                  <input type="text" value={ownerName} onChange={(e) => setOwnerName(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Owner Email (Optional)</label>
                  <input type="email" value={ownerEmail} onChange={(e) => setOwnerEmail(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Expiration Date</label>
                  <input type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Nameservers (comma separated)</label>
                <input type="text" value={nameserversText} onChange={(e) => setNameserversText(e.target.value)} className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg" />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input type="checkbox" checked={autoRenew} onChange={(e) => setAutoRenew(e.target.checked)} className="rounded border-slate-300" />
                <span>Track automatic renewal reminders</span>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowAdd(false)} className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg">Cancel</button>
                <button type="submit" disabled={saving} className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50">
                  {saving ? 'Saving…' : 'Register Domain'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
}
