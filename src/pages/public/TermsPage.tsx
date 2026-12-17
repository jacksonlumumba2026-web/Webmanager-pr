import { Link } from 'react-router-dom';
import { PublicLayout } from '../../components/layouts/PublicLayout.tsx';

export function TermsPage() {
  return (
    <PublicLayout>
      <section className="py-14 lg:py-20 bg-white border-b border-slate-200">
        <div className="max-w-4xl mx-auto px-6 space-y-4">
          <p className="text-sm font-medium text-blue-700">Legal</p>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900">
            Terms of Service
          </h1>
          <p className="text-sm text-slate-500">
            Last updated: December 2026 · Applies to WebManager Pro workspaces, agency portals, and hosted site operations.
          </p>
        </div>
      </section>

      <section className="py-12 lg:py-16 bg-slate-50/60">
        <div className="max-w-4xl mx-auto px-6 space-y-8">
          <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-6 text-sm text-slate-700 leading-relaxed">
            <div className="space-y-2">
              <h2 className="text-lg font-bold text-slate-900">1. Platform Scope &amp; Accounts</h2>
              <p>
                WebManager Pro provides multi-tenant workspace software for web agencies, staff teams, and their invited clients to manage website files, repository sync, deployments, uptime monitoring, external database links, and client billing. You are responsible for maintaining the confidentiality of your login credentials, verifying your account email address, and all actions taken under your workspace.
              </p>
            </div>

            <div className="space-y-2">
              <h2 className="text-lg font-bold text-slate-900">2. Organization &amp; Client Ownership</h2>
              <p>
                Agency workspace owners retain full control over their organization configuration, team permissions, and client assignments. Clients invited to a workspace remain bound to the access permissions configured by their managing agency, including edit permissions, change-request workflows, and hosted site access.
              </p>
            </div>

            <div className="space-y-2">
              <h2 className="text-lg font-bold text-slate-900">3. Acceptable Use &amp; Hosted Content</h2>
              <p>
                You may not use WebManager Pro to host, deploy, or distribute malware, phishing pages, unauthorized credential harvesters, infringing materials, or unlawful content. Automated security protections may rate-limit, quarantine, or suspend accounts or hosted endpoints that generate abusive traffic or violate these rules.
              </p>
            </div>

            <div className="space-y-2">
              <h2 className="text-lg font-bold text-slate-900">4. Source Repositories, Deployments &amp; Third-Party Services</h2>
              <p>
                When you connect third-party providers such as GitHub, Vercel, custom domains, email delivery services, or external databases (including Supabase, Firebase, PostgreSQL, MySQL, MongoDB, Turso, or Redis), you authorize WebManager Pro to store encrypted integration credentials and perform edits, commits, connection checks, and deployments on your behalf in accordance with your workspace settings.
              </p>
            </div>

            <div className="space-y-2">
              <h2 className="text-lg font-bold text-slate-900">5. Subscriptions, Invoices &amp; Suspensions</h2>
              <p>
                Paid agency subscriptions and client invoices processed through integrated gateways (such as Paystack) are governed by the plan limits and billing periods displayed in your billing console. Past-due subscriptions or overdue client invoices may result in automated service pauses after applicable grace periods until settled.
              </p>
            </div>

            <div className="space-y-2">
              <h2 className="text-lg font-bold text-slate-900">6. Availability &amp; Limitation of Liability</h2>
              <p>
                WebManager Pro includes built-in backups, deployment snapshots, and rollback tools, but agencies remain responsible for maintaining independent copies of critical source code and external database backups. To the fullest extent permitted by law, WebManager Pro is provided &ldquo;as is&rdquo; without indirect or consequential damages exceeding fees paid in the preceding twelve months.
              </p>
            </div>

            <div className="space-y-2">
              <h2 className="text-lg font-bold text-slate-900">7. Contact</h2>
              <p>
                Questions regarding these Terms can be submitted through our{' '}
                <Link to="/contact" className="font-medium text-blue-700 hover:underline">
                  Contact page
                </Link>
                . You can also review our{' '}
                <Link to="/privacy" className="font-medium text-blue-700 hover:underline">
                  Privacy Policy
                </Link>
                .
              </p>
            </div>
          </div>
        </div>
      </section>
    </PublicLayout>
  );
}
