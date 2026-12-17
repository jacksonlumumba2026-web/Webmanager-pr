import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  ScanSearch,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { apiRequest } from '../../services/api.ts';
import type {
  SecretScanFindingSummary,
  WebsiteSecretCategory,
  WebsiteSecretRecord,
  WebsiteSecretsResponse,
} from '../../types/index.ts';

interface WebsiteSecretsPanelProps {
  websiteId: string;
  isAdminOrStaff: boolean;
  onHideSecretsChanged?: (nextHideSecrets: boolean) => void;
  onFilesUpdated?: () => Promise<void> | void;
}

const CATEGORY_LABELS: Record<WebsiteSecretCategory, string> = {
  env: 'Environment Variable',
  api_key: 'API Key / Token',
  database: 'Database Credential',
  certificate: 'Private Key / Cert',
  other: 'Other Secret',
};

export function WebsiteSecretsPanel({
  websiteId,
  isAdminOrStaff,
  onHideSecretsChanged,
  onFilesUpdated,
}: WebsiteSecretsPanelProps) {
  const [loading, setLoading] = useState(true);
  const [hideSecrets, setHideSecrets] = useState(true);
  const [canManageSecrets, setCanManageSecrets] = useState(false);
  const [canRevealSecrets, setCanRevealSecrets] = useState(false);
  const [secrets, setSecrets] = useState<WebsiteSecretRecord[]>([]);
  const [findings, setFindings] = useState<SecretScanFindingSummary[] | null>(null);
  const [scannedFilesCount, setScannedFilesCount] = useState<number>(0);

  const [scanning, setScanning] = useState(false);
  const [hidingAll, setHidingAll] = useState(false);
  const [togglingProtection, setTogglingProtection] = useState(false);
  const [savingSecret, setSavingSecret] = useState(false);
  const [revealingId, setRevealingId] = useState<string | null>(null);
  const [revealedValues, setRevealedValues] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [keyName, setKeyName] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [showInputValue, setShowInputValue] = useState(false);
  const [category, setCategory] = useState<WebsiteSecretCategory>('env');
  const [description, setDescription] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadSecrets = useCallback(async () => {
    setError(null);
    try {
      const data = await apiRequest<WebsiteSecretsResponse>(`/api/websites/${websiteId}/secrets`);
      setHideSecrets(data.hideSecrets);
      setCanManageSecrets(data.canManageSecrets);
      setCanRevealSecrets(data.canRevealSecrets);
      setSecrets(data.secrets);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load website secrets.');
    } finally {
      setLoading(false);
    }
  }, [websiteId]);

  useEffect(() => {
    loadSecrets();
  }, [loadSecrets]);

  const handleToggleProtection = async () => {
    setTogglingProtection(true);
    setError(null);
    setNotice(null);
    try {
      const next = !hideSecrets;
      await apiRequest(`/api/websites/${websiteId}`, {
        method: 'PATCH',
        body: JSON.stringify({ hideSecrets: next }),
      });
      setHideSecrets(next);
      onHideSecretsChanged?.(next);
      setNotice(
        next
          ? 'Secret hiding protection is enabled. Sensitive files and inline credentials are blocked from live hosting, publishes, exports, and GitHub commits.'
          : 'Secret hiding protection has been disabled for this website.'
      );
      await onFilesUpdated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update secret hiding setting.');
    } finally {
      setTogglingProtection(false);
    }
  };

  const handleScanFiles = async () => {
    setScanning(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        scannedFilesCount: number;
        findingsCount: number;
        findings: SecretScanFindingSummary[];
      }>(`/api/websites/${websiteId}/secrets/scan`, {
        method: 'POST',
      });
      setFindings(res.findings);
      setScannedFilesCount(res.scannedFilesCount);
      if (res.findingsCount === 0) {
        setNotice(`Scanned ${res.scannedFilesCount} file(s). No exposed secrets detected in workspace files.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to scan files for exposed secrets.');
    } finally {
      setScanning(false);
    }
  };

  const handleHideAllExposed = async () => {
    setHidingAll(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        vaultedCount: number;
        redactedFilesCount: number;
        redactedSecretsCount: number;
      }>(`/api/websites/${websiteId}/secrets/hide-all`, {
        method: 'POST',
      });
      setHideSecrets(true);
      onHideSecretsChanged?.(true);
      await Promise.all([loadSecrets(), onFilesUpdated?.()]);
      setFindings([]);
      setNotice(
        `Protected secrets: moved ${res.vaultedCount} secret(s) to the encrypted vault and masked ${res.redactedSecretsCount} secret(s) across ${res.redactedFilesCount} file(s).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to hide exposed secrets.');
    } finally {
      setHidingAll(false);
    }
  };

  const handleAddSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSecret(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await apiRequest<WebsiteSecretRecord>(`/api/websites/${websiteId}/secrets`, {
        method: 'POST',
        body: JSON.stringify({
          keyName: keyName.trim().toUpperCase(),
          value: secretValue,
          category,
          description,
        }),
      });
      setKeyName('');
      setSecretValue('');
      setShowInputValue(false);
      setDescription('');
      setNotice(`Stored "${saved.keyName}" securely in encrypted vault.`);
      await loadSecrets();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save secret.');
    } finally {
      setSavingSecret(false);
    }
  };

  const handleRevealSecret = async (secretId: string) => {
    if (revealedValues[secretId] !== undefined) {
      setRevealedValues((prev) => {
        const next = { ...prev };
        delete next[secretId];
        return next;
      });
      return;
    }

    setRevealingId(secretId);
    setError(null);
    try {
      const data = await apiRequest<{ id: string; keyName: string; value: string }>(
        `/api/websites/${websiteId}/secrets/${secretId}/reveal`,
        { method: 'POST' }
      );
      setRevealedValues((prev) => ({ ...prev, [secretId]: data.value }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to decrypt secret.');
    } finally {
      setRevealingId(null);
    }
  };

  const handleCopyRevealed = async (secretId: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(secretId);
      setTimeout(() => {
        setCopiedId((cur) => (cur === secretId ? null : cur));
      }, 2000);
    } catch {
      setError('Could not copy secret to clipboard.');
    }
  };

  const handleDeleteSecret = async (secret: WebsiteSecretRecord) => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/websites/${websiteId}/secrets/${secret.id}`, {
        method: 'DELETE',
      });
      setRevealedValues((prev) => {
        const next = { ...prev };
        delete next[secret.id];
        return next;
      });
      setNotice(`Removed "${secret.keyName}" from encrypted vault.`);
      await loadSecrets();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete secret.');
    }
  };

  if (loading) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-6 text-sm text-slate-600">
        Loading website secret protection settings...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3 rounded-lg border border-red-200 bg-red-50 text-xs text-red-700 break-words">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3 rounded-lg border border-emerald-200 bg-emerald-50 text-xs text-emerald-700 break-words">
          {notice}
        </div>
      )}

      {/* Secret Hiding Protection Policy */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            {hideSecrets ? (
              <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0" />
            ) : (
              <ShieldAlert className="w-5 h-5 text-amber-700 shrink-0" />
            )}
            <h2 className="text-base font-bold text-slate-900">Website Secret Exposure Protection</h2>
          </div>
          <p className="text-xs text-slate-600 max-w-2xl leading-relaxed">
            Automatically blocks sensitive files (<span className="font-mono">.env</span>,{' '}
            <span className="font-mono">.pem</span>, <span className="font-mono">.key</span>, service credentials) and
            masks exposed API tokens across live site hosting, publish snapshots, ZIP downloads, GitHub commits, and
            read-only client views.
          </p>
          <div className="flex items-center gap-2 pt-1 text-xs font-medium">
            {hideSecrets ? (
              <span className="inline-flex items-center gap-1.5 text-emerald-700">
                <Lock className="w-3.5 h-3.5" />
                <span>Protection Active — Secrets hidden from public &amp; exports</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-amber-700">
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>Protection Paused — Enable to prevent secret leaks</span>
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={scanning}
            onClick={handleScanFiles}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
          >
            <ScanSearch className={`w-3.5 h-3.5 ${scanning ? 'animate-pulse' : ''}`} />
            <span>{scanning ? 'Scanning Files...' : 'Scan Files for Secrets'}</span>
          </button>

          {isAdminOrStaff && (
            <button
              type="button"
              disabled={togglingProtection}
              onClick={handleToggleProtection}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border whitespace-nowrap ${
                hideSecrets
                  ? 'border-slate-300 text-slate-700 bg-white hover:bg-slate-50'
                  : 'border-slate-900 text-white bg-slate-900 hover:bg-slate-800'
              }`}
            >
              {togglingProtection
                ? 'Updating...'
                : hideSecrets
                ? 'Disable Protection'
                : 'Enable Protection'}
            </button>
          )}
        </div>
      </div>

      {/* Scanner Results */}
      {findings !== null && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Source File Secret Scan Results</h3>
              <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                {scannedFilesCount} file(s) scanned · {findings.length} exposed item(s) found
              </p>
            </div>
            {findings.length > 0 && canManageSecrets && (
              <button
                type="button"
                disabled={hidingAll}
                onClick={handleHideAllExposed}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap"
              >
                <Lock className="w-3.5 h-3.5" />
                <span>{hidingAll ? 'Hiding Secrets...' : 'Hide All & Move to Vault'}</span>
              </button>
            )}
          </div>

          {findings.length === 0 ? (
            <div className="p-6 flex items-center gap-2.5 text-xs text-emerald-700">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>No exposed secrets or unprotected credential files detected in workspace drafts.</span>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                    <th className="py-2.5 px-4">File</th>
                    <th className="py-2.5 px-4">Line</th>
                    <th className="py-2.5 px-4">Detection</th>
                    <th className="py-2.5 px-4">Severity</th>
                    <th className="py-2.5 px-4">Masked Preview</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {findings.map((f, idx) => (
                    <tr key={`${f.fileId}-${f.line}-${idx}`} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-mono text-slate-900">{f.filePath}</td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600">{f.line}</td>
                      <td className="py-2.5 px-4 text-slate-700">{f.label}</td>
                      <td className="py-2.5 px-4">
                        <span
                          className={`font-semibold uppercase text-[11px] ${
                            f.severity === 'critical' ? 'text-red-700' : 'text-amber-700'
                          }`}
                        >
                          {f.severity}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-600">{f.maskedPreview}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Encrypted Website Secrets Vault */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Encrypted Website Secrets Vault</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Stored with AES-256-GCM encryption. Never included in live snapshots, ZIP exports, or GitHub commits.
              </p>
            </div>
            <button
              type="button"
              onClick={loadSecrets}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 border border-slate-200 rounded-md hover:bg-slate-50"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Refresh</span>
            </button>
          </div>

          {secrets.length === 0 ? (
            <div className="p-6 text-xs text-slate-500 space-y-1">
              <p className="font-medium text-slate-700">No secrets stored in the vault yet.</p>
              <p>
                Add API keys, database URLs, or environment secrets here instead of leaving them unmasked in website
                source files.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                    <th className="py-2.5 px-4">Key Name</th>
                    <th className="py-2.5 px-4">Category</th>
                    <th className="py-2.5 px-4">Value</th>
                    <th className="py-2.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {secrets.map((sec) => {
                    const revealed = revealedValues[sec.id];
                    return (
                      <tr key={sec.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4">
                          <div className="font-mono font-semibold text-slate-900">{sec.keyName}</div>
                          {(sec.description || sec.sourcePath) && (
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              {sec.description || sec.sourcePath}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-600">
                          {CATEGORY_LABELS[sec.category] || sec.category}
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-800 max-w-[220px]">
                          {revealed !== undefined ? (
                            <div className="flex items-center gap-1.5">
                              <span className="truncate bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded text-slate-900">
                                {revealed}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleCopyRevealed(sec.id, revealed)}
                                title="Copy secret"
                                className="p-1 text-slate-500 hover:text-slate-900"
                              >
                                <Copy className="w-3.5 h-3.5" />
                              </button>
                              {copiedId === sec.id && (
                                <span className="text-[11px] text-emerald-700 font-sans">Copied</span>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-500">{sec.maskedPreview}</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                          {canRevealSecrets && (
                            <button
                              type="button"
                              disabled={revealingId === sec.id}
                              onClick={() => handleRevealSecret(sec.id)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline disabled:opacity-50"
                            >
                              {revealed !== undefined ? (
                                <>
                                  <EyeOff className="w-3.5 h-3.5" />
                                  <span>Hide</span>
                                </>
                              ) : (
                                <>
                                  <Eye className="w-3.5 h-3.5" />
                                  <span>{revealingId === sec.id ? 'Decrypting...' : 'Reveal'}</span>
                                </>
                              )}
                            </button>
                          )}
                          {canManageSecrets && (
                            <button
                              type="button"
                              onClick={() => handleDeleteSecret(sec)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:underline"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Delete</span>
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

        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4 h-fit">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-slate-700" />
            <h3 className="text-sm font-bold text-slate-900">Store New Secret</h3>
          </div>

          {!canManageSecrets ? (
            <p className="text-xs text-slate-500">
              Read-only access: contact your agency administrator to add or rotate website secrets.
            </p>
          ) : (
            <form onSubmit={handleAddSecret} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Key Name *</label>
                <input
                  type="text"
                  required
                  value={keyName}
                  onChange={(e) => setKeyName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'))}
                  placeholder="PAYSTACK_SECRET_KEY"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-blue-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as WebsiteSecretCategory)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-700"
                >
                  <option value="env">Environment Variable</option>
                  <option value="api_key">API Key / Token</option>
                  <option value="database">Database Credential</option>
                  <option value="certificate">Private Key / Certificate</option>
                  <option value="other">Other Secret</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Secret Value *</label>
                <div className="relative">
                  <input
                    type={showInputValue ? 'text' : 'password'}
                    required
                    value={secretValue}
                    onChange={(e) => setSecretValue(e.target.value)}
                    placeholder="Paste sensitive key or connection string"
                    autoComplete="new-password"
                    className="w-full pl-3 pr-9 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-blue-700"
                  />
                  <button
                    type="button"
                    onClick={() => setShowInputValue((v) => !v)}
                    aria-label={showInputValue ? 'Mask input' : 'Show input'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    {showInputValue ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Description (Optional)</label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Production checkout webhook signing secret"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-blue-700"
                />
              </div>

              <button
                type="submit"
                disabled={savingSecret}
                className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{savingSecret ? 'Encrypting & Saving...' : 'Encrypt & Hide Secret'}</span>
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
