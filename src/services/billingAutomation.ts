import { and, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  clients,
  invoices,
  notifications,
  organizations,
  paymentTransactions,
  profiles,
  subscriptionPlans,
  workspaceSubscriptions,
} from '../db/schema.ts';
import { logActivity } from './audit.ts';
import { escapeHtml, sendTransactionalEmail } from './email.ts';

const GRACE_PERIOD_DAYS = 7;
const GRACE_PERIOD_MS = GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000;
const AUTO_SUSPENSION_REASON_PREFIX =
  'SaaS subscription payment past due (auto-suspended after 7-day grace period).';

let automationRunning = false;

function formatAmount(cents: number, currency: string): string {
  const code = (currency || 'KES').toUpperCase();
  const amount = (cents || 0) / 100;
  try {
    return new Intl.NumberFormat(code === 'KES' ? 'en-KE' : 'en-US', {
      style: 'currency',
      currency: code,
    }).format(amount);
  } catch {
    return `${code} ${amount.toFixed(2)}`;
  }
}

export function isBillingSuspensionReason(reason?: string | null): boolean {
  if (!reason) return false;
  const lower = reason.toLowerCase();
  return (
    lower.includes('past due') ||
    lower.includes('non-payment') ||
    lower.includes('nonpayment') ||
    lower.includes('subscription payment')
  );
}

async function resolveWorkspaceOwnerEmail(
  org: typeof organizations.$inferSelect
): Promise<string | null> {
  if (org.ownerProfileId) {
    const [owner] = await db
      .select({ email: profiles.email })
      .from(profiles)
      .where(eq(profiles.id, org.ownerProfileId))
      .limit(1);
    if (owner?.email) return owner.email;
  }
  return org.supportEmail || null;
}

export async function reactivateClientAfterPaymentIfClear(
  clientId: string,
  organizationId: string
): Promise<boolean> {
  const [clientRow] = await db
    .select()
    .from(clients)
    .where(and(eq(clients.id, clientId), eq(clients.organizationId, organizationId)))
    .limit(1);

  if (!clientRow || clientRow.status !== 'suspended') {
    return false;
  }

  const graceCutoff = new Date(Date.now() - GRACE_PERIOD_MS);
  const blockingOverdue = await db
    .select({ id: invoices.id })
    .from(invoices)
    .where(
      and(
        eq(invoices.clientId, clientId),
        eq(invoices.organizationId, organizationId),
        eq(invoices.status, 'overdue'),
        isNotNull(invoices.dueDate),
        lt(invoices.dueDate, graceCutoff),
        sql`${invoices.amountPaidCents} < ${invoices.amountCents}`
      )
    )
    .limit(1);

  if (blockingOverdue.length > 0) {
    return false;
  }

  const now = new Date();
  await db
    .update(clients)
    .set({ status: 'active', updatedAt: now })
    .where(eq(clients.id, clientId));

  await db.insert(notifications).values([
    {
      organizationId,
      clientId,
      type: 'payment',
      severity: 'success',
      title: 'Account & Websites Reactivated',
      message:
        'Your overdue balance has been settled and your account and hosted websites are active again.',
      linkPath: '/portal',
    },
    {
      organizationId,
      type: 'payment',
      severity: 'success',
      title: `Client Reactivated: ${clientRow.businessName}`,
      message: `${clientRow.businessName} settled overdue invoices and was automatically reactivated.`,
      linkPath: `/dashboard/clients/${clientId}`,
    },
  ]);

  await logActivity({
    organizationId,
    clientId,
    action: 'client.auto_reactivated_payment',
    entityType: 'client',
    entityId: clientId,
  });

  if (clientRow.email) {
    await sendTransactionalEmail({
      to: clientRow.email,
      subject: `Service Restored — ${clientRow.businessName}`,
      text: `Hello ${clientRow.fullName},\n\nThank you for your payment. Your overdue balance has been cleared and your WebManager Pro client access and hosted websites have been automatically reactivated.\n`,
      html: `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a"><h2>Service Automatically Restored</h2><p>Hello ${escapeHtml(clientRow.fullName)},</p><p>Thank you for completing your payment. All overdue invoices for <strong>${escapeHtml(clientRow.businessName)}</strong> are cleared, and your client portal and hosted websites are active again.</p></div>`,
    }).catch(() => {});
  }

  return true;
}

export async function reactivateWorkspaceAfterPayment(organizationId: string): Promise<boolean> {
  const [org] = await db
    .select()
    .from(organizations)
    .where(eq(organizations.id, organizationId))
    .limit(1);

  if (!org || org.status !== 'suspended' || !isBillingSuspensionReason(org.suspensionReason)) {
    return false;
  }

  const now = new Date();
  await db
    .update(organizations)
    .set({
      status: 'active',
      suspensionReason: null,
      updatedAt: now,
    })
    .where(eq(organizations.id, organizationId));

  await db.insert(notifications).values({
    organizationId,
    type: 'payment',
    severity: 'success',
    title: 'Workspace Reactivated',
    message: 'Your subscription payment succeeded and workspace access has been restored.',
    linkPath: '/dashboard/billing?tab=plan',
  });

  await logActivity({
    organizationId,
    action: 'workspace.auto_reactivated_payment',
    entityType: 'organization',
    entityId: organizationId,
  });

  const ownerEmail = await resolveWorkspaceOwnerEmail(org);
  if (ownerEmail) {
    await sendTransactionalEmail({
      to: ownerEmail,
      subject: `Workspace Reactivated — ${org.name}`,
      text: `Hello,\n\nYour Paystack subscription payment for ${org.name} was confirmed and your workspace has been automatically reactivated.\n`,
      html: `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a"><h2>Workspace Reactivated</h2><p>Your Paystack subscription payment for <strong>${escapeHtml(org.name)}</strong> has been confirmed, and full workspace and hosted site access is now restored.</p></div>`,
    }).catch(() => {});
  }

  return true;
}

export async function recordPaystackPaymentFailure(
  tx: typeof paymentTransactions.$inferSelect,
  reason: string
): Promise<typeof paymentTransactions.$inferSelect> {
  if (tx.status === 'succeeded' || tx.status === 'failed') {
    return tx;
  }

  const cleanReason = (reason || 'Payment declined or failed at Paystack.').slice(0, 300);
  const now = new Date();
  const [failedTx] = await db
    .update(paymentTransactions)
    .set({
      status: 'failed',
      failureReason: cleanReason,
      updatedAt: now,
    })
    .where(eq(paymentTransactions.id, tx.id))
    .returning();

  const isSaas = tx.purpose === 'saas_subscription';
  const amountText = formatAmount(tx.amountCents, tx.currency);

  await db.insert(notifications).values({
    organizationId: tx.organizationId,
    clientId: tx.clientId || null,
    type: 'payment',
    severity: 'critical',
    title: isSaas ? 'SaaS Subscription Payment Failed' : 'Online Invoice Payment Failed',
    message: `Paystack payment (${amountText}) failed: ${cleanReason}`,
    linkPath: isSaas ? '/dashboard/billing?tab=plan' : '/portal/billing',
  });

  await logActivity({
    organizationId: tx.organizationId,
    clientId: tx.clientId || null,
    action: 'payment.failed',
    entityType: 'payment_transaction',
    entityId: tx.id,
    details: {
      provider: tx.provider,
      purpose: tx.purpose,
      reference: tx.providerReference,
      amountCents: tx.amountCents,
      currency: tx.currency,
      reason: cleanReason,
    },
  });

  if (tx.payerEmail) {
    await sendTransactionalEmail({
      to: tx.payerEmail,
      subject: `Payment Failed (${amountText}) — Action Required`,
      text: `Hello,\n\nYour Paystack payment of ${amountText} (${tx.providerReference}) could not be completed.\nReason: ${cleanReason}\n\nPlease sign in to Billing and retry your payment with Paystack to avoid service interruption.\n`,
      html: `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a"><h2>Payment Failed</h2><p>Your Paystack payment of <strong>${escapeHtml(amountText)}</strong> could not be processed.</p><p><strong>Reason:</strong> ${escapeHtml(cleanReason)}</p><p>Please return to the Billing page and retry your Paystack checkout to keep your account in good standing.</p></div>`,
    }).catch(() => {});
  }

  return failedTx;
}

export async function runBillingAutomationCycle(): Promise<{
  markedOverdue: number;
  suspendedClients: number;
  markedPastDueSubs: number;
  suspendedWorkspaces: number;
  downgradedCancelledSubs: number;
}> {
  if (automationRunning) {
    return {
      markedOverdue: 0,
      suspendedClients: 0,
      markedPastDueSubs: 0,
      suspendedWorkspaces: 0,
      downgradedCancelledSubs: 0,
    };
  }

  automationRunning = true;
  const stats = {
    markedOverdue: 0,
    suspendedClients: 0,
    markedPastDueSubs: 0,
    suspendedWorkspaces: 0,
    downgradedCancelledSubs: 0,
  };

  try {
    const now = new Date();
    const graceCutoff = new Date(now.getTime() - GRACE_PERIOD_MS);

    // 1. Automatically mark unpaid pending invoices past dueDate as 'overdue'
    const newlyOverdueRows = await db
      .select({
        invoice: invoices,
        client: clients,
        organizationName: organizations.name,
      })
      .from(invoices)
      .innerJoin(clients, eq(invoices.clientId, clients.id))
      .innerJoin(organizations, eq(invoices.organizationId, organizations.id))
      .where(
        and(
          eq(invoices.status, 'pending'),
          isNotNull(invoices.dueDate),
          lt(invoices.dueDate, now),
          sql`${invoices.amountPaidCents} < ${invoices.amountCents}`
        )
      );

    for (const row of newlyOverdueRows) {
      await db
        .update(invoices)
        .set({ status: 'overdue', updatedAt: now })
        .where(eq(invoices.id, row.invoice.id));

      stats.markedOverdue += 1;
      const balanceText = formatAmount(
        Math.max(0, row.invoice.amountCents - (row.invoice.amountPaidCents || 0)),
        row.invoice.currency
      );

      await db.insert(notifications).values([
        {
          organizationId: row.invoice.organizationId,
          clientId: row.client.id,
          type: 'payment',
          severity: 'warning',
          title: `Invoice ${row.invoice.invoiceNumber} Overdue`,
          message: `Balance of ${balanceText} is past due. Pay online via Paystack within ${GRACE_PERIOD_DAYS} days to avoid automatic service suspension.`,
          linkPath: '/portal/billing',
        },
        {
          organizationId: row.invoice.organizationId,
          type: 'payment',
          severity: 'warning',
          title: `Overdue Invoice: ${row.invoice.invoiceNumber}`,
          message: `${row.client.businessName} has an overdue invoice (${balanceText}).`,
          linkPath: '/dashboard/billing',
        },
      ]);

      await logActivity({
        organizationId: row.invoice.organizationId,
        clientId: row.client.id,
        action: 'invoice.auto_marked_overdue',
        entityType: 'invoice',
        entityId: row.invoice.id,
        details: { invoiceNumber: row.invoice.invoiceNumber, balanceText },
      });

      if (row.client.email) {
        await sendTransactionalEmail({
          to: row.client.email,
          subject: `${row.organizationName}: Invoice ${row.invoice.invoiceNumber} is Overdue`,
          text: `Hello ${row.client.fullName},\n\nInvoice ${row.invoice.invoiceNumber} (${balanceText}) is now past its due date.\nPlease pay online via Paystack within ${GRACE_PERIOD_DAYS} days to prevent automatic suspension of your client portal and hosted websites.\n`,
          html: `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a"><h2>Overdue Invoice Reminder</h2><p>Hello ${escapeHtml(row.client.fullName)},</p><p>Invoice <strong>${escapeHtml(row.invoice.invoiceNumber)}</strong> with a remaining balance of <strong>${escapeHtml(balanceText)}</strong> is past due.</p><p>Please sign in to your client portal and pay via Paystack within <strong>${GRACE_PERIOD_DAYS} days</strong> to keep your websites and account active.</p></div>`,
        }).catch(() => {});
      }
    }

    // 2. Automatically suspend clients with overdue invoices older than the 7-day grace period
    const pastGraceInvoices = await db
      .select({
        invoice: invoices,
        client: clients,
        organizationName: organizations.name,
      })
      .from(invoices)
      .innerJoin(clients, eq(invoices.clientId, clients.id))
      .innerJoin(organizations, eq(invoices.organizationId, organizations.id))
      .where(
        and(
          eq(invoices.status, 'overdue'),
          isNotNull(invoices.dueDate),
          lt(invoices.dueDate, graceCutoff),
          sql`${invoices.amountPaidCents} < ${invoices.amountCents}`,
          eq(clients.status, 'active')
        )
      );

    const suspendedClientIds = new Set<string>();
    for (const row of pastGraceInvoices) {
      if (suspendedClientIds.has(row.client.id)) continue;
      suspendedClientIds.add(row.client.id);

      await db
        .update(clients)
        .set({ status: 'suspended', updatedAt: now })
        .where(eq(clients.id, row.client.id));

      stats.suspendedClients += 1;
      const balanceText = formatAmount(
        Math.max(0, row.invoice.amountCents - (row.invoice.amountPaidCents || 0)),
        row.invoice.currency
      );

      await db.insert(notifications).values([
        {
          organizationId: row.client.organizationId,
          clientId: row.client.id,
          type: 'payment',
          severity: 'critical',
          title: 'Account & Websites Paused (Overdue Invoice)',
          message: `Access was paused because ${row.invoice.invoiceNumber} (${balanceText}) exceeded the ${GRACE_PERIOD_DAYS}-day grace period. Pay via Paystack to restore immediately.`,
          linkPath: '/portal/billing',
        },
        {
          organizationId: row.client.organizationId,
          type: 'payment',
          severity: 'critical',
          title: `Client Auto-Suspended: ${row.client.businessName}`,
          message: `Automatically suspended due to overdue invoice ${row.invoice.invoiceNumber} (${balanceText}).`,
          linkPath: `/dashboard/clients/${row.client.id}`,
        },
      ]);

      await logActivity({
        organizationId: row.client.organizationId,
        clientId: row.client.id,
        action: 'client.auto_suspended_overdue',
        entityType: 'client',
        entityId: row.client.id,
        details: {
          invoiceNumber: row.invoice.invoiceNumber,
          graceDays: GRACE_PERIOD_DAYS,
        },
      });

      if (row.client.email) {
        await sendTransactionalEmail({
          to: row.client.email,
          subject: `${row.organizationName}: Account Paused Due to Overdue Invoice`,
          text: `Hello ${row.client.fullName},\n\nYour client account and hosted websites have been automatically paused because invoice ${row.invoice.invoiceNumber} (${balanceText}) remained unpaid beyond the ${GRACE_PERIOD_DAYS}-day grace period.\n\nPay your overdue balance via Paystack in your portal at any time to restore access immediately.\n`,
          html: `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a"><h2>Service Paused — Payment Required</h2><p>Hello ${escapeHtml(row.client.fullName)},</p><p>Your client account and hosted websites for <strong>${escapeHtml(row.client.businessName)}</strong> have been automatically paused because invoice <strong>${escapeHtml(row.invoice.invoiceNumber)}</strong> (${escapeHtml(balanceText)}) remained unpaid past the ${GRACE_PERIOD_DAYS}-day grace period.</p><p>As soon as you pay via Paystack in your portal, service will be restored automatically.</p></div>`,
        }).catch(() => {});
      }
    }

    // 3. Handle expired SaaS subscription billing periods
    const [freePlan] = await db
      .select()
      .from(subscriptionPlans)
      .where(eq(subscriptionPlans.slug, 'free'))
      .limit(1);

    const expiredPeriodSubs = await db
      .select({
        sub: workspaceSubscriptions,
        plan: subscriptionPlans,
        org: organizations,
      })
      .from(workspaceSubscriptions)
      .innerJoin(subscriptionPlans, eq(workspaceSubscriptions.planId, subscriptionPlans.id))
      .innerJoin(organizations, eq(workspaceSubscriptions.organizationId, organizations.id))
      .where(
        and(
          isNotNull(workspaceSubscriptions.currentPeriodEnd),
          lt(workspaceSubscriptions.currentPeriodEnd, now),
          inArray(workspaceSubscriptions.status, ['active', 'trialing'])
        )
      );

    for (const row of expiredPeriodSubs) {
      if (row.plan.slug === 'free' || row.sub.provider === 'manual') continue;

      if (row.sub.cancelAtPeriodEnd && freePlan) {
        await db
          .update(workspaceSubscriptions)
          .set({
            planId: freePlan.id,
            status: 'active',
            provider: 'free',
            currentPeriodStart: now,
            currentPeriodEnd: null,
            cancelAtPeriodEnd: false,
            updatedAt: now,
          })
          .where(eq(workspaceSubscriptions.id, row.sub.id));

        stats.downgradedCancelledSubs += 1;
        await db.insert(notifications).values({
          organizationId: row.org.id,
          type: 'payment',
          severity: 'info',
          title: 'Subscription Downgraded to Free',
          message: `Your cancelled ${row.plan.name} subscription ended and reverted to the Free plan.`,
          linkPath: '/dashboard/billing?tab=plan',
        });
        await logActivity({
          organizationId: row.org.id,
          action: 'subscription.downgraded_to_free',
          entityType: 'subscription',
          entityId: row.sub.id,
          details: { previousPlan: row.plan.slug },
        });
        continue;
      }

      await db
        .update(workspaceSubscriptions)
        .set({ status: 'past_due', updatedAt: now })
        .where(eq(workspaceSubscriptions.id, row.sub.id));

      stats.markedPastDueSubs += 1;
      await db.insert(notifications).values({
        organizationId: row.org.id,
        type: 'payment',
        severity: 'warning',
        title: `${row.plan.name} Subscription Past Due`,
        message: `Your billing period has ended. Renew via Paystack within ${GRACE_PERIOD_DAYS} days to prevent automatic workspace suspension.`,
        linkPath: '/dashboard/billing?tab=plan',
      });
      await logActivity({
        organizationId: row.org.id,
        action: 'subscription.past_due',
        entityType: 'subscription',
        entityId: row.sub.id,
        details: { planSlug: row.plan.slug },
      });

      const ownerEmail = await resolveWorkspaceOwnerEmail(row.org);
      if (ownerEmail) {
        await sendTransactionalEmail({
          to: ownerEmail,
          subject: `Action Required: ${row.org.name} SaaS Subscription Past Due`,
          text: `Hello,\n\nYour ${row.plan.name} subscription for ${row.org.name} has reached the end of its billing period and is now past due.\nPlease renew via Paystack within ${GRACE_PERIOD_DAYS} days to keep your workspace and hosted sites active.\n`,
          html: `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a"><h2>Subscription Renewal Past Due</h2><p>Your <strong>${escapeHtml(row.plan.name)}</strong> plan for <strong>${escapeHtml(row.org.name)}</strong> is now past due.</p><p>Please renew via Paystack in <strong>Billing &rarr; SaaS Plan</strong> within ${GRACE_PERIOD_DAYS} days to avoid automatic workspace suspension.</p></div>`,
        }).catch(() => {});
      }
    }

    // 4. Automatically suspend workspaces whose past_due subscription exceeded the 7-day grace period
    const pastGraceSubs = await db
      .select({
        sub: workspaceSubscriptions,
        plan: subscriptionPlans,
        org: organizations,
      })
      .from(workspaceSubscriptions)
      .innerJoin(subscriptionPlans, eq(workspaceSubscriptions.planId, subscriptionPlans.id))
      .innerJoin(organizations, eq(workspaceSubscriptions.organizationId, organizations.id))
      .where(
        and(
          eq(workspaceSubscriptions.status, 'past_due'),
          isNotNull(workspaceSubscriptions.currentPeriodEnd),
          lt(workspaceSubscriptions.currentPeriodEnd, graceCutoff),
          eq(organizations.status, 'active')
        )
      );

    for (const row of pastGraceSubs) {
      if (row.plan.slug === 'free' || row.sub.provider === 'manual') continue;

      await db
        .update(workspaceSubscriptions)
        .set({ status: 'expired', updatedAt: now })
        .where(eq(workspaceSubscriptions.id, row.sub.id));

      await db
        .update(organizations)
        .set({
          status: 'suspended',
          suspensionReason: `${AUTO_SUSPENSION_REASON_PREFIX} Renew via Paystack in Billing to restore access.`,
          updatedAt: now,
        })
        .where(eq(organizations.id, row.org.id));

      stats.suspendedWorkspaces += 1;
      await db.insert(notifications).values({
        organizationId: row.org.id,
        type: 'payment',
        severity: 'critical',
        title: 'Workspace Auto-Suspended (Non-Payment)',
        message: `Access was suspended after the ${GRACE_PERIOD_DAYS}-day grace period expired. Renew your plan via Paystack to reactivate immediately.`,
        linkPath: '/dashboard/billing?tab=plan',
      });
      await logActivity({
        organizationId: row.org.id,
        action: 'workspace.auto_suspended_nonpayment',
        entityType: 'organization',
        entityId: row.org.id,
        details: { planSlug: row.plan.slug, graceDays: GRACE_PERIOD_DAYS },
      });

      const ownerEmail = await resolveWorkspaceOwnerEmail(row.org);
      if (ownerEmail) {
        await sendTransactionalEmail({
          to: ownerEmail,
          subject: `Workspace Suspended: ${row.org.name} (Renewal Past Due)`,
          text: `Hello,\n\nYour workspace ${row.org.name} has been automatically suspended because your ${row.plan.name} subscription remained unpaid after the ${GRACE_PERIOD_DAYS}-day grace period.\n\nSign in and pay via Paystack on the Billing page to reactivate your workspace immediately.\n`,
          html: `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a"><h2>Workspace Auto-Suspended</h2><p>Your workspace <strong>${escapeHtml(row.org.name)}</strong> has been automatically suspended because your <strong>${escapeHtml(row.plan.name)}</strong> renewal exceeded the ${GRACE_PERIOD_DAYS}-day grace period.</p><p>You can still sign in to <strong>Billing</strong> and complete payment via Paystack to restore full access immediately.</p></div>`,
        }).catch(() => {});
      }
    }

    return stats;
  } catch (error) {
    console.error('Billing automation cycle error:', error);
    return stats;
  } finally {
    automationRunning = false;
  }
}
