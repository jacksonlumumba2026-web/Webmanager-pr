import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Copy,
  Database,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest } from '../../services/api.ts';
import type {
  WebsiteDatabaseEnvironment,
  WebsiteDatabaseProviderId,
  WebsiteDatabaseProviderMeta,
  WebsiteDatabaseRecord,
  WebsiteDatabasesResponse,
} from '../../types/index.ts';

interface WebsiteDatabasesPanelProps {
  websiteId: string;
  isAdminOrStaff: boolean;
}

const PROVIDER_BADGE_COLORS: Record<WebsiteDatabaseProviderId, string> = {
  supabase: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  firebase: 'bg-amber-50 text-amber-800 border-amber-200',
  postgresql: 'bg-blue-50 text-blue-800 border-blue-200',
  mysql: 'bg-cyan-50 text-cyan-800 border-cyan-200',
  mongodb: 'bg-green-50 text-green-800 border-green-200',
  turso: 'bg-teal-50 text-teal-800 border-teal-200',
  upstash_redis: 'bg-rose-50 text-rose-800 border-rose-200',
  custom: 'bg-slate-100 text-slate-800 border-slate-200',
};

export function WebsiteDatabasesPanel({
  websiteId,
  isAdminOrStaff,
}: WebsiteDatabasesPanelProps) {
  const [loading, setLoading] = useState(true);
  const [providers, setProviders] = useState<WebsiteDatabaseProviderMeta[]>([]);
  const [databases, setDatabases] = useState<WebsiteDatabaseRecord[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [canReveal, setCanReveal] = useState(false);

  const [selectedProvider, setSelectedProvider] = useState<WebsiteDatabaseProviderId>('supabase');
  const [label, setLabel] = useState('');
  const [environment, setEnvironment] = useState<WebsiteDatabaseEnvironment>('production');
  const [configValues, setConfigValues] = useState<Record<string, string>>({});
  const [visibleSecrets, setVisibleSecrets] = useState<Record<string, boolean>>({});
  const [testOnSave, setTestOnSave] = useState(true);
  const [syncToSecrets, setSyncToSecrets] = useState(true);
  const [editingDbId, setEditingDbId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [revealingId, setRevealingId] = useState<string | null>(null);
  const [revealedSnippets, setRevealedSnippets] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadDatabases = useCallback(async () => {
    setError(null);
    try {
      const data = await apiRequest<WebsiteDatabasesResponse>(`/api/websites/${websiteId}/databases`);
      setProviders(data.providers);
      setDatabases(data.databases);
      setCanManage(data.canManage);
      setCanReveal(data.canReveal);
      if (data.databases.length === 0 && data.canManage) {
        setShowForm(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load database connections.');
    } finally {
      setLoading(false);
    }
  }, [websiteId]);

  useEffect(() => {
    loadDatabases();
  }, [loadDatabases]);

  const activeMeta = useMemo(
    () => providers.find((p) => p.id === selectedProvider) || providers[0] || null,
    [providers, selectedProvider]
  );

  const handleSelectProvider = (providerId: WebsiteDatabaseProviderId) => {
    if (editingDbId) return;
    setSelectedProvider(providerId);
    const meta = providers.find((p) => p.id === providerId);
    const defaults: Record<string, string> = {};
    if (meta) {
      for (const field of meta.fields) {
        if (field.defaultValue) defaults[field.key] = field.defaultValue;
      }
    }
    setConfigValues(defaults);
    setVisibleSecrets({});
  };

  const resetForm = () => {
    setEditingDbId(null);
    setLabel('');
    setEnvironment('production');
    setConfigValues({});
    setVisibleSecrets({});
    setTestOnSave(true);
    setSyncToSecrets(true);
    setShowForm(false);
  };

  const handleStartEdit = async (record: WebsiteDatabaseRecord) => {
    setError(null);
    setNotice(null);
    setEditingDbId(record.id);
    setSelectedProvider(record.provider);
    setLabel(record.label);
    setEnvironment(record.environment);
    setVisibleSecrets({});

    if (canReveal) {
      try {
        const revealed = await apiRequest<{
          id: string;
          provider: WebsiteDatabaseProviderId;
          config: Record<string, string>;
          envSnippet: string;
        }>(`/api/websites/${websiteId}/databases/${record.id}/reveal`, {
          method: 'POST',
        });
        setConfigValues(revealed.config || {});
      } catch {
        setConfigValues({});
      }
    } else {
      setConfigValues({});
    }
    setShowForm(true);
  };

  const handleSaveConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      if (editingDbId) {
        const res = await apiRequest<{
          database: WebsiteDatabaseRecord;
          syncedSecretKeys: string[];
        }>(`/api/websites/${websiteId}/databases/${editingDbId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            label: label.trim() || undefined,
            environment,
            config: configValues,
            testConnection: testOnSave,
            syncToSecrets,
          }),
        });
        setDatabases((prev) => prev.map((d) => (d.id === res.database.id ? res.database : d)));
        setNotice(
          `Updated ${res.database.label}.${
            res.syncedSecretKeys.length > 0
              ? ` Synced ${res.syncedSecretKeys.length} key(s) to Secrets Vault.`
              : ''
          }`
        );
      } else {
        const res = await apiRequest<{
          database: WebsiteDatabaseRecord;
          syncedSecretKeys: string[];
        }>(`/api/websites/${websiteId}/databases`, {
          method: 'POST',
          body: JSON.stringify({
            provider: selectedProvider,
            label: label.trim() || undefined,
            environment,
            config: configValues,
            testConnection: testOnSave,
            syncToSecrets,
          }),
        });
        setDatabases((prev) => [res.database, ...prev]);
        setNotice(
          res.database.status === 'connected'
            ? `Connected ${res.database.label}${
                res.database.lastServerInfo ? ` (${res.database.lastServerInfo})` : ''
              }.${
                res.syncedSecretKeys.length > 0
                  ? ` Synced ${res.syncedSecretKeys.length} key(s) into Secrets.`
                  : ''
              }`
            : `Saved ${res.database.label}${
                res.database.lastError ? ` (Test warning: ${res.database.lastError})` : ''
              }.`
        );
      }
      resetForm();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save database connection.');
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async (record: WebsiteDatabaseRecord) => {
    setTestingId(record.id);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        database: WebsiteDatabaseRecord;
        test: {
          connected: boolean;
          status: 'connected' | 'error';
          latencyMs: number;
          serverInfo: string | null;
          errorMessage: string | null;
        };
      }>(`/api/websites/${websiteId}/databases/${record.id}/test`, {
        method: 'POST',
      });
      setDatabases((prev) => prev.map((d) => (d.id === res.database.id ? res.database : d)));
      if (res.test.connected) {
        setNotice(
          `${res.database.label} connected in ${res.test.latencyMs}ms${
            res.test.serverInfo ? ` — ${res.test.serverInfo}` : ''
          }.`
        );
      } else {
        setError(`${res.database.label} test failed: ${res.test.errorMessage || 'Unreachable'}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to test connection.');
    } finally {
      setTestingId(null);
    }
  };

  const handleSyncToSecrets = async (record: WebsiteDatabaseRecord) => {
    setSyncingId(record.id);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ ok: boolean; syncedKeys: string[] }>(
        `/api/websites/${websiteId}/databases/${record.id}/sync-secrets`,
        { method: 'POST' }
      );
      setNotice(
        `Synced ${res.syncedKeys.length} env variable(s) (${res.syncedKeys.join(', ')}) to the Secrets Vault.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to sync credentials into Secrets.');
    } finally {
      setSyncingId(null);
    }
  };

  const handleToggleReveal = async (record: WebsiteDatabaseRecord) => {
    if (revealedSnippets[record.id]) {
      setRevealedSnippets((prev) => {
        const next = { ...prev };
        delete next[record.id];
        return next;
      });
      return;
    }
    setRevealingId(record.id);
    setError(null);
    try {
      const res = await apiRequest<{
        id: string;
        provider: WebsiteDatabaseProviderId;
        config: Record<string, string>;
        envSnippet: string;
      }>(`/api/websites/${websiteId}/databases/${record.id}/reveal`, {
        method: 'POST',
      });
      setRevealedSnippets((prev) => ({
        ...prev,
        [record.id]: res.envSnippet || JSON.stringify(res.config, null, 2),
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to decrypt database credentials.');
    } finally {
      setRevealingId(null);
    }
  };

  const handleCopySnippet = async (record: WebsiteDatabaseRecord) => {
    const snippet = revealedSnippets[record.id];
    if (!snippet) return;
    await navigator.clipboard.writeText(snippet);
    setCopiedId(record.id);
    setTimeout(() => setCopiedId((curr) => (curr === record.id ? null : curr)), 2000);
  };

  const handleDeleteConnection = async (record: WebsiteDatabaseRecord) => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/websites/${websiteId}/databases/${record.id}`, {
        method: 'DELETE',
      });
      setDatabases((prev) => prev.filter((d) => d.id !== record.id));
      setNotice(`Removed database connection "${record.label}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove database connection.');
    }
  };

  if (loading) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-6 text-sm text-slate-500">
        Loading database connections...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3.5 rounded-lg border border-red-200 bg-red-50 text-xs text-red-700 flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-red-500 hover:text-red-700">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {notice && (
        <div className="p-3.5 rounded-lg border border-emerald-200 bg-emerald-50 text-xs text-emerald-800 flex items-center justify-between gap-3">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-emerald-600 hover:text-emerald-900">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="bg-white rounded-xl border border-slate-200 p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-lg bg-slate-900 text-white shrink-0">
            <Database className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">External Database Connections</h2>
            <p className="text-xs text-slate-600 mt-1 max-w-2xl">
              Connect and verify this website&apos;s Supabase, Firebase, PostgreSQL, MySQL, MongoDB, Turso, or Redis database.
              Credentials are encrypted at rest with AES-256-GCM, masked in dashboards, and sync directly into the Secrets Vault for Vercel or Next.js builds.
            </p>
          </div>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => {
              if (showForm && !editingDbId) {
                setShowForm(false);
              } else {
                setEditingDbId(null);
                setLabel('');
                setEnvironment('production');
                setConfigValues({});
                setShowForm(true);
              }
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{showForm && !editingDbId ? 'Hide Form' : 'Connect Database'}</span>
          </button>
        )}
      </div>

      {canManage && showForm && (
        <form
          onSubmit={handleSaveConnection}
          className="bg-white rounded-xl border border-slate-200 p-5 space-y-5"
        >
          <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                {editingDbId ? `Edit ${activeMeta?.name || 'Database'} Connection` : 'New Database Connection'}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Choose the database engine used by this site and enter its connection details.
              </p>
            </div>
            <button
              type="button"
              onClick={resetForm}
              className="text-xs font-medium text-slate-500 hover:text-slate-800"
            >
              Cancel
            </button>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-2">Database Engine</label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {providers.map((provider) => {
                const active = selectedProvider === provider.id;
                return (
                  <button
                    key={provider.id}
                    type="button"
                    disabled={Boolean(editingDbId)}
                    onClick={() => handleSelectProvider(provider.id)}
                    className={`text-left p-2.5 rounded-lg border transition-colors ${
                      active
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-white text-slate-800 hover:border-slate-300 hover:bg-slate-50'
                    } disabled:opacity-60`}
                  >
                    <p className="text-xs font-bold truncate">{provider.name}</p>
                    <p
                      className={`text-[11px] mt-0.5 line-clamp-2 leading-snug ${
                        active ? 'text-slate-300' : 'text-slate-500'
                      }`}
                    >
                      {provider.tagline}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Connection Label (optional)
              </label>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={`${activeMeta?.name || 'Database'} Primary`}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Environment</label>
              <select
                value={environment}
                onChange={(e) => setEnvironment(e.target.value as WebsiteDatabaseEnvironment)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              >
                <option value="production">Production</option>
                <option value="staging">Staging</option>
                <option value="development">Development</option>
              </select>
            </div>
          </div>

          {activeMeta && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
              {activeMeta.fields.map((field) => {
                const value = configValues[field.key] ?? '';
                const isSecretVisible = Boolean(visibleSecrets[field.key]);
                return (
                  <div key={field.key} className={field.multiline ? 'md:col-span-2' : ''}>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      {field.label}
                      {field.required && !editingDbId ? ' *' : ''}
                    </label>
                    {field.multiline ? (
                      <textarea
                        rows={4}
                        value={value}
                        onChange={(e) =>
                          setConfigValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                        }
                        placeholder={
                          editingDbId && field.secret
                            ? 'Leave blank to keep stored credential'
                            : field.placeholder
                        }
                        className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                      />
                    ) : (
                      <div className="relative">
                        <input
                          type={field.secret && !isSecretVisible ? 'password' : 'text'}
                          value={value}
                          onChange={(e) =>
                            setConfigValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                          }
                          placeholder={
                            editingDbId && field.secret
                              ? 'Leave blank to keep stored secret'
                              : field.placeholder
                          }
                          className={`w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg ${
                            field.secret ? 'pr-9' : ''
                          }`}
                        />
                        {field.secret && (
                          <button
                            type="button"
                            onClick={() =>
                              setVisibleSecrets((prev) => ({
                                ...prev,
                                [field.key]: !prev[field.key],
                              }))
                            }
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                          >
                            {isSecretVisible ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-4 pt-3 border-t border-slate-100">
            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={testOnSave}
                  onChange={(e) => setTestOnSave(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>Test live connection on save</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={syncToSecrets}
                  onChange={(e) => setSyncToSecrets(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>Sync env keys into Secrets Vault</span>
              </label>
            </div>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>{saving ? 'Saving...' : editingDbId ? 'Update Connection' : 'Save Database Connection'}</span>
            </button>
          </div>
        </form>
      )}

      <div className="space-y-3">
        {databases.length === 0 ? (
          <div className="bg-white rounded-xl border border-slate-200 p-8 text-center">
            <Database className="w-8 h-8 text-slate-300 mx-auto mb-2" />
            <p className="text-sm font-semibold text-slate-800">No external databases linked yet</p>
            <p className="text-xs text-slate-500 mt-1">
              Add your website&apos;s Supabase project, Firebase Firestore project, or SQL/NoSQL database above to verify connectivity and manage environment variables.
            </p>
          </div>
        ) : (
          databases.map((dbItem) => {
            const meta = providers.find((p) => p.id === dbItem.provider);
            const badgeClass =
              PROVIDER_BADGE_COLORS[dbItem.provider] || PROVIDER_BADGE_COLORS.custom;
            const revealed = revealedSnippets[dbItem.id];

            return (
              <div
                key={dbItem.id}
                className="bg-white rounded-xl border border-slate-200 p-5 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 text-[11px] font-semibold rounded border ${badgeClass}`}
                      >
                        {meta?.name || dbItem.provider}
                      </span>
                      <h3 className="text-sm font-bold text-slate-900">{dbItem.label}</h3>
                      <span className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                        {dbItem.environment}
                      </span>
                      {dbItem.status === 'connected' ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Connected{dbItem.lastLatencyMs ? ` (${dbItem.lastLatencyMs}ms)` : ''}</span>
                        </span>
                      ) : dbItem.status === 'error' ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-700">
                          <ShieldAlert className="w-3.5 h-3.5" />
                          <span>Connection Error</span>
                        </span>
                      ) : (
                        <span className="text-[11px] font-medium text-slate-500">Not Tested</span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                      <span className="font-mono text-slate-800">{dbItem.hostOrUrl}</span>
                      {dbItem.databaseName && (
                        <span>
                          DB: <span className="font-mono text-slate-800">{dbItem.databaseName}</span>
                        </span>
                      )}
                      <span>
                        Key: <span className="font-mono">{dbItem.maskedPreview}</span>
                      </span>
                    </div>

                    {dbItem.lastServerInfo && (
                      <p className="text-xs text-emerald-700">{dbItem.lastServerInfo}</p>
                    )}
                    {dbItem.lastError && (
                      <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-2.5 py-1.5 mt-1">
                        {dbItem.lastError}
                      </p>
                    )}

                    {dbItem.envKeys.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        {dbItem.envKeys.map((key) => (
                          <span
                            key={key}
                            className="inline-flex items-center px-1.5 py-0.5 text-[11px] font-mono bg-slate-100 text-slate-700 rounded"
                          >
                            {key}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={testingId === dbItem.id}
                      onClick={() => handleTestConnection(dbItem)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-60"
                    >
                      {testingId === dbItem.id ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Activity className="w-3.5 h-3.5" />
                      )}
                      <span>{testingId === dbItem.id ? 'Testing...' : 'Test'}</span>
                    </button>

                    {canManage && (
                      <button
                        type="button"
                        disabled={syncingId === dbItem.id}
                        onClick={() => handleSyncToSecrets(dbItem)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 disabled:opacity-60"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        <span>{syncingId === dbItem.id ? 'Syncing...' : 'Sync to Secrets'}</span>
                      </button>
                    )}

                    {canReveal && (
                      <button
                        type="button"
                        disabled={revealingId === dbItem.id}
                        onClick={() => handleToggleReveal(dbItem)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                      >
                        {revealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        <span>{revealed ? 'Hide .env' : 'Reveal .env'}</span>
                      </button>
                    )}

                    {canManage && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleStartEdit(dbItem)}
                          title="Edit connection"
                          className="p-1.5 text-slate-500 hover:text-slate-900 border border-slate-200 rounded-lg hover:bg-slate-50"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteConnection(dbItem)}
                          title="Remove connection"
                          className="p-1.5 text-slate-500 hover:text-red-700 border border-slate-200 rounded-lg hover:bg-red-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {revealed && (
                  <div className="bg-slate-900 text-slate-100 rounded-lg p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-300">
                        Decrypted .env Variables (Admin Only — Audited)
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopySnippet(dbItem)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold bg-slate-800 hover:bg-slate-700 text-white rounded"
                      >
                        <Copy className="w-3 h-3" />
                        <span>{copiedId === dbItem.id ? 'Copied' : 'Copy .env'}</span>
                      </button>
                    </div>
                    <pre className="text-xs font-mono overflow-x-auto whitespace-pre-wrap break-all">
                      {revealed}
                    </pre>
                  </div>
                )}
              </div>
            );
          })
        )}

        {!isAdminOrStaff && databases.length > 0 && (
          <p className="text-[11px] text-slate-500">
            Raw database credentials can only be revealed by Workspace Admins.
          </p>
        )}
      </div>
    </div>
  );
}
