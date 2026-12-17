import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowUpRight,
  CheckCircle2,
  CreditCard,
  Layers,
  Mail,
  Plus,
  Receipt,
  RotateCcw,
  Search,
  Settings2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { DashboardLayout } from '../../components/layouts/DashboardLayout.tsx';
import { StatusText } from '../../components/common/StatusText.tsx';
import { InvoiceModal, formatInvoiceMoney } from '../../components/billing/InvoiceModal.tsx';
import { PaymentCheckoutModal } from '../../components/billing/PaymentCheckoutModal.tsx';
import { useAuth } from '../../context/AuthContext.tsx';
import { apiRequest } from '../../services/api.ts';
import type {
  ClientRecord,
  InvoiceRecord,
  PaymentGatewaySummary,
  PaymentProviderId,
  PaymentRefundRecord,
  PaymentTransactionRecord,
  SubscriptionPlanRecord,
  WorkspaceSubscriptionSummary,
} from '../../types/index.ts';

type BillingTab = 'invoices' | 'plan' | 'gateways' | 'transactions';

export function BillingPage() {
  const { isAdminOrStaff, isAdmin, organization, clientRecord, refreshMe } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = (searchParams.get('tab') as BillingTab) || 'invoices';
  const [activeTab, setActiveTab] = useState<BillingTab>(
    isAdminOrStaff ? initialTab : 'invoices'
  );

  const [invoices, setInvoices] = useState<InvoiceRecord[]>([]);
  const [clients, setClients] = useState<ClientRecord[]>([]);
  const [gateways, setGateways] = useState<PaymentGatewaySummary[]>([]);
  const [plans, setPlans] = useState<SubscriptionPlanRecord[]>([]);
  const [subSummary, setSubSummary] = useState<WorkspaceSubscriptionSummary | null>(null);
  const [platformGateways, setPlatformGateways] = useState<PaymentGatewaySummary[]>([]);
  const [transactions, setTransactions] = useState<PaymentTransactionRecord[]>([]);
  const [refunds, setRefunds] = useState<PaymentRefundRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [search, setSearch] = useState('');

  const [selectedInvoice, setSelectedInvoice] = useState<InvoiceRecord | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [markPaidTarget, setMarkPaidTarget] = useState<InvoiceRecord | null>(null);
  const [payOnlineTarget, setPayOnlineTarget] = useState<InvoiceRecord | null>(null);
  const [upgradePlanTarget, setUpgradePlanTarget] = useState<{
    plan: SubscriptionPlanRecord;
    cycle: 'monthly' | 'annual';
  } | null>(null);
  const [refundTarget, setRefundTarget] = useState<PaymentTransactionRecord | null>(null);
  const [refundReason, setRefundReason] = useState('Customer requested refund');
  const [paymentMethod, setPaymentMethod] = useState('Bank Transfer');
  const [planCycle, setPlanCycle] = useState<'monthly' | 'annual'>(
    searchParams.get('cycle') === 'annual' ? 'annual' : 'monthly'
  );

  // Create invoice state
  const [clientId, setClientId] = useState('');
  const [billingPeriod, setBillingPeriod] = useState(
    new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
  );
  const [description, setDescription] = useState('');
  const [subtotalDollars, setSubtotalDollars] = useState('5000.00');
  const [taxPercent, setTaxPercent] = useState('0');
  const [discountDollars, setDiscountDollars] = useState('0.00');
  const [currency, setCurrency] = useState(organization?.currency || 'KES');
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const [sendEmail, setSendEmail] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [busyInvoiceId, setBusyInvoiceId] = useState<string | null>(null);

  // Gateway configuration form state
  const [editingGateway, setEditingGateway] = useState<PaymentProviderId | null>(null);
  const [gwEnabled, setGwEnabled] = useState(true);
  const [gwMode, setGwMode] = useState<'sandbox' | 'live'>('sandbox');
  const [gwPublicKey, setGwPublicKey] = useState('');
  const [gwSecretKey, setGwSecretKey] = useState('');
  const [savingGw, setSavingGw] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [invData, gwData, txData] = await Promise.all([
        apiRequest<InvoiceRecord[]>('/api/invoices'),
        apiRequest<PaymentGatewaySummary[]>('/api/billing/gateways'),
        apiRequest<{ transactions: PaymentTransactionRecord[]; refunds: PaymentRefundRecord[] }>(
          '/api/billing/transactions'
        ),
      ]);
      setInvoices(invData);
      setGateways(gwData);
      setTransactions(txData.transactions || []);
      setRefunds(txData.refunds || []);

      if (isAdminOrStaff) {
        const [clientData, plansData, subData] = await Promise.all([
          apiRequest<ClientRecord[]>('/api/clients'),
          apiRequest<{ plans: SubscriptionPlanRecord[]; gateways: PaymentGatewaySummary[] }>(
            '/api/plans'
          ),
          apiRequest<
            WorkspaceSubscriptionSummary & { availableGateways: PaymentGatewaySummary[] }
          >('/api/billing/subscription'),
        ]);
        setClients(clientData);
        setPlans(plansData.plans || []);
        setSubSummary(subData);
        setPlatformGateways(subData.availableGateways || plansData.gateways || []);

        if (clientData.length > 0) {
          const first = clientData[0];
          setClientId((prev) => {
            if (prev) return prev;
            setDescription((d) =>
              d || `${first.retainerPlan || 'Monthly Website Retainer'} (${billingPeriod})`
            );
            if ((first.monthlyFeeCents ?? 0) > 0) {
              setSubtotalDollars(((first.monthlyFeeCents ?? 0) / 100).toFixed(2));
            }
            if (first.currency) setCurrency(first.currency);
            return first.id;
          });
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load billing records.');
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdminOrStaff]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Verify returning Paystack payment callbacks cleanly
  useEffect(() => {
    const shouldVerify = searchParams.get('payment_verify') === '1';
    const provider = (searchParams.get('provider') || 'paystack') as PaymentProviderId;
    const reference = searchParams.get('reference') || searchParams.get('trxref');
    const invoiceIdParam = searchParams.get('invoice_id');

    if (!shouldVerify || !reference) return;

    const verifyEndpoint = invoiceIdParam
      ? `/api/invoices/${invoiceIdParam}/verify-payment`
      : '/api/billing/subscription/verify';

    apiRequest<{ verified: boolean; status: string }>(verifyEndpoint, {
      method: 'POST',
      body: JSON.stringify({ provider, reference }),
    })
      .then(async (res) => {
        if (res.verified) {
          setNotice('Paystack payment verified and applied successfully.');
          await Promise.all([loadData(), refreshMe()]);
        } else {
          setNotice(`Payment status: ${res.status}.`);
        }
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Could not verify payment callback.');
      })
      .finally(() => {
        const next = new URLSearchParams(searchParams);
        next.delete('payment_verify');
        next.delete('provider');
        next.delete('reference');
        next.delete('trxref');
        setSearchParams(next, { replace: true });
      });
  }, [searchParams, setSearchParams, loadData, refreshMe]);

  const handleSelectClientForCreate = (nextClientId: string) => {
    setClientId(nextClientId);
    const chosen = clients.find((c) => c.id === nextClientId);
    if (chosen) {
      setDescription(`${chosen.retainerPlan || 'Monthly Website Retainer'} (${billingPeriod})`);
      if ((chosen.monthlyFeeCents ?? 0) > 0) {
        setSubtotalDollars(((chosen.monthlyFeeCents ?? 0) / 100).toFixed(2));
      }
      if (chosen.currency) setCurrency(chosen.currency);
    }
  };

  const invoicePreviewTotalCents = useMemo(() => {
    const sub = Math.max(0, Math.round((Number.parseFloat(subtotalDollars) || 0) * 100));
    const disc = Math.max(0, Math.round((Number.parseFloat(discountDollars) || 0) * 100));
    const taxBp = Math.max(0, Math.round((Number.parseFloat(taxPercent) || 0) * 100));
    const taxable = Math.max(0, sub - disc);
    const tax = Math.round((taxable * taxBp) / 10000);
    return Math.max(0, taxable + tax);
  }, [subtotalDollars, discountDollars, taxPercent]);

  const handleCreateInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clientId) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const subtotalCents = Math.round((Number.parseFloat(subtotalDollars) || 0) * 100);
      const discountCents = Math.round((Number.parseFloat(discountDollars) || 0) * 100);
      const taxBasisPoints = Math.round((Number.parseFloat(taxPercent) || 0) * 100);
      const created = await apiRequest<InvoiceRecord & { emailSent?: boolean }>(
        `/api/clients/${clientId}/invoices`,
        {
          method: 'POST',
          body: JSON.stringify({
            billingPeriod,
            description,
            subtotalCents,
            discountCents,
            taxBasisPoints,
            amountCents: invoicePreviewTotalCents,
            currency,
            dueDate: dueDate || null,
            notes,
            sendEmail,
          }),
        }
      );
      setShowCreate(false);
      setNotes('');
      setNotice(
        created.emailSent
          ? `Invoice ${created.invoiceNumber} created and emailed to ${created.clientEmail}.`
          : `Invoice ${created.invoiceNumber} created.`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create invoice.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateInvoiceStatus = async (
    invoiceId: string,
    status: 'pending' | 'paid' | 'overdue' | 'void',
    method?: string
  ) => {
    setBusyInvoiceId(invoiceId);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/invoices/${invoiceId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status,
          ...(method ? { paymentMethod: method } : {}),
        }),
      });
      setMarkPaidTarget(null);
      setNotice(`Invoice updated to ${status}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update invoice.');
    } finally {
      setBusyInvoiceId(null);
    }
  };

  const handleSendInvoiceEmail = async (invoiceId: string) => {
    setBusyInvoiceId(invoiceId);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ sent: boolean; recipient: string }>(
        `/api/invoices/${invoiceId}/send`,
        { method: 'POST' }
      );
      setNotice(`Invoice email sent to ${res.recipient}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send invoice email.');
    } finally {
      setBusyInvoiceId(null);
    }
  };

  const openGatewayEditor = (gw: PaymentGatewaySummary) => {
    setEditingGateway(gw.provider);
    setGwEnabled(gw.configured ? gw.isEnabled : true);
    setGwMode(gw.mode);
    setGwPublicKey(gw.publicKey || '');
    setGwSecretKey('');
  };

  const handleSaveGateway = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingGateway) return;
    setSavingGw(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/billing/gateways/${editingGateway}`, {
        method: 'PUT',
        body: JSON.stringify({
          isEnabled: gwEnabled,
          mode: gwMode,
          publicKey: gwPublicKey,
          credentials: {
            secretKey: gwSecretKey,
            publicKey: gwPublicKey,
          },
        }),
      });
      setEditingGateway(null);
      setNotice('PAYSTACK merchant configuration saved securely.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save gateway settings.');
    } finally {
      setSavingGw(false);
    }
  };

  const handleSwitchPlan = async (plan: SubscriptionPlanRecord) => {
    const priceCents =
      planCycle === 'annual' ? plan.annualPriceCents : plan.monthlyPriceCents;
    if (priceCents <= 0 || plan.slug === 'free') {
      setError(null);
      setNotice(null);
      try {
        await apiRequest('/api/billing/subscription/checkout', {
          method: 'POST',
          body: JSON.stringify({ planSlug: plan.slug, billingCycle: planCycle }),
        });
        setNotice(`Workspace switched to ${plan.name} plan.`);
        await Promise.all([loadData(), refreshMe()]);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not change plan.');
      }
      return;
    }
    setUpgradePlanTarget({ plan, cycle: planCycle });
  };

  const handleIssueRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundTarget) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/billing/transactions/${refundTarget.id}/refund`, {
        method: 'POST',
        body: JSON.stringify({ reason: refundReason }),
      });
      setRefundTarget(null);
      setNotice('Refund recorded and applied.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process refund.');
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return invoices.filter((inv) => {
      const matchesStatus = statusFilter === 'all' || inv.status === statusFilter;
      const matchesQuery =
        !q ||
        inv.invoiceNumber.toLowerCase().includes(q) ||
        inv.billingPeriod.toLowerCase().includes(q) ||
        inv.description.toLowerCase().includes(q) ||
        (inv.clientBusinessName || '').toLowerCase().includes(q);
      return matchesStatus && matchesQuery;
    });
  }, [invoices, statusFilter, search]);

  const primaryCurrency = useMemo(() => {
    return invoices[0]?.currency || clientRecord?.currency || organization?.currency || 'KES';
  }, [invoices, clientRecord, organization]);

  const totals = useMemo(() => {
    const paid = invoices.filter((i) => i.status === 'paid');
    const outstanding = invoices.filter((i) => i.status === 'pending' || i.status === 'overdue');
    const overdue = invoices.filter((i) => i.status === 'overdue');
    return {
      paidCents: paid.reduce((acc, i) => acc + i.amountCents, 0),
      outstandingCents: outstanding.reduce(
        (acc, i) => acc + Math.max(0, i.amountCents - (i.amountPaidCents || 0)),
        0
      ),
      overdueCount: overdue.length,
    };
  }, [invoices]);

  const enabledClientGateways = useMemo(
    () => gateways.filter((g) => g.configured && g.isEnabled),
    [gateways]
  );

  return (
    <DashboardLayout
      breadcrumbs={[
        {
          label: isAdminOrStaff ? 'Workspace Console' : 'Client Portal',
          to: isAdminOrStaff ? '/dashboard' : '/portal',
        },
        { label: 'Billing & Payments' },
      ]}
      action={
        isAdminOrStaff && clients.length > 0 && activeTab === 'invoices' ? (
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Invoice</span>
          </button>
        ) : undefined
      }
    >
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">
              {isAdminOrStaff ? 'Billing, Plans & Payment Gateways' : 'Invoices & Online Payments'}
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              {isAdminOrStaff
                ? 'Issue multi-currency invoices, accept Paystack checkout, and manage your SaaS subscription.'
                : 'Pay open invoices online via Paystack and download official receipts.'}
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 border border-slate-200 rounded-lg overflow-x-auto self-start">
            <button
              type="button"
              onClick={() => setActiveTab('invoices')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap ${
                activeTab === 'invoices' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Invoices
            </button>
            {isAdminOrStaff && (
              <button
                type="button"
                onClick={() => setActiveTab('plan')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap ${
                  activeTab === 'plan' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                SaaS Plan &amp; Quotas
              </button>
            )}
            {isAdmin && (
              <button
                type="button"
                onClick={() => setActiveTab('gateways')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap ${
                  activeTab === 'gateways' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                Payment Gateways
              </button>
            )}
            <button
              type="button"
              onClick={() => setActiveTab('transactions')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap ${
                activeTab === 'transactions'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600'
              }`}
            >
              Transactions
            </button>
          </div>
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

        {activeTab === 'invoices' && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-4 rounded-xl bg-white border border-slate-200">
                <p className="text-xs font-medium text-slate-500">Total Invoices</p>
                <p className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-1">
                  {invoices.length}
                </p>
              </div>
              <div className="p-4 rounded-xl bg-white border border-slate-200">
                <p className="text-xs font-medium text-slate-500">Outstanding Balance</p>
                <p className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-1">
                  {formatInvoiceMoney(totals.outstandingCents, primaryCurrency)}
                </p>
              </div>
              <div className="p-4 rounded-xl bg-white border border-slate-200">
                <p className="text-xs font-medium text-slate-500">Total Paid</p>
                <p className="text-2xl font-bold text-emerald-700 font-mono tabular-nums mt-1">
                  {formatInvoiceMoney(totals.paidCents, primaryCurrency)}
                </p>
              </div>
              <div className="p-4 rounded-xl bg-white border border-slate-200">
                <p className="text-xs font-medium text-slate-500">Paystack Checkout</p>
                <p className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-1">
                  {enabledClientGateways.length > 0 ? 'Active' : 'Inactive'}
                </p>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-sm">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search invoice #, client, or period..."
                  className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-700"
                />
              </div>
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit overflow-x-auto">
                {['all', 'pending', 'paid', 'overdue', 'refunded', 'void'].map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize transition-colors whitespace-nowrap ${
                      statusFilter === st
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              {loading ? (
                <div className="p-8 text-sm text-slate-500">Loading invoices...</div>
              ) : filtered.length === 0 ? (
                <div className="p-10 text-center space-y-3">
                  <Receipt className="w-8 h-8 text-slate-300 mx-auto" />
                  <p className="text-sm text-slate-600">
                    {invoices.length === 0
                      ? 'No invoices issued yet.'
                      : 'No invoices match your filter.'}
                  </p>
                  {isAdminOrStaff && clients.length > 0 && invoices.length === 0 && (
                    <button
                      type="button"
                      onClick={() => setShowCreate(true)}
                      className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg"
                    >
                      Issue First Invoice
                    </button>
                  )}
                </div>
              ) : (
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-semibold text-slate-600">
                      <th className="py-3 px-4">Invoice</th>
                      {isAdminOrStaff && <th className="py-3 px-4">Client</th>}
                      <th className="py-3 px-4">Period &amp; Description</th>
                      <th className="py-3 px-4">Amount / Balance</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4">Due / Paid</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {filtered.map((inv) => {
                      const paidCents = inv.amountPaidCents || 0;
                      const balanceCents = Math.max(0, inv.amountCents - paidCents);
                      const canPayOnline =
                        inv.status !== 'paid' &&
                        inv.status !== 'void' &&
                        inv.status !== 'refunded' &&
                        balanceCents > 0;
                      return (
                        <tr key={inv.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                            {inv.invoiceNumber}
                          </td>
                          {isAdminOrStaff && (
                            <td className="py-3 px-4">
                              <Link
                                to={`/dashboard/clients/${inv.clientId}`}
                                className="font-semibold text-slate-900 hover:text-blue-700 text-xs block"
                              >
                                {inv.clientBusinessName || 'Client'}
                              </Link>
                              {inv.clientEmail && (
                                <span className="text-[11px] text-slate-500">{inv.clientEmail}</span>
                              )}
                            </td>
                          )}
                          <td className="py-3 px-4">
                            <p className="text-xs font-semibold text-slate-900">{inv.billingPeriod}</p>
                            <p className="text-xs text-slate-500 truncate max-w-xs">
                              {inv.description}
                            </p>
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums whitespace-nowrap">
                            <p className="text-xs font-semibold text-slate-900">
                              {formatInvoiceMoney(inv.amountCents, inv.currency)}
                            </p>
                            {paidCents > 0 && balanceCents > 0 && (
                              <p className="text-[11px] text-amber-700">
                                Bal: {formatInvoiceMoney(balanceCents, inv.currency)}
                              </p>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <StatusText status={inv.status} />
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap">
                            {inv.paidAt
                              ? `Paid ${new Date(inv.paidAt).toLocaleDateString()}`
                              : inv.dueDate
                                ? `Due ${new Date(inv.dueDate).toLocaleDateString()}`
                                : new Date(inv.createdAt).toLocaleDateString()}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-2.5">
                              {canPayOnline && (
                                <button
                                  type="button"
                                  onClick={() => setPayOnlineTarget(inv)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-white bg-blue-700 rounded-md hover:bg-blue-800"
                                >
                                  <CreditCard className="w-3 h-3" />
                                  <span>Pay Online</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setSelectedInvoice(inv)}
                                className="text-xs font-semibold text-blue-700 hover:underline"
                              >
                                {inv.status === 'paid' ? 'Receipt' : 'View'}
                              </button>
                              {isAdminOrStaff && inv.status !== 'paid' && inv.status !== 'void' && (
                                <button
                                  type="button"
                                  disabled={busyInvoiceId === inv.id}
                                  onClick={() => {
                                    setPaymentMethod('Bank Transfer');
                                    setMarkPaidTarget(inv);
                                  }}
                                  className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline disabled:opacity-50"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>Mark Paid</span>
                                </button>
                              )}
                              {isAdminOrStaff && (
                                <button
                                  type="button"
                                  disabled={busyInvoiceId === inv.id}
                                  onClick={() => handleSendInvoiceEmail(inv.id)}
                                  title="Email invoice to client"
                                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 disabled:opacity-50"
                                >
                                  <Mail className="w-3.5 h-3.5" />
                                  <span>Email</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </>
        )}

        {activeTab === 'plan' && isAdminOrStaff && subSummary && (
          <div className="space-y-6">
            <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <Layers className="w-4 h-4 text-blue-700" />
                    <h2 className="text-base font-bold text-slate-900">
                      Current Plan: {subSummary.plan.name}
                    </h2>
                    <StatusText status={subSummary.subscription.status} />
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    {subSummary.plan.tagline} · Billing cycle:{' '}
                    <span className="font-mono uppercase">{subSummary.subscription.billingCycle}</span>
                  </p>
                </div>

                <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg self-start">
                  <button
                    type="button"
                    onClick={() => setPlanCycle('monthly')}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-md ${
                      planCycle === 'monthly' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    Monthly
                  </button>
                  <button
                    type="button"
                    onClick={() => setPlanCycle('annual')}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-md ${
                      planCycle === 'annual' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    Annual
                  </button>
                </div>
              </div>

              {(subSummary.subscription.status === 'past_due' ||
                subSummary.subscription.status === 'expired') && (
                <div className="p-4 rounded-lg border border-red-200 bg-red-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-red-900">
                  <div>
                    <p className="font-bold">
                      {subSummary.subscription.status === 'expired'
                        ? 'Subscription Expired — Workspace Auto-Suspended'
                        : 'Subscription Past Due — 7-Day Grace Period Active'}
                    </p>
                    <p className="mt-0.5">
                      {subSummary.subscription.status === 'expired'
                        ? 'Complete your renewal payment with Paystack to restore full workspace access immediately.'
                        : 'Your billing period ended. Renew via Paystack within 7 days to avoid automatic workspace suspension.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setUpgradePlanTarget({
                        plan: subSummary.plan,
                        cycle:
                          subSummary.subscription.billingCycle === 'annual' ? 'annual' : 'monthly',
                      })
                    }
                    className="px-3.5 py-2 text-xs font-semibold text-white bg-red-700 rounded-lg hover:bg-red-800 whitespace-nowrap shrink-0"
                  >
                    Renew {subSummary.plan.name} via Paystack
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {[
                  {
                    label: 'Websites Used',
                    countLabel: String(subSummary.usage.websitesCount),
                    maxLabel: subSummary.plan.maxWebsites < 0 ? '∞' : String(subSummary.plan.maxWebsites),
                    count: subSummary.usage.websitesCount,
                    max: subSummary.plan.maxWebsites,
                  },
                  {
                    label: 'Clients Used',
                    countLabel: String(subSummary.usage.clientsCount),
                    maxLabel: subSummary.plan.maxClients < 0 ? '∞' : String(subSummary.plan.maxClients),
                    count: subSummary.usage.clientsCount,
                    max: subSummary.plan.maxClients,
                  },
                  {
                    label: 'Team Seats Used',
                    countLabel: String(subSummary.usage.staffCount),
                    maxLabel: subSummary.plan.maxStaffSeats < 0 ? '∞' : String(subSummary.plan.maxStaffSeats),
                    count: subSummary.usage.staffCount,
                    max: subSummary.plan.maxStaffSeats,
                  },
                  (() => {
                    const usedMb = Math.round(((subSummary.usage.storageUsedBytes || 0) / (1024 * 1024)) * 10) / 10;
                    const maxMb = subSummary.usage.maxStorageMb ?? subSummary.plan.maxStorageMb ?? 250;
                    const maxLabel =
                      maxMb < 0
                        ? '∞'
                        : maxMb >= 1024
                        ? `${Math.round((maxMb / 1024) * 10) / 10} GB`
                        : `${maxMb} MB`;
                    return {
                      label: 'Storage Used',
                      countLabel: `${usedMb} MB`,
                      maxLabel,
                      count: usedMb,
                      max: maxMb,
                    };
                  })(),
                ].map((q) => {
                  const pct = q.max < 0 ? 15 : Math.min(100, Math.round((q.count / Math.max(1, q.max)) * 100));
                  return (
                    <div key={q.label} className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-700">{q.label}</span>
                        <span className="font-mono font-semibold text-slate-900">
                          {q.countLabel} / {q.maxLabel}
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-slate-200 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            pct >= 90 && q.max > 0 ? 'bg-red-600' : 'bg-blue-700'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-4">
              {plans.map((plan) => {
                const isCurrent = subSummary.plan.id === plan.id;
                const priceCents =
                  planCycle === 'annual' ? plan.annualPriceCents : plan.monthlyPriceCents;
                const storageMb = plan.maxStorageMb;
                const storageLabel =
                  storageMb == null
                    ? null
                    : storageMb < 0
                    ? 'Unlimited storage'
                    : storageMb >= 1024
                    ? `${Math.round((storageMb / 1024) * 10) / 10} GB storage`
                    : `${storageMb} MB storage`;
                return (
                  <div
                    key={plan.id}
                    className={`p-5 rounded-xl bg-white flex flex-col justify-between gap-4 ${
                      isCurrent ? 'border-2 border-blue-700' : 'border border-slate-200'
                    }`}
                  >
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-base font-bold text-slate-900">{plan.name}</h3>
                        {isCurrent && (
                          <span className="text-[10px] font-mono font-semibold uppercase px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">
                            Active
                          </span>
                        )}
                      </div>
                      <p className="text-2xl font-bold font-mono tabular-nums text-slate-900">
                        {formatInvoiceMoney(priceCents, plan.currency)}
                        <span className="text-xs font-sans font-normal text-slate-500">
                          /{planCycle === 'annual' ? 'yr' : 'mo'}
                        </span>
                      </p>
                      <div className="text-xs text-slate-600 font-mono space-y-1 pt-2 border-t border-slate-100">
                        <p>{plan.maxWebsites < 0 ? 'Unlimited' : plan.maxWebsites} websites</p>
                        <p>{plan.maxClients < 0 ? 'Unlimited' : plan.maxClients} clients</p>
                        <p>{plan.maxStaffSeats < 0 ? 'Unlimited' : plan.maxStaffSeats} seats</p>
                        {storageLabel && <p>{storageLabel}</p>}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={isCurrent}
                      onClick={() => handleSwitchPlan(plan)}
                      className={`w-full py-2 px-3 text-xs font-semibold rounded-lg transition-colors ${
                        isCurrent
                          ? 'bg-slate-100 text-slate-500 cursor-default'
                          : 'bg-slate-900 text-white hover:bg-slate-800'
                      }`}
                    >
                      {isCurrent
                        ? 'Current Plan'
                        : priceCents === 0
                          ? `Switch to ${plan.name}`
                          : `Upgrade via Online Pay`}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === 'gateways' && isAdmin && (
          <div className="space-y-4">
            <div className="p-4 rounded-xl bg-white border border-slate-200 flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
              <div className="text-xs text-slate-600 space-y-1">
                <p className="font-semibold text-slate-900">
                  Workspace Merchant Credentials (Direct Client Revenue)
                </p>
                <p>
                  Connect your agency&apos;s own Paystack merchant keys so clients pay invoices
                  directly into your account. Secret keys are encrypted at rest with AES-256-GCM
                  and never exposed to browsers.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 max-w-xl gap-4">
              {gateways.map((gw) => (
                <div
                  key={gw.provider}
                  className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-base font-bold text-slate-900 uppercase">{gw.provider}</h3>
                      <span
                        className={`text-[11px] font-mono uppercase px-2 py-0.5 rounded border ${
                          gw.configured && gw.isEnabled
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-slate-100 text-slate-600 border-slate-200'
                        }`}
                      >
                        {gw.configured && gw.isEnabled ? `${gw.mode} Active` : 'Not Enabled'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">
                      Cards, bank transfer, and mobile money via Paystack checkout with verified
                      HMAC-SHA512 webhook signatures.
                    </p>
                    {gw.maskedHint && (
                      <p className="text-xs font-mono text-slate-700 bg-slate-50 px-2.5 py-1.5 rounded border border-slate-200">
                        Key: {gw.maskedHint}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => openGatewayEditor(gw)}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-900 border border-slate-300 rounded-lg hover:bg-slate-50"
                  >
                    <Settings2 className="w-3.5 h-3.5" />
                    <span>{gw.configured ? 'Update Credentials' : 'Configure Gateway'}</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'transactions' && (
          <div className="space-y-4">
            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              {transactions.length === 0 ? (
                <div className="p-10 text-center text-sm text-slate-500">
                  No online payment transactions recorded yet.
                </div>
              ) : (
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <th className="py-3 px-4">Date</th>
                      <th className="py-3 px-4">Purpose</th>
                      <th className="py-3 px-4">Provider</th>
                      <th className="py-3 px-4">Reference</th>
                      <th className="py-3 px-4">Amount</th>
                      <th className="py-3 px-4">Status</th>
                      {isAdmin && <th className="py-3 px-4 text-right">Actions</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {transactions.map((tx) => (
                      <tr key={tx.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4 font-mono text-slate-600 whitespace-nowrap">
                          {new Date(tx.createdAt).toLocaleString()}
                        </td>
                        <td className="py-3 px-4 capitalize text-slate-800">
                          {tx.purpose.replace('_', ' ')}
                        </td>
                        <td className="py-3 px-4 font-mono uppercase">
                          {tx.provider}{' '}
                          <span className="text-slate-400">({tx.mode})</span>
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-600 truncate max-w-[180px]">
                          {tx.providerReference}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums font-semibold text-slate-900">
                          {formatInvoiceMoney(tx.amountCents, tx.currency)}
                        </td>
                        <td className="py-3 px-4">
                          <StatusText status={tx.status} />
                        </td>
                        {isAdmin && (
                          <td className="py-3 px-4 text-right">
                            {tx.status === 'succeeded' && (
                              <button
                                type="button"
                                onClick={() => {
                                  setRefundReason('Customer requested refund');
                                  setRefundTarget(tx);
                                }}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-red-700 hover:underline"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Refund</span>
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            {refunds.length > 0 && (
              <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Processed Refunds ({refunds.length})
                </h3>
                <div className="divide-y divide-slate-100 text-xs">
                  {refunds.map((rf) => (
                    <div key={rf.id} className="py-2 flex items-center justify-between gap-4">
                      <div>
                        <p className="font-semibold text-slate-900">{rf.reason}</p>
                        <p className="font-mono text-slate-500">
                          {rf.provider.toUpperCase()} · {new Date(rf.createdAt).toLocaleString()}
                        </p>
                      </div>
                      <span className="font-mono font-semibold text-red-700">
                        -{formatInvoiceMoney(rf.amountCents, rf.currency)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Create Invoice Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40">
          <div className="w-full max-w-lg bg-white rounded-xl border border-slate-200 p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">Create Client Invoice</h2>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setShowCreate(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateInvoice} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Client</label>
                  <select
                    required
                    value={clientId}
                    onChange={(e) => handleSelectClientForCreate(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.businessName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Billing Period
                  </label>
                  <input
                    type="text"
                    required
                    value={billingPeriod}
                    onChange={(e) => setBillingPeriod(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
                <input
                  type="text"
                  required
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Subtotal</label>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    required
                    value={subtotalDollars}
                    onChange={(e) => setSubtotalDollars(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Tax %</label>
                  <input
                    type="number"
                    min="0"
                    max="50"
                    step="0.1"
                    value={taxPercent}
                    onChange={(e) => setTaxPercent(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Discount</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={discountDollars}
                    onChange={(e) => setDiscountDollars(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Currency</label>
                  <select
                    value={currency}
                    onChange={(e) => setCurrency(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white font-mono"
                  >
                    {['KES', 'USD', 'NGN', 'EUR', 'GBP', 'CAD', 'ZAR', 'AUD'].map((code) => (
                      <option key={code} value={code}>
                        {code}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Due Date</label>
                  <input
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-right">
                  <p className="text-[11px] text-slate-500">Computed Total</p>
                  <p className="text-base font-bold font-mono text-slate-900">
                    {formatInvoiceMoney(invoicePreviewTotalCents, currency)}
                  </p>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Notes (optional)
                </label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={sendEmail}
                  onChange={(e) => setSendEmail(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>Email invoice notice directly to client</span>
              </label>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60"
                >
                  {submitting ? 'Creating...' : 'Create Invoice'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Manual Mark Paid Modal */}
      {markPaidTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">
                Record Manual Payment · {markPaidTarget.invoiceNumber}
              </h2>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setMarkPaidTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Payment Method
              </label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="Bank Transfer">Bank Transfer</option>
                <option value="Mobile Money">Mobile Money</option>
                <option value="Card">Card</option>
                <option value="Cash">Cash</option>
                <option value="Other">Other</option>
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setMarkPaidTarget(null)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyInvoiceId === markPaidTarget.id}
                onClick={() =>
                  handleUpdateInvoiceStatus(markPaidTarget.id, 'paid', paymentMethod)
                }
                className="px-4 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-60"
              >
                Confirm Paid
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Workspace Payment Gateway Configuration Modal */}
      {editingGateway && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900 uppercase">
                Configure {editingGateway}
              </h2>
              <button
                type="button"
                onClick={() => setEditingGateway(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveGateway} className="space-y-3.5">
              <div className="grid grid-cols-2 gap-3">
                <label className="flex items-center gap-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg p-2.5">
                  <input
                    type="checkbox"
                    checked={gwEnabled}
                    onChange={(e) => setGwEnabled(e.target.checked)}
                  />
                  <span>Enable Gateway</span>
                </label>
                <select
                  value={gwMode}
                  onChange={(e) => setGwMode(e.target.value === 'live' ? 'live' : 'sandbox')}
                  className="px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg bg-white"
                >
                  <option value="sandbox">Sandbox / Test</option>
                  <option value="live">Live Production</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Paystack Public Key
                </label>
                <input
                  type="text"
                  value={gwPublicKey}
                  onChange={(e) => setGwPublicKey(e.target.value)}
                  placeholder="pk_live_... or pk_test_..."
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Paystack Secret Key (Encrypted at rest)
                </label>
                <input
                  type="password"
                  value={gwSecretKey}
                  onChange={(e) => setGwSecretKey(e.target.value)}
                  placeholder="sk_live_... or leave blank to keep existing"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingGateway(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingGw}
                  className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60"
                >
                  {savingGw ? 'Encrypting…' : 'Save Credentials'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Client Invoice Online Checkout Modal */}
      {payOnlineTarget && (
        <PaymentCheckoutModal
          title={`Pay Invoice ${payOnlineTarget.invoiceNumber}`}
          subtitle={payOnlineTarget.description}
          amountCents={Math.max(
            0,
            payOnlineTarget.amountCents - (payOnlineTarget.amountPaidCents || 0)
          )}
          currency={payOnlineTarget.currency}
          allowPartialAmount
          availableGateways={gateways}
          onStartCheckout={({ provider, amountCents }) =>
            apiRequest(`/api/invoices/${payOnlineTarget.id}/checkout`, {
              method: 'POST',
              body: JSON.stringify({ provider, amountCents }),
            })
          }
          onClose={() => setPayOnlineTarget(null)}
        />
      )}

      {/* Workspace SaaS Plan Upgrade Modal */}
      {upgradePlanTarget && (
        <PaymentCheckoutModal
          title={`Upgrade to ${upgradePlanTarget.plan.name}`}
          subtitle={`${upgradePlanTarget.cycle === 'annual' ? 'Annual' : 'Monthly'} SaaS Subscription`}
          amountCents={
            upgradePlanTarget.cycle === 'annual'
              ? upgradePlanTarget.plan.annualPriceCents
              : upgradePlanTarget.plan.monthlyPriceCents
          }
          currency={upgradePlanTarget.plan.currency}
          availableGateways={platformGateways}
          onStartCheckout={({ provider }) =>
            apiRequest('/api/billing/subscription/checkout', {
              method: 'POST',
              body: JSON.stringify({
                planSlug: upgradePlanTarget.plan.slug,
                billingCycle: upgradePlanTarget.cycle,
                provider,
              }),
            })
          }
          onClose={() => setUpgradePlanTarget(null)}
        />
      )}

      {/* Refund Confirmation Modal */}
      {refundTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">Issue Refund</h2>
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Refund{' '}
              <span className="font-mono font-semibold text-slate-900">
                {formatInvoiceMoney(refundTarget.amountCents, refundTarget.currency)}
              </span>{' '}
              via <span className="uppercase font-mono">{refundTarget.provider}</span>?
            </p>
            <form onSubmit={handleIssueRefund} className="space-y-3">
              <input
                type="text"
                required
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                placeholder="Reason for refund"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRefundTarget(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-semibold text-white bg-red-700 rounded-lg hover:bg-red-800"
                >
                  Confirm Refund
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {selectedInvoice && (
        <InvoiceModal
          invoice={selectedInvoice}
          agencyName={organization?.name || 'WebManager Pro'}
          agencyEmail={organization?.supportEmail}
          onClose={() => setSelectedInvoice(null)}
        />
      )}
    </DashboardLayout>
  );
}
