import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { PublicLayout } from '../../components/layouts/PublicLayout.tsx';
import { DashboardLayout } from '../../components/layouts/DashboardLayout.tsx';
import { VideoTutorialPlayer } from '../../components/tutorial/VideoTutorialPlayer.tsx';
import { useAuth } from '../../context/AuthContext.tsx';

export function TutorialPage() {
  const { authenticated, isAdminOrStaff } = useAuth();

  return (
    <PublicLayout>
      <section className="border-b border-slate-200 bg-white py-14">
        <div className="max-w-7xl mx-auto px-6 space-y-10">
          <div className="max-w-3xl space-y-3">
            <p className="text-sm font-semibold text-blue-700">12-Step Interactive Walkthrough · Low-Bandwidth Ready</p>
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 text-balance">
              Step-by-step guide to every tool in the updated WebManager Pro
            </h1>
            <p className="text-base text-slate-600 leading-relaxed">
              Walk through agency branding, Monaco editing, Database Connections, two-way GitHub Webhooks, Scheduled Backups, Site Guardian Self-Healing Recovery, Public Status Pages, KES Paystack billing, QR 2FA, and the Client Portal—adaptive for 2G/3G or offline viewing.
            </p>
          </div>

          <VideoTutorialPlayer
            mode={authenticated ? (isAdminOrStaff ? 'admin' : 'client') : 'public'}
          />
        </div>
      </section>

      <section className="py-14 bg-slate-900 text-white">
        <div className="max-w-7xl mx-auto px-6 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div className="space-y-1.5 max-w-2xl">
            <h2 className="text-2xl font-bold tracking-tight">
              Ready to run your agency in one unified workspace?
            </h2>
            <p className="text-sm text-slate-300">
              Start on the free plan in Kenyan Shillings (KES) and scale to unlimited client portals anytime.
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <Link
              to={authenticated ? (isAdminOrStaff ? '/dashboard' : '/portal') : '/register'}
              className="inline-flex items-center gap-2 px-5 py-3 text-sm font-semibold text-slate-900 bg-white rounded-lg hover:bg-slate-100 whitespace-nowrap"
            >
              <span>{authenticated ? 'Open Console' : 'Create Agency Workspace'}</span>
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </div>
      </section>
    </PublicLayout>
  );
}

export function WorkspaceTutorialPage() {
  const { isAdminOrStaff, organization } = useAuth();

  return (
    <DashboardLayout
      breadcrumbs={[
        {
          label: isAdminOrStaff ? 'Workspace Console' : 'Client Portal',
          to: isAdminOrStaff ? '/dashboard' : '/portal',
        },
        { label: 'Video Tutorial' },
      ]}
    >
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Platform Video Tutorial (12 Steps · Offline-Ready)
          </h1>
          <p className="text-sm text-slate-600">
            Complete guided walkthrough covering Website Databases, GitHub Webhooks, Site Guardian Self-Healing, KES Paystack billing, QR 2FA, and Client Portal operations—optimized for weak or offline networks.
          </p>
        </div>

        <VideoTutorialPlayer
          mode={isAdminOrStaff ? 'admin' : 'client'}
          brandName={organization?.name || 'WebManager Pro'}
        />
      </div>
    </DashboardLayout>
  );
}
