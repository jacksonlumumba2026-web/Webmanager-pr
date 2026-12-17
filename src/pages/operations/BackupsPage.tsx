import React, { useCallback, useEffect, useState } from 'react';
import { Archive, CalendarClock, Download, Play, RotateCcw, ShieldCheck } from 'lucide-react';
import { DashboardLayout } from '../../components/layouts/DashboardLayout.tsx';
import { StatusText } from '../../components/common/StatusText.tsx';
import { useAuth } from '../../context/AuthContext.tsx';
import { apiRequest, getActiveWorkspaceId } from '../../services/api.ts';
import type {
  BackupScheduleRecord,
  WebsiteBackupRecord,
  WebsiteRecord,
} from '../../types/index.ts';

interface BackupsResponse {
  backups: WebsiteBackupRecord[];
  schedules: BackupScheduleRecord[];
}

export function BackupsPage() {
  const { getAuthToken } = useAuth();
  const [backups, setBackups] = useState<WebsiteBackupRecord[]>([]);
  const [schedules, setSchedules] = useState<BackupScheduleRecord[]>([]);
  const [websites, setWebsites] = useState<WebsiteRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [websiteId, setWebsiteId] = useState('');
  const [backupType, setBackupType] = useState<'manual' | 'daily' | 'weekly'>('manual');
  const [retentionDays, setRetentionDays] = useState('30');
  const [runningBackup, setRunningBackup] = useState(false);

  const [schedWebsiteId, setSchedWebsiteId] = useState('');
  const [schedFreq, setSchedFreq] = useState<'daily' | 'weekly' | 'manual'>('daily');
  const [schedRetention, setSchedRetention] = useState('30');
  const [schedEnabled, setSchedEnabled] = useState(true);
  const [savingSched, setSavingSched] = useState(false);
  const [runningSchedules, setRunningSchedules] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [bRes, sites] = await Promise.all([
        apiRequest<BackupsResponse>('/api/backups'),
        apiRequest<WebsiteRecord[]>('/api/websites'),
      ]);
      setBackups(bRes.backups);
      setSchedules(bRes.schedules);
      setWebsites(sites);
      if (!websiteId && sites.length > 0) setWebsiteId(sites[0].id);
      if (!schedWebsiteId && sites.length > 0) setSchedWebsiteId(sites[0].id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load backups.');
    } finally {
      setLoading(false);
    }
  }, [websiteId, schedWebsiteId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleRunBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!websiteId) return;
    setRunningBackup(true);
    setError(null);
    setNotice(null);
    try {
      const created = await apiRequest<WebsiteBackupRecord>('/api/backups/run', {
        method: 'POST',
        body: JSON.stringify({
          websiteId,
          backupType,
          retentionDays: Number(retentionDays || 30),
        }),
      });
      setNotice(
        created.status === 'verified'
          ? `Backup verified (${created.filesCount} files, SHA-256 ${created.checksumSha256.slice(0, 12)}).`
          : 'Backup completed with warnings.'
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backup execution failed.');
    } finally {
      setRunningBackup(false);
    }
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!schedWebsiteId) return;
    setSavingSched(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/backups/schedules', {
        method: 'POST',
        body: JSON.stringify({
          websiteId: schedWebsiteId,
          frequency: schedFreq,
          retentionDays: Number(schedRetention || 30),
          isEnabled: schedEnabled,
        }),
      });
      setNotice('Automated backup retention schedule saved.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save schedule.');
    } finally {
      setSavingSched(false);
    }
  };

  const handleRunScheduledBackups = async () => {
    setRunningSchedules(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ checked: number; created: number; pruned: number }>(
        '/api/backups/run-scheduled',
        { method: 'POST', timeoutMs: 120_000 }
      );
      if (res.checked === 0) {
        setNotice('No scheduled backup policies are currently due.');
      } else {
        setNotice(
          `Checked ${res.checked} due schedule(s): created ${res.created} verified snapshot(s)${
            res.pruned > 0 ? ` and pruned ${res.pruned} expired archive(s)` : ''
          }.`
        );
      }
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Scheduled backup execution failed.');
    } finally {
      setRunningSchedules(false);
    }
  };

  const handleRestoreBackup = async (backupId: string) => {
    setRestoringId(backupId);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ restored: boolean; filesRestored: number }>(
        `/api/backups/${backupId}/restore`,
        { method: 'POST' }
      );
      setNotice(`Backup integrity verified & restored (${res.filesRestored} files written as draft).`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backup restore failed.');
    } finally {
      setRestoringId(null);
    }
  };

  const handleDownloadBackup = async (backup: WebsiteBackupRecord) => {
    setError(null);
    try {
      const token = await getAuthToken();
      const workspaceId = getActiveWorkspaceId();
      const headers: Record<string, string> = {
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (workspaceId) headers['X-Workspace-Id'] = workspaceId;
      const res = await fetch(`/api/backups/${backup.id}/download`, {
        credentials: 'same-origin',
        headers,
      });
      if (!res.ok) {
        const errPayload = await res.json().catch(() => null);
        throw new Error(errPayload?.error || 'Download failed.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `backup-${backup.websiteId.slice(0, 8)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backup download failed.');
    }
  };

  const siteMap = new Map(websites.map((w) => [w.id, w]));

  return (
    <DashboardLayout
      breadcrumbs={[{ label: 'Agency Console', to: '/dashboard' }, { label: 'Automated Backups' }]}
    >
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Verified Backups &amp; Off-Site Vault</h1>
          <p className="text-sm text-slate-600 mt-1">
            Create encrypted off-site snapshots, configure daily or weekly retention policies, verify SHA-256 integrity, and restore cleanly.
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

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Manual Backup Trigger */}
          <form onSubmit={handleRunBackup} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3.5">
            <div className="flex items-center gap-2 border-b border-slate-100 pb-2.5">
              <Archive className="w-4 h-4 text-slate-600" />
              <h2 className="text-sm font-bold text-slate-900">Run Verified Backup Snapshot</h2>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Website</label>
                <select value={websiteId} onChange={(e) => setWebsiteId(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
                  {websites.map((w) => (<option key={w.id} value={w.id}>{w.name}</option>))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Retention (days)</label>
                <input type="number" min={7} max={365} value={retentionDays} onChange={(e) => setRetentionDays(e.target.value)} className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg" />
              </div>
            </div>
            <div className="flex items-center justify-between gap-3 pt-1">
              <select value={backupType} onChange={(e) => setBackupType(e.target.value as typeof backupType)} className="px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white">
                <option value="manual">Manual Snapshot</option>
                <option value="daily">Daily Archive</option>
                <option value="weekly">Weekly Archive</option>
              </select>
              <button
                type="submit"
                disabled={runningBackup || !websiteId}
                className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50"
              >
                {runningBackup ? 'Creating & Verifying…' : 'Create Verified Backup'}
              </button>
            </div>
          </form>

          {/* Automated Schedule */}
          <form onSubmit={handleSaveSchedule} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
              <div className="flex items-center gap-2">
                <CalendarClock className="w-4 h-4 text-slate-600" />
                <h2 className="text-sm font-bold text-slate-900">Automated Backup Policy</h2>
              </div>
              <button
                type="button"
                onClick={handleRunScheduledBackups}
                disabled={runningSchedules}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md disabled:opacity-50"
              >
                <Play className="w-3 h-3" />
                <span>{runningSchedules ? 'Running Due…' : 'Run Due Schedules'}</span>
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Website</label>
                <select value={schedWebsiteId} onChange={(e) => setSchedWebsiteId(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
                  {websites.map((w) => (<option key={w.id} value={w.id}>{w.name}</option>))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Frequency</label>
                <select value={schedFreq} onChange={(e) => setSchedFreq(e.target.value as typeof schedFreq)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="manual">Manual Only</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Retention (days)</label>
                <input type="number" min={7} max={365} value={schedRetention} onChange={(e) => setSchedRetention(e.target.value)} className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg" />
              </div>
            </div>
            <div className="flex items-center justify-between pt-1">
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input type="checkbox" checked={schedEnabled} onChange={(e) => setSchedEnabled(e.target.checked)} className="rounded border-slate-300" />
                <span>Policy Active ({schedules.filter((s) => s.isEnabled).length} active site policies)</span>
              </label>
              <button
                type="submit"
                disabled={savingSched || !schedWebsiteId}
                className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50"
              >
                {savingSched ? 'Saving…' : 'Save Policy'}
              </button>
            </div>
          </form>
        </div>

        {/* Backup Vault Table */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-700" />
              <h2 className="text-sm font-bold text-slate-900">Verified Off-Site Backups</h2>
            </div>
            <span className="text-xs font-mono text-slate-500">{backups.length} snapshot(s)</span>
          </div>
          {loading ? (
            <div className="p-6 text-sm text-slate-500">Loading backups…</div>
          ) : backups.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No verified backups recorded yet. Run your first verified snapshot above.
            </div>
          ) : (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="py-2.5 px-4">Website</th>
                  <th className="py-2.5 px-4">Type &amp; Storage</th>
                  <th className="py-2.5 px-4">Checksum (SHA-256)</th>
                  <th className="py-2.5 px-4">Files / Size</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">Created</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {backups.map((b) => {
                  const site = siteMap.get(b.websiteId);
                  return (
                    <tr key={b.id} className="hover:bg-slate-50/50">
                      <td className="py-2.5 px-4 font-semibold text-slate-900">
                        {site?.name || b.websiteId.slice(0, 8)}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-600">
                        <span className="capitalize">{b.backupType}</span> · {b.storageProvider}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-600">
                        {b.checksumSha256.slice(0, 14)}…
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-700">
                        {b.filesCount} files · {(b.sizeBytes / 1024).toFixed(1)} KB
                      </td>
                      <td className="py-2.5 px-4">
                        <StatusText status={b.status} />
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                        {new Date(b.createdAt).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-4 text-right space-x-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleDownloadBackup(b)}
                          className="inline-flex items-center gap-1 font-medium text-blue-700 hover:underline"
                        >
                          <Download className="w-3 h-3" />
                          <span>Export</span>
                        </button>
                        <button
                          type="button"
                          disabled={restoringId === b.id}
                          onClick={() => handleRestoreBackup(b.id)}
                          className="inline-flex items-center gap-1 font-semibold text-amber-700 hover:underline disabled:opacity-50"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>{restoringId === b.id ? 'Restoring…' : 'Verify & Restore'}</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </DashboardLayout>
  );
}
