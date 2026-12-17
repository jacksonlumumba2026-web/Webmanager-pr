import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, CreditCard, ShieldCheck } from 'lucide-react';
import { PublicLayout } from '../../components/layouts/PublicLayout.tsx';
import { useAuth } from '../../context/AuthContext.tsx';
import { apiRequest } from '../../services/api.ts';
import type { SubscriptionPlanRecord } from '../../types/index.ts';

function formatPlanPrice(cents: number, currency: string): string {
  const code = (currency || 'KES').toUpperCase();
  const amount = cents / 100;
  try {
    return new Intl.NumberFormat(code === 'KES' ? 'en-KE' : 'en-US', {
      style: 'currency',
      currency: code,
      maximumFractionDigits: amount % 1 === 0 ? 0 : 2,
    }).format(amount);
  } catch {
    return `${code} ${amount}`;
  }
}

export function PricingPage() {
  const { authenticated, isAdminOrStaff } = useAuth();
  const [plans, setPlans] = useState<SubscriptionPlanRecord[]>([]);
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'annual'>('monthly');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiRequest<{ plans: SubscriptionPlanRecord[] }>('/api/plans')
      .then((res) => setPlans(res.plans || []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  return (
    <PublicLayout>
      <section className="py-16 lg:py-20 bg-white border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-6 flex flex-col lg:flex-row lg:items-end justify-between gap-6">
          <div className="space-y-4">
            <p className="text-sm font-medium text-blue-700">Global Multi-Tenant SaaS Pricing</p>
            <h1 className="text-4xl font-bold tracking-tight text-slate-900 max-w-2xl text-balance">
              Scale from your first client launch to unlimited agency portfolios
            </h1>
            <p className="text-base text-slate-600 max-w-2xl leading-relaxed">
              Every workspace includes PostgreSQL Row Level Security isolation, encrypted secret vaults,
              automated DNS checks, and online payment collection via Paystack.
            </p>
          </div>

          <div className="inline-flex items-center p-1 bg-slate-100 border border-slate-200 rounded-lg self-start">
            <button
              type="button"
              onClick={() => setBillingCycle('monthly')}
              className={`px-4 py-2 text-xs font-semibold rounded-md transition-colors ${
                billingCycle === 'monthly'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Monthly Billing
            </button>
            <button
              type="button"
              onClick={() => setBillingCycle('annual')}
              className={`px-4 py-2 text-xs font-semibold rounded-md transition-colors ${
                billingCycle === 'annual'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Annual Billing (2 months free)
            </button>
          </div>
        </div>
      </section>

      <section className="py-16 bg-slate-50/70">
        <div className="max-w-7xl mx-auto px-6">
          {loading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
              {[1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="h-96 rounded-xl bg-white border border-slate-200 animate-pulse p-6" />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-5">
              {plans.map((plan) => {
                const highlighted = plan.slug === 'pro';
                const priceCents =
                  billingCycle === 'annual' ? plan.annualPriceCents : plan.monthlyPriceCents;
                const ctaPath =
                  authenticated && isAdminOrStaff
                    ? `/dashboard/billing?tab=plan&select=${encodeURIComponent(plan.slug)}&cycle=${billingCycle}`
                    : plan.slug === 'enterprise'
                      ? '/contact'
                      : `/register?plan=${encodeURIComponent(plan.slug)}`;

                return (
                  <div
                    key={plan.id}
                    className={`rounded-xl p-6 bg-white flex flex-col justify-between gap-6 ${
                      highlighted ? 'border-2 border-slate-900' : 'border border-slate-200'
                    }`}
                  >
                    <div className="space-y-4">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <h2 className="text-xl font-bold text-slate-900">{plan.name}</h2>
                          {highlighted && (
                            <span className="text-[10px] font-mono font-semibold uppercase px-1.5 py-0.5 rounded bg-slate-900 text-white">
                              Popular
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500">{plan.tagline}</p>
                      </div>

                      <div className="flex items-baseline gap-1.5">
                        <span className="text-3xl font-bold text-slate-900 font-mono tabular-nums">
                          {formatPlanPrice(priceCents, plan.currency)}
                        </span>
                        <span className="text-xs text-slate-500">
                          {priceCents === 0 ? 'forever' : billingCycle === 'annual' ? '/ year' : '/ month'}
                        </span>
                      </div>

                      <p className="text-xs text-slate-600 leading-relaxed">{plan.description}</p>

                      <div className="pt-3 border-t border-slate-100 space-y-1.5 text-xs font-mono text-slate-700">
                        <p>Websites: {plan.maxWebsites < 0 ? 'Unlimited' : plan.maxWebsites}</p>
                        <p>Clients: {plan.maxClients < 0 ? 'Unlimited' : plan.maxClients}</p>
                        <p>Team Seats: {plan.maxStaffSeats < 0 ? 'Unlimited' : plan.maxStaffSeats}</p>
                        {plan.maxStorageMb != null && (
                          <p>
                            Storage:{' '}
                            {plan.maxStorageMb < 0
                              ? 'Unlimited'
                              : plan.maxStorageMb >= 1024
                              ? `${Math.round((plan.maxStorageMb / 1024) * 10) / 10} GB`
                              : `${plan.maxStorageMb} MB`}
                          </p>
                        )}
                      </div>

                      <ul className="space-y-2.5 pt-3 border-t border-slate-100">
                        {(plan.featuresJson || []).map((feat) => (
                          <li key={feat} className="flex items-start gap-2 text-xs text-slate-700">
                            <Check className="w-3.5 h-3.5 text-blue-700 shrink-0 mt-0.5" />
                            <span>{feat}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <Link
                      to={ctaPath}
                      className={`w-full text-center px-4 py-2.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                        highlighted
                          ? 'bg-slate-900 text-white hover:bg-slate-800'
                          : 'bg-white text-slate-900 border border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      {authenticated && isAdminOrStaff
                        ? `Choose ${plan.name}`
                        : plan.slug === 'enterprise'
                          ? 'Contact Sales'
                          : `Start ${plan.name}`}
                    </Link>
                  </div>
                );
              })}
            </div>
          )}

          <div className="mt-10 p-6 rounded-xl bg-white border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <CreditCard className="w-5 h-5 text-blue-700 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Paystack Payment Processing Built-In
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Accept SaaS and client invoice payments via Paystack with cryptographically
                  verified webhooks and multi-currency invoicing.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 text-xs font-medium text-emerald-700 shrink-0">
              <ShieldCheck className="w-4 h-4" />
              <span>PostgreSQL RLS Isolated</span>
            </div>
          </div>
        </div>
      </section>
    </PublicLayout>
  );
}
