import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  History,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wrench,
} from 'lucide-react';
import { DashboardLayout } from '../../components/layouts/DashboardLayout.tsx';
import { StatusText } from '../../components/common/StatusText.tsx';
import { apiRequest } from '../../services/api.ts';
import type {
  AutoFixChangeRequestResult,
  DiagnosticFinding,
  DiagnosticRunSummary,
  DiagnosticSeverity,
  DiagnosticsOverviewResponse,
} from '../../types/index.ts';

function entityDestination(f: DiagnosticFinding): string | null {
  switch (f.entityType) {
    case 'website':
    case 'deployment':
      return f.entityType === 'website' ? `/websites/${f.entityId}` : '/dashboard/deployments';
    case 'backup':
      return '/dashboard/backups';
    case 'payment':
      return '/dashboard/billing';
    case 'security_block':
      return '/dashboard/security';
    case 'server':
      return '/dashboard/servers';
    case 'domain':
      return '/dashboard/domains';
    default:
      return null;
  }
}

function severityStyles(severity: DiagnosticSeverity): string {
  switch (severity) {
    case 'critical':
      return 'text-red-700 bg-red-50 border-red-200';
    case 'high':
      return 'text-amber-800 bg-amber-50 border-amber-200';
    case 'warning':
      return 'text-yellow-800 bg-yellow-50 border-yellow-200';
    default:
      return 'text-slate-700 bg-slate-50 border-slate-200';
  }
}

export function DiagnosticsPage() {
  const [data, setData] = useState<DiagnosticsOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [autoFixing, setAutoFixing] = useState(false);
  const [fixingRequestId, setFixingRequestId] = useState<string | null>(null);
  const [severityFilter, setSeverityFilter] = useState<'all' | DiagnosticSeverity>('all');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    try {
      const res = await apiRequest<DiagnosticsOverviewResponse>('/api/diagnostics/overview', {
        timeoutMs: 60_000,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load diagnostics overview.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const handleRunDiagnostics = async (autoFix: boolean) => {
    if (autoFix) setAutoFixing(true);
    else setScanning(true);
    setError(null);
    setNotice(null);
    try {
      const summary = await apiRequest<DiagnosticRunSummary>('/api/diagnostics/run', {
        method: 'POST',
        timeoutMs: 120_000,
        body: JSON.stringify({ autoFix }),
      });

      if (autoFix) {
        setNotice(
          summary.issuesFixed > 0
            ? `Auto-Heal fixed ${summary.issuesFixed} of ${summary.issuesFound} detected issue(s) across ${summary.websitesScanned} website(s) (${summary.backupsCreated} pre-fix backup snapshot(s) saved).`
            : summary.issuesFound === 0
            ? `Scan complete: ${summary.websitesScanned} website(s) and ${summary.filesScanned} file(s) are healthy.`
            : `Scanned ${summary.websitesScanned} website(s): found ${summary.issuesFound} issue(s) requiring manual review.`
        );
      } else {
        setNotice(
          `Diagnostic scan finished: ${summary.issuesFound} issue(s) found across ${summary.websitesScanned} website(s) and ${summary.filesScanned} file(s).`
        );
      }

      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Diagnostics run failed.');
    } finally {
      setScanning(false);
      setAutoFixing(false);
    }
  };

  const handleAutoFixChangeRequest = async (requestId: string) => {
    setFixingRequestId(requestId);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ result: AutoFixChangeRequestResult }>(
        `/api/change-requests/${requestId}/auto-fix`,
        {
          method: 'POST',
          timeoutMs: 120_000,
          body: JSON.stringify({ publishAfterFix: true }),
        }
      );
      setNotice(res.result.summary);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Automated fix attempt failed.');
    } finally {
      setFixingRequestId(null);
    }
  };

  const findings = data?.scan.findings || [];
  const filteredFindings =
    severityFilter === 'all'
      ? findings
      : findings.filter((f) => f.severity === severityFilter);
  const autoFixableCount = findings.filter((f) => f.autoFixable && !f.fixed).length;

  return (
    <DashboardLayout
      breadcrumbs={[{ label: 'Agency Console', to: '/dashboard' }, { label: 'Auto-Heal & Diagnostics' }]}
      action={
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={scanning || autoFixing}
            onClick={() => handleRunDiagnostics(false)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
            <span>{scanning ? 'Scanning…' : 'Scan Only'}</span>
          </button>
          <button
            type="button"
            disabled={scanning || autoFixing}
            onClick={() => handleRunDiagnostics(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50"
          >
            <Wrench className={`w-3.5 h-3.5 ${autoFixing ? 'animate-spin' : ''}`} />
            <span>{autoFixing ? 'Repairing…' : 'Scan & Auto-Fix All'}</span>
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Automated Diagnostics &amp; Self-Healing</h1>
            <p className="text-sm text-slate-600 mt-1">
              Continuously detects exposed secrets, HTML/mobile bugs, mixed content, stuck jobs, stale Paystack transactions, and resolves requested website changes automatically with pre-fix safety backups.
            </p>
          </div>
          <div className="text-xs font-medium text-slate-600 shrink-0">
            {data?.aiPatchingAvailable ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-emerald-200 bg-emerald-50 text-emerald-800">
                <Sparkles className="w-3.5 h-3.5" />
                <span>AI Code Patching Active</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 text-slate-700">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Deterministic Auto-Heal Active</span>
              </span>
            )}
          </div>
        </div>

        {error && (
          <div className="p-3 rounded-lg border border-red-200 bg-red-50 text-sm text-red-700">
            {error}
          </div>
        )}
        {notice && (
          <div className="p-3 rounded-lg border border-blue-200 bg-blue-50 text-sm text-blue-900">
            {notice}
          </div>
        )}

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-4 rounded-xl bg-white border border-slate-200">
            <p className="text-xs font-medium text-slate-500">Websites Scanned</p>
            <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
              {data?.scan.websitesScanned ?? 0}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5 font-mono">
              {data?.scan.filesScanned ?? 0} source file(s)
            </p>
          </div>
          <div className="p-4 rounded-xl bg-white border border-slate-200">
            <p className="text-xs font-medium text-slate-500">Detected Issues</p>
            <p
              className={`text-2xl font-bold font-mono tabular-nums mt-1 ${
                findings.length > 0 ? 'text-amber-700' : 'text-emerald-700'
              }`}
            >
              {findings.length}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {autoFixableCount} auto-fixable right now
            </p>
          </div>
          <div className="p-4 rounded-xl bg-white border border-slate-200">
            <p className="text-xs font-medium text-slate-500">Open Change Requests</p>
            <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
              {data?.openChangeRequests.length ?? 0}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">Eligible for one-click auto-fix</p>
          </div>
          <div className="p-4 rounded-xl bg-white border border-slate-200">
            <p className="text-xs font-medium text-slate-500">Last Scan</p>
            <p className="text-sm font-bold font-mono text-slate-900 mt-2">
              {data?.scan.scannedAt ? new Date(data.scan.scannedAt).toLocaleTimeString() : '—'}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">Runs automatically every 15m</p>
          </div>
        </div>

        {/* Detected Issues & Self-Healing Queue */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-slate-600" />
              <h2 className="text-sm font-bold text-slate-900">Detected Errors, Bugs &amp; Health Findings</h2>
            </div>
            <div className="flex items-center gap-1.5 text-xs">
              {(['all', 'critical', 'high', 'warning', 'info'] as const).map((sev) => (
                <button
                  key={sev}
                  type="button"
                  onClick={() => setSeverityFilter(sev)}
                  className={`px-2.5 py-1 rounded-md font-medium capitalize border ${
                    severityFilter === sev
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {sev}
                </button>
              ))}
            </div>
          </div>

          {loading ? (
            <div className="p-6 text-sm text-slate-500">Running initial workspace scan…</div>
          ) : filteredFindings.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <CheckCircle2 className="w-7 h-7 text-emerald-600 mx-auto" />
              <p className="text-sm font-semibold text-slate-900">No active bugs or errors found</p>
              <p className="text-xs text-slate-500">
                All scanned website files, deployments, backups, servers, and pending payments look healthy.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {filteredFindings.map((f) => {
                const dest = entityDestination(f);
                return (
                  <div
                    key={f.id}
                    className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`text-[11px] font-semibold uppercase px-2 py-0.5 rounded border ${severityStyles(
                            f.severity
                          )}`}
                        >
                          {f.severity}
                        </span>
                        <span className="text-sm font-semibold text-slate-900">{f.title}</span>
                        {f.autoFixable && (
                          <span className="text-[11px] font-medium text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded">
                            Auto-Fixable
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-600">{f.description}</p>
                      <p className="text-[11px] font-mono text-slate-500">
                        {f.entityName}
                        {f.filePath ? ` · ${f.filePath}` : ''}
                      </p>
                    </div>
                    {dest && (
                      <Link
                        to={dest}
                        className="text-xs font-semibold text-blue-700 hover:underline shrink-0"
                      >
                        Inspect →
                      </Link>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Requested Changes Auto-Resolver */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-blue-700" />
              <h2 className="text-sm font-bold text-slate-900">
                Requested Changes Ready for Automated Resolution
              </h2>
            </div>
            <Link to="/dashboard/requests" className="text-xs font-semibold text-blue-700 hover:underline">
              All Change Requests →
            </Link>
          </div>
          {(data?.openChangeRequests || []).length === 0 ? (
            <p className="p-5 text-xs text-slate-500">No open change requests in queue.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {(data?.openChangeRequests || []).map((reqItem) => (
                <div
                  key={reqItem.id}
                  className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="space-y-1 max-w-2xl">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <span className="text-sm font-bold text-slate-900">{reqItem.title}</span>
                      <StatusText status={reqItem.status} />
                      <span className="text-[11px] text-slate-500 capitalize">
                        Priority: {reqItem.priority}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 line-clamp-2">{reqItem.description}</p>
                    <p className="text-[11px] text-slate-500">
                      {reqItem.websiteName} · {reqItem.clientBusiness || 'Agency Internal'}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={fixingRequestId === reqItem.id}
                    onClick={() => handleAutoFixChangeRequest(reqItem.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 shrink-0 self-start sm:self-center"
                  >
                    <Wrench className={`w-3.5 h-3.5 ${fixingRequestId === reqItem.id ? 'animate-spin' : ''}`} />
                    <span>{fixingRequestId === reqItem.id ? 'Fixing…' : 'Auto-Fix Now'}</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Repair & Maintenance Audit Trail */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center gap-2">
            <History className="w-4 h-4 text-slate-500" />
            <h2 className="text-sm font-bold text-slate-900">Automated Repair History</h2>
          </div>
          {(data?.maintenanceHistory || []).length === 0 && (data?.repairHistory || []).length === 0 ? (
            <p className="p-5 text-xs text-slate-500">No automated repairs recorded yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
              {(data?.maintenanceHistory || []).map((item) => (
                <div key={item.id} className="px-5 py-3 flex items-start justify-between gap-4 text-xs">
                  <div>
                    <p className="font-semibold text-slate-900">
                      {item.websiteName}: {item.title}
                    </p>
                    <p className="text-slate-600 mt-0.5">{item.notes}</p>
                  </div>
                  <span className="font-mono text-slate-500 shrink-0">
                    {new Date(item.performedAt).toLocaleString()}
                  </span>
                </div>
              ))}
              {(data?.repairHistory || []).map((log) => (
                <div key={log.id} className="px-5 py-3 flex items-start justify-between gap-4 text-xs bg-slate-50/40">
                  <div>
                    <p className="font-semibold text-slate-800">
                      {log.action} · by {log.actorName}
                    </p>
                    <p className="font-mono text-[11px] text-slate-500 mt-0.5">
                      {JSON.stringify(log.detailsJson)}
                    </p>
                  </div>
                  <span className="font-mono text-slate-500 shrink-0">
                    {new Date(log.createdAt).toLocaleString()}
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
