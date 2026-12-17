import { Link } from 'react-router-dom';
import { PublicLayout } from '../../components/layouts/PublicLayout.tsx';

export function PrivacyPage() {
  return (
    <PublicLayout>
      <section className="py-14 lg:py-20 bg-white border-b border-slate-200">
        <div className="max-w-4xl mx-auto px-6 space-y-4">
          <p className="text-sm font-medium text-blue-700">Legal</p>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900">
            Privacy Policy
          </h1>
          <p className="text-sm text-slate-500">
            Last updated: December 2026 · How WebManager Pro collects, protects, and handles workspace data.
          </p>
        </div>
      </section>

      <section className="py-12 lg:py-16 bg-slate-50/60">
        <div className="max-w-4xl mx-auto px-6 space-y-8">
          <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-6 text-sm text-slate-700 leading-relaxed">
            <div className="space-y-2">
              <h2 className="text-lg font-bold text-slate-900">1. Information We Collect</h2>
              <p>
                We store the information needed to operate your WebManager Pro workspace: account profile details (name, email address, role, optional phone number), agency branding and localization preferences, client directory records, website files, deployment history, change requests, billing records, and audit/security logs (including request timestamps and IP addresses).
              </p>
            </div>

            <div className="space-y-2">
              <h2 className="text-lg font-bold text-slate-900">2. Credential &amp; Secret Protection</h2>
              <p>
                Passwords are stored using salted one-way cryptographic hashing. Password reset and email verification tokens are stored as single-use cryptographic hashes with short expiration windows. Sensitive integration secrets—including GitHub OAuth tokens, payment gateway keys, website environment secrets, and external database connection strings—are encrypted at rest on the server before database storage and masked by default in the interface.
              </p>
            </div>

            <div className="space-y-2">
              <h2 className="text-lg font-bold text-slate-900">3. Workspace Isolation</h2>
              <p>
                Every agency organization operates inside a tenant-isolated PostgreSQL scope. Staff members and clients only receive access to the workspaces, clients, and websites explicitly assigned to their account by an authorized administrator.
              </p>
            </div>

            <div className="space-y-2">
              <h2 className="text-lg font-bold text-slate-900">4. External Integrations &amp; Processors</h2>
              <p>
                Depending on the features your workspace enables, relevant data may be transmitted to third-party services you configure—such as Google Sign-In / Firebase Authentication for identity verification, GitHub or Vercel for source synchronization and deployments, Paystack for payment checkout and webhook verification, and your configured email provider (Resend or SMTP) for transactional notifications.
              </p>
            </div>

            <div className="space-y-2">
              <h2 className="text-lg font-bold text-slate-900">5. Cookies &amp; Session Storage</h2>
              <p>
                WebManager Pro uses strictly necessary signed HTTP-only session cookies and optional Google Sign-In tokens to keep you securely authenticated across requests, alongside lightweight local browser caching for offline resilience. We do not sell personal data or serve third-party advertising trackers.
              </p>
            </div>

            <div className="space-y-2">
              <h2 className="text-lg font-bold text-slate-900">6. Retention, Export &amp; Deletion</h2>
              <p>
                Workspace owners can update profile records, rotate or delete stored secrets and database links, export website source bundles, or remove client records directly inside the console. To request full workspace deletion or privacy assistance, reach out via our{' '}
                <Link to="/contact" className="font-medium text-blue-700 hover:underline">
                  Contact page
                </Link>{' '}
                or review our{' '}
                <Link to="/terms" className="font-medium text-blue-700 hover:underline">
                  Terms of Service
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
