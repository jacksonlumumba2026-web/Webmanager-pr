import React, { useCallback, useEffect, useState } from 'react';
import { Ban, Lock, RefreshCw, ShieldAlert, ShieldCheck, Unlock } from 'lucide-react';
import { DashboardLayout } from '../../components/layouts/DashboardLayout.tsx';
import { StatusText } from '../../components/common/StatusText.tsx';
import { apiRequest } from '../../services/api.ts';
import type {
  GuardianOverviewResponse,
  SecurityBlockRecord,
  SecurityEventRecord,
  SecurityLockedProfileRecord,
  SecurityOverviewResponse,
} from '../../types/index.ts';

function formatDateTime(value: string | null): string {
  if (!value) return 'Never';
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return value;
  return dt.toLocaleString();
}

export function SecurityPage() {
  const [data, setData] = useState<SecurityOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Manual block form
  const [blockType, setBlockType] = useState<'ip' | 'email' | 'profile'>('ip');
  const [targetValue, setTargetValue] = useState('');
  const [durationMinutes, setDurationMinutes] = useState<string>('1440');
  const [reason, setReason] = useState('');
  const [submittingBlock, setSubmittingBlock] = useState(false);

  // Event filters
  const [severityFilter, setSeverityFilter] = useState<string>('all');
  const [featureFilter, setFeatureFilter] = useState<string>('all');
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [guardian, setGuardian] = useState<GuardianOverviewResponse | null>(null);
  const [sweepingGuardian, setSweepingGuardian] = useState(false);

  const loadOverview = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    else setRefreshing(true);
    try {
      const [res, guardianRes] = await Promise.all([
        apiRequest<SecurityOverviewResponse>('/api/security/overview', {
          skipCacheFallback: true,
        }),
        apiRequest<GuardianOverviewResponse>('/api/guardian/overview', {
          skipCacheFallback: true,
        }).catch(() => null),
      ]);
      setData(res);
      if (guardianRes) setGuardian(guardianRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load security overview.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const handleCreateBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmittingBlock(true);
    try {
      await apiRequest('/api/security/blocks', {
        method: 'POST',
        body: JSON.stringify({
          blockType,
          targetValue: targetValue.trim(),
          durationMinutes: durationMinutes === 'permanent' ? null : Number(durationMinutes),
          reason: reason.trim() || 'Manually blocked by agency administrator',
        }),
      });
      setTargetValue('');
      setReason('');
      setNotice('Security block activated across all workspace features.');
      await loadOverview(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create security block.');
    } finally {
      setSubmittingBlock(false);
    }
  };

  const handleLiftBlock = async (block: SecurityBlockRecord) => {
    setError(null);
    setNotice(null);
    setBusyActionId(block.id);
    try {
      await apiRequest(`/api/security/blocks/${block.id}`, { method: 'DELETE' });
      setNotice(`Removed block on ${block.targetValue}.`);
      await loadOverview(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove security block.');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleUnlockAccount = async (member: SecurityLockedProfileRecord) => {
    setError(null);
    setNotice(null);
    setBusyActionId(`unlock:${member.profileId}`);
    try {
      await apiRequest(`/api/security/profiles/${member.profileId}/unlock`, { method: 'POST' });
      setNotice(`Cleared sign-in lockout for ${member.email}.`);
      await loadOverview(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to unlock account.');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleRevokeSessions = async (member: SecurityLockedProfileRecord) => {
    setError(null);
    setNotice(null);
    setBusyActionId(`revoke:${member.profileId}`);
    try {
      await apiRequest(`/api/security/profiles/${member.profileId}/revoke-sessions`, {
        method: 'POST',
      });
      setNotice(`Signed out all active sessions for ${member.email}.`);
      await loadOverview(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke active sessions.');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleQuickBlockIp = (ip: string) => {
    setBlockType('ip');
    setTargetValue(ip);
    setDurationMinutes('1440');
    setReason('Suspicious activity observed in security log');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleRunGuardianSweep = async () => {
    setSweepingGuardian(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ scanned: number; flagged: number; restored?: number }>('/api/guardian/scan-all', {
        method: 'POST',
        timeoutMs: 120_000,
      });
      setNotice(
        `Site Guardian checked ${res.scanned} active website(s)` +
          `${res.restored && res.restored > 0 ? ` — auto-restored ${res.restored} broken/tampered site(s) to normal state` : ''}` +
          `${res.flagged > 0 ? ` — flagged ${res.flagged} needing review.` : !res.restored ? ' — all passed cleanly.' : '.'}`
      );
      await loadOverview(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to run workspace security sweep.');
    } finally {
      setSweepingGuardian(false);
    }
  };

  const handleScanSingleSite = async (websiteId: string, websiteName: string) => {
    setBusyActionId(`scan:${websiteId}`);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ summary: string }>(`/api/websites/${websiteId}/guardian/scan`, {
        method: 'POST',
        timeoutMs: 60_000,
      });
      setNotice(`${websiteName}: ${res.summary}`);
      await loadOverview(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Website security scan failed.');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleToggleSiteQuarantine = async (websiteId: string, websiteName: string, quarantine: boolean) => {
    setBusyActionId(`quarantine:${websiteId}`);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/websites/${websiteId}/guardian/quarantine`, {
        method: 'POST',
        body: JSON.stringify({
          quarantine,
          reason: quarantine ? 'Quarantined via Agency Security Console' : undefined,
        }),
      });
      setNotice(
        quarantine
          ? `${websiteName} placed in security quarantine (public traffic paused).`
          : `${websiteName} released from quarantine.`
      );
      await loadOverview(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update quarantine status.');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleRestoreSiteNormal = async (websiteId: string, websiteName: string) => {
    setBusyActionId(`restore:${websiteId}`);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ reason: string }>(`/api/websites/${websiteId}/guardian/restore`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Restored to normal baseline from Agency Security Console' }),
      });
      setNotice(`${websiteName}: ${res.reason}`);
      await loadOverview(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to restore website to normal state.');
    } finally {
      setBusyActionId(null);
    }
  };

  const events: SecurityEventRecord[] = data?.events || [];
  const filteredEvents = events.filter((ev) => {
    if (severityFilter !== 'all' && ev.severity !== severityFilter) return false;
    if (featureFilter !== 'all' && ev.feature !== featureFilter) return false;
    return true;
  });

  const blocks = data?.blocks || [];
  const lockedProfiles = data?.lockedProfiles || [];

  return (
    <DashboardLayout
      breadcrumbs={[{ label: 'Agency Console', to: '/dashboard' }, { label: 'Security & Blocks' }]}
      action={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleRunGuardianSweep}
            disabled={sweepingGuardian}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap disabled:opacity-60"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>{sweepingGuardian ? 'Scanning Sites…' : 'Run Site Security Sweep'}</span>
          </button>
          <button
            type="button"
            onClick={() => loadOverview(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Security & Activity Protection</h1>
          <p className="text-sm text-slate-600 mt-1">
            Monitor suspicious requests, automatic blocks, sign-in lockouts, and active session controls across every portal feature.
          </p>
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

        {/* Summary KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Active Blocks</span>
              <Ban className="w-4 h-4 text-red-600" />
            </div>
            <p className="text-2xl font-bold text-slate-900 mt-2">
              {loading ? '—' : data?.metrics?.activeBlocksCount ?? 0}
            </p>
            <p className="text-xs text-slate-500 mt-1">Blocked IPs, emails, or accounts</p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Blocked Threats (24h)</span>
              <ShieldAlert className="w-4 h-4 text-amber-600" />
            </div>
            <p className="text-2xl font-bold text-slate-900 mt-2">
              {loading ? '—' : data?.metrics?.blocked24hCount ?? 0}
            </p>
            <p className="text-xs text-slate-500 mt-1">Automatically stopped in last 24h</p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>High Alerts (24h)</span>
              <ShieldCheck className="w-4 h-4 text-blue-700" />
            </div>
            <p className="text-2xl font-bold text-slate-900 mt-2">
              {loading ? '—' : data?.metrics?.highAlerts24hCount ?? 0}
            </p>
            <p className="text-xs text-slate-500 mt-1">High or critical severity events</p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Locked Accounts</span>
              <Lock className="w-4 h-4 text-slate-700" />
            </div>
            <p className="text-2xl font-bold text-slate-900 mt-2">
              {loading ? '—' : data?.metrics?.lockedAccountsCount ?? 0}
            </p>
            <p className="text-xs text-slate-500 mt-1">Temporarily locked or suspended</p>
          </div>
        </div>

        {/* Autonomous Site Guardian: Website Malware, Breakage & Auto-Rollback Shield */}
        {guardian && (
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Autonomous Site Guardian (Malware &amp; Breakage Prevention)
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Automatically screens uploads, GitHub syncs, and publishes for malicious code or broken builds, rolls back faulty deploys, and monitors live security headers.
                </p>
              </div>
              <div className="flex items-center gap-4 text-xs">
                <div className="text-right">
                  <span className="text-slate-500 block">Avg Safety Score</span>
                  <span className="font-mono font-bold text-slate-900 text-sm">
                    {guardian.metrics.averageScore}/100
                  </span>
                </div>
                <div className="text-right">
                  <span className="text-slate-500 block">Blocked / Rollbacks / Healed</span>
                  <span className="font-mono font-bold text-slate-900 text-sm">
                    {guardian.metrics.blockedPublishesCount} / {guardian.metrics.autoRollbacksCount} / {guardian.metrics.autoRestoredCount ?? 0}
                  </span>
                </div>
                <div className="text-right">
                  <span className="text-slate-500 block">Quarantined</span>
                  <span
                    className={`font-mono font-bold text-sm ${
                      guardian.metrics.quarantinedCount > 0 ? 'text-red-700' : 'text-emerald-700'
                    }`}
                  >
                    {guardian.metrics.quarantinedCount}
                  </span>
                </div>
              </div>
            </div>

            {guardian.sites.length === 0 ? (
              <div className="p-6 text-sm text-slate-500">
                No websites in this workspace yet. Add a website to enable automatic security and breakage protection.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-5 py-3">Website</th>
                      <th className="px-5 py-3">Safety Score</th>
                      <th className="px-5 py-3">Protection Status</th>
                      <th className="px-5 py-3">Latest Check</th>
                      <th className="px-5 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {guardian.sites.map((site) => (
                      <tr key={site.id} className="hover:bg-slate-50/60">
                        <td className="px-5 py-3 align-top">
                          <p className="text-xs font-semibold text-slate-900">{site.name}</p>
                          <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                            {site.domain || site.liveUrl || site.hostingProvider}
                          </p>
                        </td>
                        <td className="px-5 py-3 align-top">
                          <span
                            className={`font-mono text-xs font-bold ${
                              site.securityScore >= 85
                                ? 'text-emerald-700'
                                : site.securityScore >= 60
                                  ? 'text-amber-700'
                                  : 'text-red-700'
                            }`}
                          >
                            {site.securityScore}/100
                          </span>
                        </td>
                        <td className="px-5 py-3 align-top text-xs">
                          {site.isQuarantined ? (
                            <span className="font-semibold text-red-700 block">Quarantined</span>
                          ) : site.guardianEnabled ? (
                            <span className="font-semibold text-emerald-700 block">
                              {site.autoRestoreEnabled !== false ? 'Self-Healing Active' : 'Protected'}
                            </span>
                          ) : (
                            <span className="text-slate-500 block">Paused</span>
                          )}
                          {site.hasVerifiedBaseline && (
                            <span className="text-[11px] text-slate-500">Baseline verified</span>
                          )}
                        </td>
                        <td className="px-5 py-3 align-top">
                          <p className="text-xs text-slate-700">
                            {site.lastGuardianSummary || 'No scheduled scan run yet.'}
                          </p>
                          {site.lastGuardianScanAt && (
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              {formatDateTime(site.lastGuardianScanAt)}
                            </p>
                          )}
                        </td>
                        <td className="px-5 py-3 align-top text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            disabled={busyActionId === `scan:${site.id}`}
                            onClick={() => handleScanSingleSite(site.id, site.name)}
                            className="px-2.5 py-1 text-xs font-semibold text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50"
                          >
                            {busyActionId === `scan:${site.id}` ? 'Checking…' : 'Check Now'}
                          </button>
                          <button
                            type="button"
                            disabled={busyActionId === `restore:${site.id}`}
                            onClick={() => handleRestoreSiteNormal(site.id, site.name)}
                            className="px-2.5 py-1 text-xs font-semibold text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 disabled:opacity-50"
                          >
                            {busyActionId === `restore:${site.id}` ? 'Restoring…' : 'Restore Normal'}
                          </button>
                          <button
                            type="button"
                            disabled={busyActionId === `quarantine:${site.id}`}
                            onClick={() =>
                              handleToggleSiteQuarantine(site.id, site.name, !site.isQuarantined)
                            }
                            className={`px-2.5 py-1 text-xs font-semibold rounded-md border disabled:opacity-50 ${
                              site.isQuarantined
                                ? 'text-emerald-700 bg-emerald-50 border-emerald-200 hover:bg-emerald-100'
                                : 'text-red-700 bg-red-50 border-red-200 hover:bg-red-100'
                            }`}
                          >
                            {site.isQuarantined ? 'Release' : 'Quarantine'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Manual Block Rule Form + Active Blocks */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form
            onSubmit={handleCreateBlock}
            className="bg-white border border-slate-200 rounded-xl p-6 space-y-4 h-fit"
          >
            <div>
              <h2 className="text-base font-bold text-slate-900">Block IP or Account</h2>
              <p className="text-xs text-slate-600 mt-1">
                Immediately block an IP address, email, or user account from accessing any route or hosted action.
              </p>
            </div>

            <div>
              <label htmlFor="block-type" className="block text-xs font-medium text-slate-700 mb-1.5">
                Block Type
              </label>
              <select
                id="block-type"
                value={blockType}
                onChange={(e) => setBlockType(e.target.value as 'ip' | 'email' | 'profile')}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="ip">IP Address</option>
                <option value="email">Email Address</option>
                <option value="profile">User Account ID</option>
              </select>
            </div>

            <div>
              <label htmlFor="block-target" className="block text-xs font-medium text-slate-700 mb-1.5">
                {blockType === 'ip'
                  ? 'IP Address'
                  : blockType === 'email'
                  ? 'Email Address'
                  : 'Profile UUID'}
              </label>
              <input
                id="block-target"
                type="text"
                required
                value={targetValue}
                onChange={(e) => setTargetValue(e.target.value)}
                placeholder={
                  blockType === 'ip'
                    ? '203.0.113.42'
                    : blockType === 'email'
                    ? 'suspicious@example.com'
                    : 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label htmlFor="block-duration" className="block text-xs font-medium text-slate-700 mb-1.5">
                Block Duration
              </label>
              <select
                id="block-duration"
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="60">1 Hour</option>
                <option value="1440">24 Hours</option>
                <option value="10080">7 Days</option>
                <option value="permanent">Permanent until lifted</option>
              </select>
            </div>

            <div>
              <label htmlFor="block-reason" className="block text-xs font-medium text-slate-700 mb-1.5">
                Reason
              </label>
              <input
                id="block-reason"
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Repeated unauthorized probes or abuse"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <button
              type="submit"
              disabled={submittingBlock}
              className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60"
            >
              {submittingBlock ? 'Applying Block...' : 'Apply Security Block'}
            </button>
          </form>

          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="text-base font-bold text-slate-900">Active & Recent Blocks</h2>
            </div>
            {loading ? (
              <div className="p-6 text-sm text-slate-500">Loading security blocks...</div>
            ) : blocks.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No IP addresses or accounts are currently blocked. Suspicious probes and repeated brute-force attempts are automatically added here.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-5 py-3">Target</th>
                      <th className="px-5 py-3">Reason</th>
                      <th className="px-5 py-3">Hits</th>
                      <th className="px-5 py-3">Status</th>
                      <th className="px-5 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {blocks.map((block) => {
                      const expired =
                        block.expiresAt !== null && new Date(block.expiresAt).getTime() <= Date.now();
                      const currentlyActive = block.isActive && !expired;
                      return (
                        <tr key={block.id} className="hover:bg-slate-50/60">
                          <td className="px-5 py-3.5 align-top">
                            <p className="font-mono text-xs font-semibold text-slate-900">
                              {block.targetValue}
                            </p>
                            <p className="text-xs text-slate-500 uppercase mt-0.5">
                              {block.blockType} · {block.autoBlocked ? 'Auto' : 'Manual'}
                            </p>
                          </td>
                          <td className="px-5 py-3.5 align-top">
                            <p className="text-xs text-slate-800">{block.reason}</p>
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              {block.expiresAt
                                ? `Expires: ${formatDateTime(block.expiresAt)}`
                                : 'Permanent until removed'}
                            </p>
                          </td>
                          <td className="px-5 py-3.5 align-top text-xs font-medium text-slate-700">
                            {block.hitCount}
                          </td>
                          <td className="px-5 py-3.5 align-top">
                            <StatusText status={currentlyActive ? 'blocked' : 'lifted'} />
                          </td>
                          <td className="px-5 py-3.5 align-top text-right">
                            {currentlyActive ? (
                              <button
                                type="button"
                                disabled={busyActionId === block.id}
                                onClick={() => handleLiftBlock(block)}
                                className="px-2.5 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50"
                              >
                                Unblock
                              </button>
                            ) : (
                              <span className="text-xs text-slate-400">Lifted</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Account Lockouts & Session Controls */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-900">Account Lockouts & Session Controls</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Accounts with failed sign-in counters, temporary lockouts, or suspended workspace access.
              </p>
            </div>
          </div>
          {lockedProfiles.length === 0 ? (
            <div className="p-6 text-sm text-slate-500">
              All organization accounts are currently clear with zero failed sign-in lockouts.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-6 py-3">User</th>
                    <th className="px-6 py-3">Role</th>
                    <th className="px-6 py-3">Failed Attempts</th>
                    <th className="px-6 py-3">Lock Status</th>
                    <th className="px-6 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {lockedProfiles.map((member) => {
                    const isLocked =
                      Boolean(member.lockedUntil) &&
                      new Date(member.lockedUntil!).getTime() > Date.now();
                    return (
                      <tr key={member.profileId} className="hover:bg-slate-50/60">
                        <td className="px-6 py-3.5">
                          <p className="font-semibold text-slate-900">{member.fullName}</p>
                          <p className="text-xs text-slate-500">{member.email}</p>
                        </td>
                        <td className="px-6 py-3.5 text-xs text-slate-700 capitalize">
                          {member.role.replace('_', ' ')}
                        </td>
                        <td className="px-6 py-3.5 text-xs text-slate-700">
                          {member.failedLoginAttempts}
                        </td>
                        <td className="px-6 py-3.5 text-xs">
                          {isLocked ? (
                            <span className="text-red-700 font-semibold">
                              Locked until {formatDateTime(member.lockedUntil)}
                            </span>
                          ) : member.profileStatus === 'suspended' || member.memberStatus === 'suspended' ? (
                            <span className="text-amber-700 font-semibold">Suspended</span>
                          ) : (
                            <span className="text-slate-600">Warning ({member.failedLoginAttempts} failed)</span>
                          )}
                        </td>
                        <td className="px-6 py-3.5 text-right">
                          <div className="inline-flex items-center gap-2">
                            {(isLocked || member.failedLoginAttempts > 0) && (
                              <button
                                type="button"
                                disabled={busyActionId === `unlock:${member.profileId}`}
                                onClick={() => handleUnlockAccount(member)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100 disabled:opacity-50"
                              >
                                <Unlock className="w-3.5 h-3.5" />
                                <span>Unlock</span>
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={busyActionId === `revoke:${member.profileId}`}
                              onClick={() => handleRevokeSessions(member)}
                              className="px-2.5 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50"
                            >
                              Force Sign Out
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Live Security Events Log */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900">Suspicious Activity & Threat Log</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Real-time events across authentication, file uploads, GitHub sync, publishing, billing, and hosted routes.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter by severity"
                value={severityFilter}
                onChange={(e) => setSeverityFilter(e.target.value)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="all">All Severities</option>
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
              <select
                aria-label="Filter by feature"
                value={featureFilter}
                onChange={(e) => setFeatureFilter(e.target.value)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="all">All Features</option>
                <option value="auth">Authentication</option>
                <option value="files">Files & Imports</option>
                <option value="github">GitHub Sync</option>
                <option value="deployments">Deployments</option>
                <option value="uptime">Uptime Monitor</option>
                <option value="billing">Billing</option>
                <option value="security">Security Controls</option>
                <option value="system">System Shield</option>
              </select>
            </div>
          </div>

          {loading ? (
            <div className="p-6 text-sm text-slate-500">Loading security events...</div>
          ) : filteredEvents.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No suspicious activity events match your selected filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-5 py-3">Time</th>
                    <th className="px-5 py-3">Feature / Event</th>
                    <th className="px-5 py-3">Details</th>
                    <th className="px-5 py-3">Source IP / Actor</th>
                    <th className="px-5 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredEvents.map((ev) => {
                    const severityColor =
                      ev.severity === 'critical'
                        ? 'text-red-700 font-bold'
                        : ev.severity === 'high'
                        ? 'text-red-600 font-semibold'
                        : ev.severity === 'medium'
                        ? 'text-amber-700 font-semibold'
                        : 'text-slate-600';

                    return (
                      <tr key={ev.id} className="hover:bg-slate-50/60">
                        <td className="px-5 py-3.5 align-top text-xs text-slate-500 whitespace-nowrap">
                          {formatDateTime(ev.createdAt)}
                        </td>
                        <td className="px-5 py-3.5 align-top">
                          <p className={`text-xs uppercase ${severityColor}`}>
                            {ev.severity} · {ev.actionTaken}
                          </p>
                          <p className="text-xs font-medium text-slate-900 mt-0.5">
                            {ev.feature} · {ev.eventType}
                          </p>
                        </td>
                        <td className="px-5 py-3.5 align-top">
                          <p className="text-xs text-slate-800">{ev.reason}</p>
                          <p className="text-[11px] font-mono text-slate-500 mt-0.5 break-all">
                            {ev.method} {ev.path}
                          </p>
                        </td>
                        <td className="px-5 py-3.5 align-top">
                          <p className="text-xs font-mono text-slate-800">{ev.ipAddress || 'unknown'}</p>
                          {(ev.actorEmail || ev.actorName) && (
                            <p className="text-xs text-slate-500 mt-0.5">
                              {ev.actorName ? `${ev.actorName} ` : ''}
                              {ev.actorEmail ? `(${ev.actorEmail})` : ''}
                            </p>
                          )}
                        </td>
                        <td className="px-5 py-3.5 align-top text-right whitespace-nowrap">
                          {ev.ipAddress && ev.ipAddress !== 'unknown' && (
                            <button
                              type="button"
                              onClick={() => handleQuickBlockIp(ev.ipAddress!)}
                              className="px-2.5 py-1 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-md hover:bg-red-100"
                            >
                              Block IP
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </DashboardLayout>
  );
}
