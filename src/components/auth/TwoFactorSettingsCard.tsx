import React, { useState } from 'react';
import { Check, Copy, Download, KeyRound, ShieldCheck, ShieldOff } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { apiRequest } from '../../services/api.ts';

export function TwoFactorSettingsCard() {
  const { profile, refreshMe } = useAuth();
  const isEnabled = Boolean(profile?.totpEnabled);

  const [step, setStep] = useState<'idle' | 'setup' | 'backup_codes' | 'disable' | 'regenerate'>('idle');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [manualSecret, setManualSecret] = useState<string>('');
  const [confirmCode, setConfirmCode] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [disablePassword, setDisablePassword] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [regenCode, setRegenCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedCodes, setCopiedCodes] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handleStartSetup = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ qrDataUrl: string; manualSecret: string }>(
        '/api/auth/2fa/setup',
        { method: 'POST' }
      );
      setQrDataUrl(res.qrDataUrl);
      setManualSecret(res.manualSecret);
      setConfirmCode('');
      setStep('setup');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start authenticator setup.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ enabled: boolean; backupCodes: string[] }>(
        '/api/auth/2fa/confirm',
        {
          method: 'POST',
          body: JSON.stringify({ code: confirmCode }),
        }
      );
      setBackupCodes(res.backupCodes || []);
      setConfirmCode('');
      setStep('backup_codes');
      await refreshMe();
      setNotice('Two-factor authentication is now enabled. Save your recovery codes safely.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid verification code.');
    } finally {
      setBusy(false);
    }
  };

  const handleRegenerateCodes = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ backupCodes: string[] }>(
        '/api/auth/2fa/regenerate-backup-codes',
        {
          method: 'POST',
          body: JSON.stringify({ code: regenCode }),
        }
      );
      setBackupCodes(res.backupCodes || []);
      setRegenCode('');
      setStep('backup_codes');
      setNotice('New backup recovery codes generated. Previous codes are no longer valid.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to regenerate backup codes.');
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ message?: string }>('/api/auth/2fa/disable', {
        method: 'POST',
        body: JSON.stringify({
          code: disableCode,
          currentPassword: profile?.hasPassword ? disablePassword : undefined,
        }),
      });
      setDisableCode('');
      setDisablePassword('');
      setStep('idle');
      await refreshMe();
      setNotice(res.message || 'Two-factor authentication disabled.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to disable two-factor authentication.');
    } finally {
      setBusy(false);
    }
  };

  const handleCopySecret = async () => {
    if (!manualSecret) return;
    await navigator.clipboard.writeText(manualSecret).catch(() => {});
    setCopiedKey(true);
    window.setTimeout(() => setCopiedKey(false), 2000);
  };

  const handleCopyCodes = async () => {
    if (backupCodes.length === 0) return;
    await navigator.clipboard.writeText(backupCodes.join('\n')).catch(() => {});
    setCopiedCodes(true);
    window.setTimeout(() => setCopiedCodes(false), 2000);
  };

  const handleDownloadCodes = () => {
    const content = [
      'WebManager Pro — Two-Factor Recovery Codes',
      `Account: ${profile?.email || ''}`,
      'Each code can be used once if you lose access to your authenticator app:',
      '',
      ...backupCodes,
    ].join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'webmanager-pro-recovery-codes.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <KeyRound className="w-5 h-5 text-slate-700" />
          <div>
            <h2 className="text-base font-bold text-slate-900">Two-Factor Authentication (2FA)</h2>
            <p className="text-xs text-slate-500">
              Protect sign-ins with an authenticator app (Google Authenticator, 1Password, Authy) and backup recovery codes.
            </p>
          </div>
        </div>
        {isEnabled ? (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-mono font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>2FA Active</span>
          </span>
        ) : (
          <span className="px-2.5 py-1 text-xs font-mono font-medium text-slate-600 bg-slate-100 border border-slate-200 rounded">
            Not Enabled
          </span>
        )}
      </div>

      {error && (
        <div className="p-3 rounded-lg border border-red-200 bg-red-50 text-xs text-red-700">{error}</div>
      )}
      {notice && (
        <div className="p-3 rounded-lg border border-emerald-200 bg-emerald-50 text-xs text-emerald-700">
          {notice}
        </div>
      )}

      {step === 'idle' && !isEnabled && (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <p className="text-xs text-slate-600">
            Recommended for all agency owners, staff, and clients managing live deployments or credentials.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={handleStartSetup}
            className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60"
          >
            {busy ? 'Preparing...' : 'Enable Two-Factor Authentication'}
          </button>
        </div>
      )}

      {step === 'idle' && isEnabled && (
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            onClick={() => {
              setError(null);
              setNotice(null);
              setStep('regenerate');
            }}
            className="px-3.5 py-2 text-xs font-semibold text-slate-800 border border-slate-300 rounded-lg hover:bg-slate-50"
          >
            Regenerate Recovery Codes
          </button>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setNotice(null);
              setStep('disable');
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-red-700 border border-red-200 bg-red-50 rounded-lg hover:bg-red-100"
          >
            <ShieldOff className="w-3.5 h-3.5" />
            <span>Disable 2FA</span>
          </button>
        </div>
      )}

      {step === 'setup' && (
        <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
          <div className="md:col-span-4 flex flex-col items-center gap-2">
            {qrDataUrl && (
              <img
                src={qrDataUrl}
                alt="Authenticator QR Code"
                className="w-44 h-44 rounded-lg border border-slate-200 bg-white p-2"
              />
            )}
            <span className="text-[11px] text-slate-500 text-center">Scan with your authenticator app</span>
          </div>
          <form onSubmit={handleConfirmSetup} className="md:col-span-8 space-y-3">
            <div>
              <p className="text-xs font-semibold text-slate-800 mb-1">Or enter setup key manually</p>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-lg text-slate-900 select-all break-all">
                  {manualSecret}
                </code>
                <button
                  type="button"
                  onClick={handleCopySecret}
                  className="px-2.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 inline-flex items-center gap-1"
                >
                  {copiedKey ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedKey ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
            </div>
            <div>
              <label htmlFor="totp-confirm-code" className="block text-xs font-medium text-slate-700 mb-1">
                Enter 6-digit verification code to activate
              </label>
              <input
                id="totp-confirm-code"
                type="text"
                inputMode="numeric"
                pattern="[0-9\s]{6,8}"
                required
                value={confirmCode}
                onChange={(e) => setConfirmCode(e.target.value)}
                placeholder="123456"
                className="w-full max-w-xs px-3 py-2 text-sm font-mono tracking-widest border border-slate-300 rounded-lg bg-white"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60"
              >
                {busy ? 'Verifying...' : 'Confirm & Enable 2FA'}
              </button>
              <button
                type="button"
                onClick={() => setStep('idle')}
                className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {step === 'backup_codes' && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 space-y-3">
          <div className="space-y-1">
            <p className="text-xs font-bold text-amber-950">Save your one-time recovery codes</p>
            <p className="text-xs text-amber-900">
              Store these codes safely. Each code works once if you lose access to your authenticator device. They will not be shown again.
            </p>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {backupCodes.map((c) => (
              <code
                key={c}
                className="px-2.5 py-1.5 text-xs font-mono font-semibold text-center bg-white border border-amber-200 rounded text-slate-900"
              >
                {c}
              </code>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={handleCopyCodes}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              {copiedCodes ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedCodes ? 'Copied' : 'Copy All'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadCodes}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download .txt</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setBackupCodes([]);
                setStep('idle');
              }}
              className="ml-auto px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
            >
              Done
            </button>
          </div>
        </div>
      )}

      {step === 'regenerate' && (
        <form onSubmit={handleRegenerateCodes} className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
          <p className="text-xs font-semibold text-slate-800">
            Enter a current 6-digit authenticator code to generate 8 fresh backup recovery codes.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              inputMode="numeric"
              required
              value={regenCode}
              onChange={(e) => setRegenCode(e.target.value)}
              placeholder="6-digit code"
              className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg bg-white"
            />
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60"
            >
              {busy ? 'Generating...' : 'Generate New Codes'}
            </button>
            <button
              type="button"
              onClick={() => setStep('idle')}
              className="px-3 py-2 text-xs font-medium text-slate-600"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {step === 'disable' && (
        <form onSubmit={handleDisable} className="p-4 rounded-xl bg-red-50/70 border border-red-200 space-y-3">
          <p className="text-xs font-semibold text-red-900">
            Confirm your identity to disable two-factor authentication.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {profile?.hasPassword && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Current Password</label>
                <input
                  type="password"
                  required
                  value={disablePassword}
                  onChange={(e) => setDisablePassword(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                />
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                6-digit Authenticator or Recovery Code
              </label>
              <input
                type="text"
                required
                value={disableCode}
                onChange={(e) => setDisableCode(e.target.value)}
                placeholder="123456 or XXXX-XXXX"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg bg-white"
              />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 text-xs font-semibold text-white bg-red-700 rounded-lg hover:bg-red-800 disabled:opacity-60"
            >
              {busy ? 'Disabling...' : 'Disable Two-Factor Authentication'}
            </button>
            <button
              type="button"
              onClick={() => setStep('idle')}
              className="px-3 py-2 text-xs font-medium text-slate-600"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
