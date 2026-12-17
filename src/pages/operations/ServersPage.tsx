import React, { useCallback, useEffect, useState } from 'react';
import { Activity, Copy, Cpu, Plus, Server, Trash2, Wrench, X } from 'lucide-react';
import { DashboardLayout } from '../../components/layouts/DashboardLayout.tsx';
import { StatusText } from '../../components/common/StatusText.tsx';
import { apiRequest } from '../../services/api.ts';
import type {
  ServerMaintenanceRecord,
  ServerMetricRecord,
  ServerRecord,
} from '../../types/index.ts';

function UsageBar({ label, percent }: { label: string; percent: number }) {
  const clamped = Math.max(0, Math.min(100, percent));
  const color =
    clamped >= 90 ? 'bg-red-600' : clamped >= 75 ? 'bg-amber-500' : 'bg-emerald-600';
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-[11px] font-mono">
        <span className="text-slate-600">{label}</span>
        <span className="font-semibold text-slate-900">{clamped}%</span>
      </div>
      <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
        <div className={`h-full ${color}`} style={{ width: `${clamped}%` }} />
      </div>
    </div>
  );
}

export function ServersPage() {
  const [servers, setServers] = useState<ServerRecord[]>([]);
  const [selectedServer, setSelectedServer] = useState<ServerRecord | null>(null);
  const [metrics, setMetrics] = useState<ServerMetricRecord[]>([]);
  const [maintenance, setMaintenance] = useState<ServerMaintenanceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newTokenBanner, setNewTokenBanner] = useState<{ serverId: string; name: string; token: string } | null>(null);

  // Register Server modal
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState('');
  const [provider, setProvider] = useState('DigitalOcean');
  const [ipAddress, setIpAddress] = useState('');
  const [os, setOs] = useState('Ubuntu 24.04 LTS');
  const [cpuModel, setCpuModel] = useState('AMD EPYC vCPU');
  const [cpuCores, setCpuCores] = useState('4');
  const [ramGb, setRamGb] = useState('8');
  const [storageGb, setStorageGb] = useState('160');
  const [region, setRegion] = useState('fra1');
  const [saving, setSaving] = useState(false);

  // Server maintenance form
  const [maintTitle, setMaintTitle] = useState('');
  const [maintNotes, setMaintNotes] = useState('');
  const [maintStatus, setMaintStatus] = useState<'completed' | 'scheduled'>('completed');
  const [savingMaint, setSavingMaint] = useState(false);

  const loadServers = useCallback(async () => {
    try {
      const rows = await apiRequest<ServerRecord[]>('/api/servers');
      setServers(rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load servers.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadServers();
  }, [loadServers]);

  const loadTelemetry = async (srv: ServerRecord) => {
    setSelectedServer(srv);
    try {
      const res = await apiRequest<{
        metrics: ServerMetricRecord[];
        maintenance: ServerMaintenanceRecord[];
      }>(`/api/servers/${srv.id}/metrics`);
      setMetrics(res.metrics);
      setMaintenance(res.maintenance);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load server telemetry.');
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await apiRequest<{ server: ServerRecord; agentToken: string }>('/api/servers', {
        method: 'POST',
        body: JSON.stringify({
          name,
          provider,
          ipAddress,
          operatingSystem: os,
          cpuModel,
          cpuCores: Number(cpuCores || 2),
          ramGb: Number(ramGb || 4),
          storageGb: Number(storageGb || 80),
          region,
        }),
      });
      setNewTokenBanner({
        serverId: res.server.id,
        name: res.server.name,
        token: res.agentToken,
      });
      setShowAdd(false);
      setName('');
      setIpAddress('');
      await loadServers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register server.');
    } finally {
      setSaving(false);
    }
  };

  const handleLogMaintenance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedServer || !maintTitle.trim()) return;
    setSavingMaint(true);
    try {
      const created = await apiRequest<ServerMaintenanceRecord>(
        `/api/servers/${selectedServer.id}/maintenance`,
        {
          method: 'POST',
          body: JSON.stringify({ title: maintTitle, notes: maintNotes, status: maintStatus }),
        }
      );
      setMaintenance((prev) => [created, ...prev]);
      setMaintTitle('');
      setMaintNotes('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to log server maintenance.');
    } finally {
      setSavingMaint(false);
    }
  };

  const handleDelete = async (serverId: string) => {
    try {
      await apiRequest(`/api/servers/${serverId}`, { method: 'DELETE' });
      if (selectedServer?.id === serverId) setSelectedServer(null);
      await loadServers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete server.');
    }
  };

  const degradedCount = servers.filter((s) => s.status === 'degraded' || s.status === 'offline').length;

  return (
    <DashboardLayout
      breadcrumbs={[{ label: 'Agency Console', to: '/dashboard' }, { label: 'Servers & Infrastructure' }]}
      action={
        <button
          type="button"
          onClick={() => setShowAdd(true)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Register Server</span>
        </button>
      }
    >
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">VPS &amp; Server Fleet</h1>
          <p className="text-sm text-slate-600 mt-1">
            Monitor CPU, RAM, disk, network throughput, and maintenance schedules via authenticated monitoring agent heartbeats. Root credentials are never stored.
          </p>
        </div>

        {error && (
          <div className="p-3 rounded-lg border border-red-200 bg-red-50 text-sm text-red-700">{error}</div>
        )}

        {newTokenBanner && (
          <div className="p-4 rounded-xl border border-amber-200 bg-amber-50 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-bold text-amber-900">
                Agent Token Created for {newTokenBanner.name} (shown once)
              </p>
              <button type="button" onClick={() => setNewTokenBanner(null)} className="text-amber-700 hover:text-amber-900">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-amber-800">
              Install this heartbeat cron on your VPS to stream live metrics using the <span className="font-mono">X-Server-Agent-Token</span> header:
            </p>
            <div className="p-2.5 rounded-lg bg-white border border-amber-200 font-mono text-[11px] text-slate-800 overflow-x-auto flex items-center justify-between gap-3">
              <code className="truncate">
                {`curl -X POST ${window.location.origin}/api/agent/servers/${newTokenBanner.serverId}/heartbeat -H "X-Server-Agent-Token: ${newTokenBanner.token}" -H "Content-Type: application/json" -d '{"cpuPercent":24,"ramPercent":48,"diskPercent":32,"networkMbps":12,"uptimeSeconds":86400}'`}
              </code>
              <button
                type="button"
                onClick={() => navigator.clipboard.writeText(newTokenBanner.token)}
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-900 text-white rounded text-xs shrink-0"
              >
                <Copy className="w-3 h-3" />
                <span>Copy Token</span>
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="p-4 rounded-xl bg-white border border-slate-200">
            <p className="text-xs font-medium text-slate-500">Managed VPS Nodes</p>
            <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">{servers.length}</p>
          </div>
          <div className="p-4 rounded-xl bg-white border border-slate-200">
            <p className="text-xs font-medium text-slate-500">Healthy Nodes</p>
            <p className="text-2xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
              {servers.filter((s) => s.status === 'online').length}
            </p>
          </div>
          <div className="p-4 rounded-xl bg-white border border-slate-200">
            <p className="text-xs font-medium text-slate-500">Degraded / Alerts</p>
            <p className={`text-2xl font-bold font-mono tabular-nums mt-1 ${degradedCount > 0 ? 'text-red-700' : 'text-slate-900'}`}>
              {degradedCount}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 space-y-4">
            {loading ? (
              <div className="p-6 bg-white border border-slate-200 rounded-xl text-sm text-slate-500">Loading servers…</div>
            ) : servers.length === 0 ? (
              <div className="p-8 bg-white border border-slate-200 rounded-xl text-center space-y-3">
                <Server className="w-8 h-8 text-slate-400 mx-auto" />
                <p className="text-sm text-slate-600">No VPS or dedicated servers registered yet.</p>
                <button type="button" onClick={() => setShowAdd(true)} className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg">
                  Register First Server
                </button>
              </div>
            ) : (
              servers.map((srv) => (
                <div
                  key={srv.id}
                  onClick={() => loadTelemetry(srv)}
                  className={`p-5 bg-white border rounded-xl space-y-4 cursor-pointer transition-colors ${
                    selectedServer?.id === srv.id ? 'border-blue-700 ring-1 ring-blue-700/20' : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <h3 className="text-sm font-bold text-slate-900">{srv.name}</h3>
                        <StatusText status={srv.status} />
                      </div>
                      <p className="text-xs text-slate-500 font-mono mt-0.5">
                        {srv.ipAddress} · {srv.provider} ({srv.region}) · {srv.operatingSystem}
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {srv.cpuCores} vCPU ({srv.cpuModel}) · {srv.ramGb} GB RAM · {srv.storageGb} GB Disk · Token {srv.agentTokenPrefix}••
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDelete(srv.id);
                      }}
                      className="p-1.5 text-slate-400 hover:text-red-700"
                      aria-label={`Delete ${srv.name}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <UsageBar label="CPU" percent={srv.cpuPercent} />
                    <UsageBar label="RAM" percent={srv.ramPercent} />
                    <UsageBar label="Disk" percent={srv.diskPercent} />
                  </div>

                  <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 pt-1 border-t border-slate-100">
                    <span>Network: {srv.networkMbps} Mbps</span>
                    <span>
                      Uptime: {Math.floor(srv.uptimeSeconds / 86400)}d {Math.floor((srv.uptimeSeconds % 86400) / 3600)}h
                    </span>
                    <span>
                      {srv.lastHeartbeatAt ? `Heartbeat ${new Date(srv.lastHeartbeatAt).toLocaleString()}` : 'Awaiting agent heartbeat'}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="lg:col-span-5 space-y-4">
            {!selectedServer ? (
              <div className="p-6 bg-white border border-slate-200 rounded-xl text-xs text-slate-500 space-y-2">
                <div className="flex items-center gap-2 font-semibold text-slate-800 text-sm">
                  <Cpu className="w-4 h-4" />
                  <span>Server Telemetry &amp; Maintenance</span>
                </div>
                <p>Select a server on the left to inspect heartbeat metrics and log maintenance events.</p>
              </div>
            ) : (
              <>
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-200 flex items-center gap-2">
                    <Activity className="w-4 h-4 text-slate-500" />
                    <h3 className="text-sm font-bold text-slate-900">Telemetry — {selectedServer.name}</h3>
                  </div>
                  {metrics.length === 0 ? (
                    <p className="p-5 text-xs text-slate-500">No heartbeat snapshots received from agent yet.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto">
                      {metrics.map((m) => (
                        <div key={m.id} className="px-5 py-2 flex items-center justify-between text-[11px] font-mono">
                          <span className="text-slate-800">
                            CPU {m.cpuPercent}% · RAM {m.ramPercent}% · Disk {m.diskPercent}% · {m.networkMbps}Mbps
                          </span>
                          <span className="text-slate-500">{new Date(m.recordedAt).toLocaleTimeString()}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-200 flex items-center gap-2">
                    <Wrench className="w-4 h-4 text-slate-500" />
                    <h3 className="text-sm font-bold text-slate-900">Maintenance Log</h3>
                  </div>
                  <form onSubmit={handleLogMaintenance} className="p-4 border-b border-slate-100 space-y-2 bg-slate-50/50">
                    <div className="grid grid-cols-3 gap-2">
                      <input
                        type="text"
                        required
                        value={maintTitle}
                        onChange={(e) => setMaintTitle(e.target.value)}
                        placeholder="Kernel / Nginx update"
                        className="col-span-2 px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                      />
                      <select
                        value={maintStatus}
                        onChange={(e) => setMaintStatus(e.target.value as 'completed' | 'scheduled')}
                        className="px-2 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="completed">Completed</option>
                        <option value="scheduled">Scheduled</option>
                      </select>
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={maintNotes}
                        onChange={(e) => setMaintNotes(e.target.value)}
                        placeholder="Maintenance notes..."
                        className="flex-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                      />
                      <button
                        type="submit"
                        disabled={savingMaint}
                        className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-lg"
                      >
                        {savingMaint ? 'Saving…' : 'Log'}
                      </button>
                    </div>
                  </form>
                  {maintenance.length === 0 ? (
                    <p className="p-4 text-xs text-slate-500">No server maintenance records logged yet.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto">
                      {maintenance.map((rec) => (
                        <div key={rec.id} className="px-5 py-2.5 text-xs space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900">{rec.title}</span>
                            <StatusText status={rec.status} />
                          </div>
                          {rec.notes && <p className="text-slate-600">{rec.notes}</p>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 overflow-y-auto">
          <div className="w-full max-w-lg bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">Register VPS Server</h2>
              <button type="button" onClick={() => setShowAdd(false)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleRegister} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Server Name</label>
                  <input type="text" required value={name} onChange={(e) => setName(e.target.value)} placeholder="EU Edge Node 01" className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">IP Address</label>
                  <input type="text" required value={ipAddress} onChange={(e) => setIpAddress(e.target.value)} placeholder="167.99.210.14" className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Provider</label>
                  <input type="text" value={provider} onChange={(e) => setProvider(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Region</label>
                  <input type="text" value={region} onChange={(e) => setRegion(e.target.value)} className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Operating System</label>
                  <input type="text" value={os} onChange={(e) => setOs(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">CPU Model</label>
                  <input type="text" value={cpuModel} onChange={(e) => setCpuModel(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">vCPU Cores</label>
                  <input type="number" value={cpuCores} onChange={(e) => setCpuCores(e.target.value)} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">RAM (GB)</label>
                  <input type="number" value={ramGb} onChange={(e) => setRamGb(e.target.value)} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">Storage (GB)</label>
                  <input type="number" value={storageGb} onChange={(e) => setStorageGb(e.target.value)} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowAdd(false)} className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg">Cancel</button>
                <button type="submit" disabled={saving} className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50">
                  {saving ? 'Registering…' : 'Register Server'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
}
