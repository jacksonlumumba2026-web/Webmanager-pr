import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ExternalLink, GitBranch, Play, Rocket, RotateCcw, Terminal } from 'lucide-react';
import { DashboardLayout } from '../../components/layouts/DashboardLayout.tsx';
import { StatusText } from '../../components/common/StatusText.tsx';
import { apiRequest } from '../../services/api.ts';
import type {
  DeploymentPipelineRecord,
  DeploymentRecord,
  WebsiteRecord,
} from '../../types/index.ts';

interface DeploymentsOverviewResponse {
  websites: WebsiteRecord[];
  pipelines: DeploymentPipelineRecord[];
  runs: DeploymentRecord[];
}

export function DeploymentsPage() {
  const [data, setData] = useState<DeploymentsOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [triggeringKey, setTriggeringKey] = useState<string | null>(null);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);
  const [selectedLogs, setSelectedLogs] = useState<DeploymentRecord | null>(null);

  // Configure pipeline form
  const [websiteId, setWebsiteId] = useState('');
  const [environment, setEnvironment] = useState<'production' | 'staging'>('production');
  const [branch, setBranch] = useState('main');
  const [buildCommand, setBuildCommand] = useState('npm run build');
  const [outputDirectory, setOutputDirectory] = useState('dist');
  const [savingPipe, setSavingPipe] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const res = await apiRequest<DeploymentsOverviewResponse>('/api/deployments/overview');
      setData(res);
      if (!websiteId && res.websites.length > 0) {
        setWebsiteId(res.websites[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load deployment center.');
    } finally {
      setLoading(false);
    }
  }, [websiteId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleSavePipeline = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!websiteId) return;
    setSavingPipe(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/deployments/pipelines', {
        method: 'POST',
        body: JSON.stringify({
          websiteId,
          environment,
          branch,
          buildCommand,
          outputDirectory,
        }),
      });
      setNotice(`Saved ${environment} pipeline configuration.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save pipeline.');
    } finally {
      setSavingPipe(false);
    }
  };

  const handleTriggerDeploy = async (siteId: string, env: 'staging' | 'production') => {
    const key = `${siteId}:${env}`;
    setTriggeringKey(key);
    setError(null);
    setNotice(null);
    try {
      const run = await apiRequest<DeploymentRecord>('/api/deployments/trigger', {
        method: 'POST',
        body: JSON.stringify({ websiteId: siteId, environment: env }),
      });
      setSelectedLogs(run);
      setNotice(`Deployment (${env}) completed: ${run.commitSha}`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Deployment run failed.');
    } finally {
      setTriggeringKey(null);
    }
  };

  const handleRollback = async (runId: string) => {
    setRollingBackId(runId);
    setError(null);
    setNotice(null);
    try {
      const run = await apiRequest<DeploymentRecord>(`/api/deployments/${runId}/rollback`, {
        method: 'POST',
      });
      setSelectedLogs(run);
      setNotice(`Rolled back successfully (${run.commitSha}).`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rollback failed.');
    } finally {
      setRollingBackId(null);
    }
  };

  const siteMap = new Map((data?.websites || []).map((w) => [w.id, w]));

  return (
    <DashboardLayout
      breadcrumbs={[{ label: 'Agency Console', to: '/dashboard' }, { label: 'Deployment Center' }]}
    >
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Deployment Center</h1>
          <p className="text-sm text-slate-600 mt-1">
            Configure isolated staging and production build pipelines, trigger verified deployments, inspect build logs, and roll back any snapshot cleanly.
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

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Pipeline Configuration */}
          <form
            onSubmit={handleSavePipeline}
            className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-3.5"
          >
            <div className="flex items-center gap-2 border-b border-slate-100 pb-2.5">
              <GitBranch className="w-4 h-4 text-slate-600" />
              <h2 className="text-sm font-bold text-slate-900">Configure Environment Pipeline</h2>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Website</label>
              <select
                value={websiteId}
                onChange={(e) => setWebsiteId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                {(data?.websites || []).map((w) => (
                  <option key={w.id} value={w.id}>{w.name}</option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Environment</label>
                <select
                  value={environment}
                  onChange={(e) => {
                    const next = e.target.value as 'production' | 'staging';
                    setEnvironment(next);
                    setBranch(next === 'staging' ? 'staging' : 'main');
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="production">Production</option>
                  <option value="staging">Staging</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Branch</label>
                <input
                  type="text"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Build Command</label>
                <input
                  type="text"
                  value={buildCommand}
                  onChange={(e) => setBuildCommand(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Output Directory</label>
                <input
                  type="text"
                  value={outputDirectory}
                  onChange={(e) => setOutputDirectory(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-2">
              <button
                type="submit"
                disabled={savingPipe || !websiteId}
                className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50"
              >
                {savingPipe ? 'Saving…' : 'Save Pipeline'}
              </button>
              {websiteId && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={triggeringKey === `${websiteId}:staging`}
                    onClick={() => handleTriggerDeploy(websiteId, 'staging')}
                    className="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
                  >
                    <Play className="w-3 h-3" />
                    <span>Deploy Staging</span>
                  </button>
                  <button
                    type="button"
                    disabled={triggeringKey === `${websiteId}:production`}
                    onClick={() => handleTriggerDeploy(websiteId, 'production')}
                    className="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800"
                  >
                    <Rocket className="w-3 h-3" />
                    <span>Deploy Prod</span>
                  </button>
                </div>
              )}
            </div>
          </form>

          {/* Active Pipelines */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900">Website Pipelines</h2>
              <span className="text-xs text-slate-500 font-mono">
                {data?.pipelines.length ?? 0} configured
              </span>
            </div>
            {loading ? (
              <div className="p-6 text-sm text-slate-500">Loading pipelines…</div>
            ) : (data?.websites || []).length === 0 ? (
              <div className="p-6 text-xs text-slate-500">No websites created yet.</div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
                {(data?.websites || []).map((site) => {
                  const sitePipes = (data?.pipelines || []).filter((p) => p.websiteId === site.id);
                  return (
                    <div key={site.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <Link to={`/websites/${site.id}`} className="text-sm font-bold text-slate-900 hover:text-blue-700">
                          {site.name}
                        </Link>
                        <p className="text-xs font-mono text-slate-500">
                          {site.hostingProvider} ·{' '}
                          {sitePipes.length > 0
                            ? sitePipes.map((p) => `${p.environment}:${p.branch}`).join(' | ')
                            : 'Default pipeline'}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={triggeringKey === `${site.id}:staging`}
                          onClick={() => handleTriggerDeploy(site.id, 'staging')}
                          className="px-2.5 py-1 text-xs font-semibold text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50"
                        >
                          Staging
                        </button>
                        <button
                          type="button"
                          disabled={triggeringKey === `${site.id}:production`}
                          onClick={() => handleTriggerDeploy(site.id, 'production')}
                          className="px-2.5 py-1 text-xs font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800"
                        >
                          Publish Prod
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Build Logs Viewer */}
        {selectedLogs && (
          <div className="bg-slate-950 text-slate-100 rounded-xl p-4 space-y-2 border border-slate-800">
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-2 font-mono">
                <Terminal className="w-4 h-4 text-emerald-400" />
                <span>Build Output · {siteMap.get(selectedLogs.websiteId)?.name} ({selectedLogs.commitSha})</span>
              </div>
              <button type="button" onClick={() => setSelectedLogs(null)} className="text-slate-400 hover:text-white text-xs">
                Close
              </button>
            </div>
            <pre className="text-xs font-mono whitespace-pre-wrap leading-relaxed text-emerald-200/90">
              {selectedLogs.logOutput || 'No log lines recorded.'}
            </pre>
          </div>
        )}

        {/* Recent Deployment Runs + Rollback */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
          <div className="px-5 py-3.5 border-b border-slate-200">
            <h2 className="text-sm font-bold text-slate-900">Deployment History &amp; Rollbacks</h2>
          </div>
          {(data?.runs || []).length === 0 ? (
            <div className="p-6 text-xs text-slate-500">No deployment runs recorded yet.</div>
          ) : (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="py-2.5 px-4">Website</th>
                  <th className="py-2.5 px-4">Target</th>
                  <th className="py-2.5 px-4">Commit</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">Timestamp</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data?.runs || []).map((run) => {
                  const site = siteMap.get(run.websiteId);
                  return (
                    <tr key={run.id} className="hover:bg-slate-50/50">
                      <td className="py-2.5 px-4 font-semibold text-slate-900">
                        {site?.name || run.websiteId.slice(0, 8)}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-600">{run.provider}</td>
                      <td className="py-2.5 px-4 font-mono text-slate-700">{run.commitSha || '—'}</td>
                      <td className="py-2.5 px-4"><StatusText status={run.status} /></td>
                      <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                        {new Date(run.createdAt).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-4 text-right space-x-3 whitespace-nowrap">
                        {run.liveUrl && (
                          <a href={run.liveUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-blue-700 hover:underline">
                            <span>Open</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => setSelectedLogs(run)}
                          className="font-medium text-slate-700 hover:text-slate-900"
                        >
                          Logs
                        </button>
                        <button
                          type="button"
                          disabled={rollingBackId === run.id}
                          onClick={() => handleRollback(run.id)}
                          className="inline-flex items-center gap-1 font-semibold text-amber-700 hover:underline disabled:opacity-50"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>{rollingBackId === run.id ? 'Restoring…' : 'Rollback'}</span>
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
