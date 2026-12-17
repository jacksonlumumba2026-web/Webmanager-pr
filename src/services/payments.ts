import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  invoices,
  paymentGatewayConfigs,
  paymentRefunds,
  paymentTransactions,
  subscriptionPlans,
  workspaceSubscriptions,
} from '../db/schema.ts';
import { decryptSecret, encryptSecret } from '../lib/crypto.ts';
import { logActivity } from './audit.ts';
import {
  reactivateClientAfterPaymentIfClear,
  reactivateWorkspaceAfterPayment,
  recordPaystackPaymentFailure,
} from './billingAutomation.ts';

export type PaymentProviderId = 'paystack';
export type PaymentMode = 'sandbox' | 'live';

interface DecryptedPaystackCreds {
  secretKey: string;
  publicKey?: string;
}

export interface ResolvedGatewayConfig {
  provider: 'paystack';
  configured: boolean;
  isEnabled: boolean;
  mode: PaymentMode;
  source: 'database' | 'env' | 'none';
  publicKey: string | null;
  maskedHint: string;
  webhookVerifiedAt: string | null;
  creds: DecryptedPaystackCreds | null;
}

export function maskApiKey(val: string | undefined | null): string {
  const clean = (val || '').trim();
  if (!clean) return '';
  if (clean.length <= 8) return `${clean.slice(0, 2)}••••`;
  return `${clean.slice(0, 6)}••••${clean.slice(-4)}`;
}

export function buildScopeKey(organizationId: string | null): string {
  return organizationId ? `org:${organizationId}` : 'platform';
}

export async function resolveGatewayConfig(
  scopeOrganizationId: string | null,
  provider: PaymentProviderId = 'paystack'
): Promise<ResolvedGatewayConfig> {
  const scopeKey = buildScopeKey(scopeOrganizationId);
  const rows = await db
    .select()
    .from(paymentGatewayConfigs)
    .where(
      and(
        eq(paymentGatewayConfigs.scopeKey, scopeKey),
        eq(paymentGatewayConfigs.provider, provider)
      )
    )
    .limit(1);

  if (rows.length > 0) {
    const row = rows[0];
    try {
      const raw = JSON.parse(decryptSecret(row.encryptedCredentialsJson)) as Record<string, string>;
      if (raw.secretKey) {
        return {
          provider: 'paystack',
          configured: true,
          isEnabled: row.isEnabled,
          mode: (row.mode === 'live' ? 'live' : 'sandbox') as PaymentMode,
          source: 'database',
          publicKey: row.publicKey || raw.publicKey || null,
          maskedHint: row.maskedHint || maskApiKey(raw.secretKey),
          webhookVerifiedAt: row.webhookVerifiedAt ? row.webhookVerifiedAt.toISOString() : null,
          creds: {
            secretKey: raw.secretKey,
            publicKey: row.publicKey || raw.publicKey,
          },
        };
      }
    } catch (err) {
      console.error(`Failed to decrypt Paystack gateway config for ${scopeKey}:`, err);
    }
  }

  // Platform scope falls back to process.env keys if configured
  if (!scopeOrganizationId && process.env.PAYSTACK_SECRET_KEY?.trim()) {
    const sk = process.env.PAYSTACK_SECRET_KEY.trim();
    return {
      provider: 'paystack',
      configured: true,
      isEnabled: true,
      mode: sk.startsWith('sk_live_') ? 'live' : 'sandbox',
      source: 'env',
      publicKey: process.env.PAYSTACK_PUBLIC_KEY?.trim() || null,
      maskedHint: maskApiKey(sk),
      webhookVerifiedAt: null,
      creds: {
        secretKey: sk,
        publicKey: process.env.PAYSTACK_PUBLIC_KEY?.trim(),
      },
    };
  }

  return {
    provider: 'paystack',
    configured: false,
    isEnabled: false,
    mode: 'sandbox',
    source: 'none',
    publicKey: null,
    maskedHint: '',
    webhookVerifiedAt: null,
    creds: null,
  };
}

export async function listGatewaySummaries(scopeOrganizationId: string | null) {
  const c = await resolveGatewayConfig(scopeOrganizationId, 'paystack');
  return [
    {
      provider: c.provider,
      configured: c.configured,
      isEnabled: c.isEnabled,
      mode: c.mode,
      source: c.source,
      publicKey: c.publicKey,
      maskedHint: c.maskedHint,
      webhookVerifiedAt: c.webhookVerifiedAt,
    },
  ];
}

export async function saveGatewayConfig(params: {
  scopeOrganizationId: string | null;
  provider: PaymentProviderId;
  isEnabled: boolean;
  mode: PaymentMode;
  publicKey?: string | null;
  credentials: Record<string, string>;
  updatedByProfileId: string;
}) {
  const scopeKey = buildScopeKey(params.scopeOrganizationId);
  const existing = await resolveGatewayConfig(params.scopeOrganizationId, params.provider);

  const mergedCreds: Record<string, string> = {
    ...(existing.creds ? (existing.creds as unknown as Record<string, string>) : {}),
  };
  for (const [k, v] of Object.entries(params.credentials)) {
    if (typeof v === 'string' && v.trim()) {
      mergedCreds[k] = v.trim();
    }
  }

  if (!mergedCreds.secretKey) {
    throw new Error('Paystack Secret Key is required.');
  }

  const hint = maskApiKey(mergedCreds.secretKey);
  const pubKey = params.publicKey?.trim() || mergedCreds.publicKey || null;
  const encryptedCredentialsJson = encryptSecret(JSON.stringify({
    secretKey: mergedCreds.secretKey,
    ...(pubKey ? { publicKey: pubKey } : {}),
  }));

  const [saved] = await db
    .insert(paymentGatewayConfigs)
    .values({
      scopeKey,
      organizationId: params.scopeOrganizationId,
      provider: 'paystack',
      isEnabled: params.isEnabled,
      mode: params.mode,
      publicKey: pubKey,
      encryptedCredentialsJson,
      maskedHint: hint,
      updatedByProfileId: params.updatedByProfileId,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [paymentGatewayConfigs.scopeKey, paymentGatewayConfigs.provider],
      set: {
        isEnabled: params.isEnabled,
        mode: params.mode,
        publicKey: pubKey,
        encryptedCredentialsJson,
        maskedHint: hint,
        updatedByProfileId: params.updatedByProfileId,
        updatedAt: new Date(),
      },
    })
    .returning();

  return {
    provider: 'paystack' as const,
    configured: true,
    isEnabled: saved.isEnabled,
    mode: saved.mode as PaymentMode,
    source: 'database' as const,
    publicKey: saved.publicKey,
    maskedHint: saved.maskedHint,
    webhookVerifiedAt: saved.webhookVerifiedAt ? saved.webhookVerifiedAt.toISOString() : null,
  };
}

export async function initiatePaymentCheckout(params: {
  scopeOrganizationId: string | null; // null = platform SaaS payment, orgId = workspace client invoice
  organizationId: string;
  purpose: 'saas_subscription' | 'client_invoice';
  provider: PaymentProviderId;
  amountCents: number;
  currency: string;
  description: string;
  payerEmail: string;
  successUrl: string;
  cancelUrl: string;
  callbackBaseUrl: string;
  clientId?: string | null;
  invoiceId?: string | null;
  subscriptionId?: string | null;
  metadata?: Record<string, unknown>;
}) {
  const gateway = await resolveGatewayConfig(params.scopeOrganizationId, 'paystack');
  if (!gateway.configured || !gateway.isEnabled || !gateway.creds) {
    const scopeLabel = params.scopeOrganizationId ? 'this workspace' : 'the platform';
    throw new Error(
      `Paystack is not enabled or configured for ${scopeLabel}. Add valid Paystack API credentials in Gateway Settings first.`
    );
  }

  const currency = params.currency.toUpperCase();
  const txRef = `wmp_paystack_${crypto.randomBytes(10).toString('hex')}`;
  const separator = params.successUrl.includes('?') ? '&' : '?';
  const callbackUrl = `${params.successUrl}${separator}payment_verify=1&provider=paystack&reference=${encodeURIComponent(txRef)}`;

  const res = await fetch('https://api.paystack.co/transaction/initialize', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${gateway.creds.secretKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      email: params.payerEmail,
      amount: params.amountCents,
      currency,
      reference: txRef,
      callback_url: callbackUrl,
      metadata: {
        organizationId: params.organizationId,
        purpose: params.purpose,
        invoiceId: params.invoiceId || undefined,
        ...(params.metadata || {}),
      },
    }),
    signal: AbortSignal.timeout(15_000),
  });

  const payload = (await res.json().catch(() => ({}))) as {
    status?: boolean;
    message?: string;
    data?: { authorization_url?: string; reference?: string };
  };

  if (!res.ok || !payload.status || !payload.data?.authorization_url) {
    throw new Error(payload.message || 'Paystack checkout initialization failed.');
  }

  const [tx] = await db
    .insert(paymentTransactions)
    .values({
      organizationId: params.organizationId,
      clientId: params.clientId ?? null,
      invoiceId: params.invoiceId ?? null,
      subscriptionId: params.subscriptionId ?? null,
      purpose: params.purpose,
      provider: 'paystack',
      mode: gateway.mode,
      status: 'pending',
      amountCents: params.amountCents,
      currency,
      providerReference: payload.data.reference || txRef,
      payerEmail: params.payerEmail,
      metadataJson: params.metadata || {},
    })
    .returning();

  return {
    transaction: tx,
    checkoutUrl: payload.data.authorization_url,
    providerReference: tx.providerReference,
    requiresRedirect: true,
    mode: gateway.mode,
  };
}

export async function applyVerifiedTransactionEffects(
  txRow: typeof paymentTransactions.$inferSelect
): Promise<typeof paymentTransactions.$inferSelect> {
  if (txRow.status === 'succeeded') {
    return txRow;
  }

  const now = new Date();
  const [updatedTx] = await db
    .update(paymentTransactions)
    .set({
      status: 'succeeded',
      paidAt: now,
      updatedAt: now,
    })
    .where(eq(paymentTransactions.id, txRow.id))
    .returning();

  if (updatedTx.purpose === 'saas_subscription') {
    const planSlug = String(updatedTx.metadataJson?.planSlug || '');
    const billingCycle = updatedTx.metadataJson?.billingCycle === 'annual' ? 'annual' : 'monthly';
    const [plan] = await db
      .select()
      .from(subscriptionPlans)
      .where(eq(subscriptionPlans.slug, planSlug))
      .limit(1);

    if (plan) {
      const periodEnd = new Date(now);
      if (billingCycle === 'annual') {
        periodEnd.setFullYear(periodEnd.getFullYear() + 1);
      } else {
        periodEnd.setMonth(periodEnd.getMonth() + 1);
      }

      await db
        .insert(workspaceSubscriptions)
        .values({
          organizationId: updatedTx.organizationId,
          planId: plan.id,
          status: 'active',
          billingCycle,
          provider: updatedTx.provider,
          providerSubscriptionId: updatedTx.providerReference,
          currentPeriodStart: now,
          currentPeriodEnd: periodEnd,
          cancelAtPeriodEnd: false,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: workspaceSubscriptions.organizationId,
          set: {
            planId: plan.id,
            status: 'active',
            billingCycle,
            provider: updatedTx.provider,
            providerSubscriptionId: updatedTx.providerReference,
            currentPeriodStart: now,
            currentPeriodEnd: periodEnd,
            cancelAtPeriodEnd: false,
            updatedAt: now,
          },
        });

      await logActivity({
        organizationId: updatedTx.organizationId,
        action: 'subscription.activated',
        entityType: 'subscription',
        entityId: plan.id,
        details: {
          planSlug: plan.slug,
          billingCycle,
          provider: updatedTx.provider,
          amountCents: updatedTx.amountCents,
          currency: updatedTx.currency,
        },
      });

      await reactivateWorkspaceAfterPayment(updatedTx.organizationId);
    }
  }

  if (updatedTx.purpose === 'client_invoice' && updatedTx.invoiceId) {
    const [inv] = await db
      .select()
      .from(invoices)
      .where(eq(invoices.id, updatedTx.invoiceId))
      .limit(1);

    if (inv) {
      const nextPaidCents = Math.min(inv.amountCents, (inv.amountPaidCents || 0) + updatedTx.amountCents);
      const fullyPaid = nextPaidCents >= inv.amountCents;
      await db
        .update(invoices)
        .set({
          amountPaidCents: nextPaidCents,
          status: fullyPaid ? 'paid' : inv.status === 'overdue' ? 'overdue' : 'pending',
          paidAt: fullyPaid ? now : inv.paidAt,
          paymentMethod: updatedTx.provider.toUpperCase(),
          gatewayProvider: updatedTx.provider,
          gatewayReference: updatedTx.providerReference,
          updatedAt: now,
        })
        .where(eq(invoices.id, inv.id));

      await logActivity({
        organizationId: updatedTx.organizationId,
        clientId: inv.clientId,
        action: fullyPaid ? 'invoice.paid' : 'invoice.partial_payment',
        entityType: 'invoice',
        entityId: inv.id,
        details: {
          invoiceNumber: inv.invoiceNumber,
          provider: updatedTx.provider,
          amountCents: updatedTx.amountCents,
          currency: updatedTx.currency,
        },
      });

      if (fullyPaid) {
        await reactivateClientAfterPaymentIfClear(inv.clientId, updatedTx.organizationId);
      }
    }
  }

  return updatedTx;
}

export async function verifyPaymentTransaction(params: {
  provider: PaymentProviderId;
  reference: string;
}) {
  const [txRow] = await db
    .select()
    .from(paymentTransactions)
    .where(
      and(
        eq(paymentTransactions.provider, 'paystack'),
        eq(paymentTransactions.providerReference, params.reference)
      )
    )
    .limit(1);

  if (!txRow) {
    throw new Error('Payment transaction not found.');
  }

  if (txRow.status === 'succeeded') {
    return { verified: true, status: 'succeeded', transaction: txRow };
  }

  const scopeOrgId = txRow.purpose === 'saas_subscription' ? null : txRow.organizationId;
  const gateway = await resolveGatewayConfig(scopeOrgId, 'paystack');
  if (!gateway.configured || !gateway.creds) {
    throw new Error('Paystack gateway credentials are not configured.');
  }

  const res = await fetch(
    `https://api.paystack.co/transaction/verify/${encodeURIComponent(params.reference)}`,
    {
      headers: { Authorization: `Bearer ${gateway.creds.secretKey}` },
      signal: AbortSignal.timeout(12_000),
    }
  );
  const payload = (await res.json().catch(() => ({}))) as {
    status?: boolean;
    data?: { status?: string; amount?: number; currency?: string; gateway_response?: string };
  };

  if (
    res.ok &&
    payload.status &&
    payload.data?.status === 'success' &&
    Number(payload.data.amount || 0) >= txRow.amountCents
  ) {
    const verifiedTx = await applyVerifiedTransactionEffects(txRow);
    return { verified: true, status: 'succeeded', transaction: verifiedTx };
  }

  if (payload.data?.status === 'failed') {
    const failedTx = await recordPaystackPaymentFailure(
      txRow,
      payload.data.gateway_response || 'Payment declined.'
    );
    return { verified: false, status: 'failed', transaction: failedTx };
  }

  return { verified: false, status: payload.data?.status || txRow.status, transaction: txRow };
}

export async function handlePaystackWebhookEvent(rawBody: Buffer, signatureHeader: string) {
  let payload: {
    event?: string;
    data?: { reference?: string; amount?: number; status?: string; gateway_response?: string };
  } = {};
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw new Error('Malformed Paystack webhook payload.');
  }

  const reference = payload?.data?.reference || '';
  if (!reference) {
    return { received: true };
  }

  const [tx] = await db
    .select()
    .from(paymentTransactions)
    .where(
      and(
        eq(paymentTransactions.provider, 'paystack'),
        eq(paymentTransactions.providerReference, reference)
      )
    )
    .limit(1);

  if (!tx) {
    return { received: true };
  }

  const scopeOrgId = tx.purpose === 'saas_subscription' ? null : tx.organizationId;
  const gateway = await resolveGatewayConfig(scopeOrgId, 'paystack');
  if (!gateway.configured || !gateway.creds?.secretKey) {
    throw new Error('Paystack secret key is not configured.');
  }

  const expectedSig = crypto
    .createHmac('sha512', gateway.creds.secretKey)
    .update(rawBody)
    .digest('hex');

  const sigBuf = Buffer.from(signatureHeader || '');
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    throw new Error('Invalid Paystack webhook signature.');
  }

  await db
    .update(paymentGatewayConfigs)
    .set({ webhookVerifiedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(paymentGatewayConfigs.scopeKey, buildScopeKey(scopeOrgId)),
        eq(paymentGatewayConfigs.provider, 'paystack')
      )
    );

  if (payload.event === 'charge.success' && Number(payload.data?.amount || 0) >= tx.amountCents) {
    await applyVerifiedTransactionEffects(tx);
  } else if (
    payload.event === 'charge.failed' ||
    payload.event === 'invoice.payment_failed' ||
    payload.data?.status === 'failed'
  ) {
    await recordPaystackPaymentFailure(
      tx,
      payload.data?.gateway_response || `Paystack event: ${payload.event || 'failed'}`
    );
  }

  return { received: true };
}

export async function issueTransactionRefund(params: {
  transactionId: string;
  organizationId: string;
  amountCents?: number;
  reason: string;
  actorProfileId: string;
}) {
  const [tx] = await db
    .select()
    .from(paymentTransactions)
    .where(
      and(
        eq(paymentTransactions.id, params.transactionId),
        eq(paymentTransactions.organizationId, params.organizationId)
      )
    )
    .limit(1);

  if (!tx) throw new Error('Transaction not found.');
  if (tx.status !== 'succeeded') {
    throw new Error('Only succeeded transactions can be refunded.');
  }

  const refundAmount = params.amountCents ? Math.min(tx.amountCents, params.amountCents) : tx.amountCents;
  if (refundAmount <= 0) {
    throw new Error('Refund amount must be positive.');
  }

  let providerRefundId: string | null = null;
  if (tx.provider === 'paystack') {
    const scopeOrgId = tx.purpose === 'saas_subscription' ? null : tx.organizationId;
    const gateway = await resolveGatewayConfig(scopeOrgId, 'paystack');
    if (!gateway.configured || !gateway.creds) {
      throw new Error('Paystack credentials required to execute refund.');
    }
    const res = await fetch('https://api.paystack.co/refund', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${gateway.creds.secretKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        transaction: tx.providerReference,
        amount: refundAmount,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const payload = (await res.json().catch(() => ({}))) as {
      status?: boolean;
      message?: string;
      data?: { id?: number | string };
    };
    if (!res.ok || !payload.status) {
      throw new Error(payload.message || 'Paystack refund failed.');
    }
    providerRefundId = payload.data?.id ? String(payload.data.id) : null;
  }

  const [refundRow] = await db
    .insert(paymentRefunds)
    .values({
      transactionId: tx.id,
      organizationId: tx.organizationId,
      invoiceId: tx.invoiceId,
      amountCents: refundAmount,
      currency: tx.currency,
      provider: tx.provider,
      providerRefundId,
      reason: params.reason.slice(0, 300),
      status: 'succeeded',
      createdByProfileId: params.actorProfileId,
    })
    .returning();

  await db
    .update(paymentTransactions)
    .set({
      status: refundAmount >= tx.amountCents ? 'refunded' : tx.status,
      updatedAt: new Date(),
    })
    .where(eq(paymentTransactions.id, tx.id));

  if (tx.invoiceId) {
    const [inv] = await db
      .select()
      .from(invoices)
      .where(eq(invoices.id, tx.invoiceId))
      .limit(1);
    if (inv) {
      const totalRefunded = (inv.refundedCents || 0) + refundAmount;
      const nextPaid = Math.max(0, (inv.amountPaidCents || 0) - refundAmount);
      await db
        .update(invoices)
        .set({
          refundedCents: totalRefunded,
          amountPaidCents: nextPaid,
          status: nextPaid === 0 ? 'refunded' : 'pending',
          updatedAt: new Date(),
        })
        .where(eq(invoices.id, inv.id));
    }
  }

  await logActivity({
    organizationId: tx.organizationId,
    actorProfileId: params.actorProfileId,
    clientId: tx.clientId,
    action: 'payment.refunded',
    entityType: 'payment_refund',
    entityId: refundRow.id,
    details: {
      transactionId: tx.id,
      amountCents: refundAmount,
      currency: tx.currency,
      provider: tx.provider,
    },
  });

  return refundRow;
}
