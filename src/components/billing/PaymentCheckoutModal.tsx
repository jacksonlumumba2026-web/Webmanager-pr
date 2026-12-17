import React, { useState } from 'react';
import {
  AlertCircle,
  CreditCard,
  ExternalLink,
  Loader2,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { PaymentGatewaySummary, PaymentProviderId } from '../../types/index.ts';
import { formatInvoiceMoney } from './InvoiceModal.tsx';

interface PaymentCheckoutModalProps {
  title: string;
  subtitle: string;
  amountCents: number;
  currency: string;
  allowPartialAmount?: boolean;
  availableGateways: PaymentGatewaySummary[];
  onStartCheckout: (params: {
    provider: PaymentProviderId;
    amountCents: number;
  }) => Promise<{
    checkoutUrl?: string | null;
    providerReference: string;
    customerMessage?: string;
    requiresRedirect?: boolean;
    mode?: 'sandbox' | 'live';
  }>;
  onClose: () => void;
}

export function PaymentCheckoutModal({
  title,
  subtitle,
  amountCents,
  currency,
  allowPartialAmount = false,
  availableGateways,
  onStartCheckout,
  onClose,
}: PaymentCheckoutModalProps) {
  const paystackGateway =
    availableGateways.find((g) => g.provider === 'paystack' && g.configured && g.isEnabled) || null;
  const [customAmount, setCustomAmount] = useState((amountCents / 100).toFixed(2));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chargeCents = allowPartialAmount
    ? Math.max(100, Math.min(amountCents, Math.round((Number.parseFloat(customAmount) || 0) * 100)))
    : amountCents;

  const handleCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paystackGateway) {
      setError('Paystack is not configured or enabled yet.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await onStartCheckout({
        provider: 'paystack',
        amountCents: chargeCents,
      });

      if (res.requiresRedirect && res.checkoutUrl) {
        window.location.assign(res.checkoutUrl);
        return;
      }

      setError(res.customerMessage || 'Paystack did not return a checkout URL.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start Paystack payment.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
      <div className="w-full max-w-lg bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-900 truncate">{title}</h2>
            <p className="text-xs text-slate-500 truncate">{subtitle}</p>
          </div>
          <button
            type="button"
            aria-label="Close checkout"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleCheckout} className="p-6 space-y-5">
          <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-between gap-4">
            <div>
              <p className="text-xs font-medium text-slate-500">Total Amount</p>
              <p className="text-2xl font-bold font-mono tabular-nums text-slate-900">
                {formatInvoiceMoney(chargeCents, currency)}
              </p>
            </div>
            <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-700">
              <ShieldCheck className="w-4 h-4" />
              <span>Encrypted Checkout</span>
            </div>
          </div>

          {allowPartialAmount && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Payment Amount ({currency}) — Max {(amountCents / 100).toFixed(2)}
              </label>
              <input
                type="number"
                min="1"
                max={(amountCents / 100).toFixed(2)}
                step="0.01"
                value={customAmount}
                onChange={(e) => setCustomAmount(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
              />
            </div>
          )}

          {!paystackGateway ? (
            <div className="p-4 rounded-lg border border-amber-200 bg-amber-50 text-xs text-amber-800 space-y-1.5">
              <div className="flex items-center gap-2 font-semibold">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>Paystack Not Configured</span>
              </div>
              <p>
                Configure your Paystack API keys in Payment Gateways before processing live or
                sandbox online payments.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              <p className="text-xs font-semibold text-slate-700">Payment Method</p>
              <div className="p-3.5 rounded-lg border border-blue-700 bg-blue-50/40 flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <CreditCard className="w-4 h-4 text-blue-700 mt-0.5 shrink-0" />
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900">Paystack</span>
                      <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                        Card, Bank &amp; Mobile
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Accept cards, bank transfers, and mobile money via Paystack.
                    </p>
                  </div>
                </div>
                <span
                  className={`text-[11px] font-mono uppercase px-1.5 py-0.5 rounded border shrink-0 ${
                    paystackGateway.mode === 'live'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-amber-50 text-amber-700 border-amber-200'
                  }`}
                >
                  {paystackGateway.mode}
                </span>
              </div>
            </div>
          )}

          {error && (
            <div className="p-3 rounded-lg border border-red-200 bg-red-50 text-xs text-red-700">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
            {paystackGateway && (
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Starting Checkout…</span>
                  </>
                ) : (
                  <>
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Continue to Paystack</span>
                  </>
                )}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
