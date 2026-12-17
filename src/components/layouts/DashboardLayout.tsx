import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  Archive,
  BarChart3,
  Bell,
  Building2,
  Check,
  ChevronsUpDown,
  Crown,
  FileCode2,
  FolderGit2,
  Globe,
  Globe2,
  HardDrive,
  LayoutDashboard,
  LifeBuoy,
  LogOut,
  Megaphone,
  Menu,
  MessageSquarePlus,
  PlayCircle,
  Plus,
  Receipt,
  Rocket,
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  UserCircle,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { apiRequest } from '../../services/api.ts';
import type { GlobalAnnouncementRecord, NotificationRecord } from '../../types/index.ts';
import { PWAInstallButton } from '../common/PWAInstallButton.tsx';

interface DashboardLayoutProps {
  breadcrumbs: Array<{ label: string; to?: string }>;
  action?: React.ReactNode;
  children: React.ReactNode;
}

export function DashboardLayout({ breadcrumbs, action, children }: DashboardLayoutProps) {
  const {
    profile,
    organization,
    clientRecord,
    workspaces,
    isPlatformAdmin,
    isAdminOrStaff,
    isAdmin,
    switchWorkspace,
    createWorkspace,
    logout,
  } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [showCreateWorkspace, setShowCreateWorkspace] = useState(false);
  const [newWsName, setNewWsName] = useState('');
  const [newWsCountry, setNewWsCountry] = useState('KE');
  const [newWsCurrency, setNewWsCurrency] = useState('KES');
  const [newWsTimezone, setNewWsTimezone] = useState('Africa/Nairobi');
  const [creatingWs, setCreatingWs] = useState(false);
  const [wsError, setWsError] = useState<string | null>(null);
  const [announcements, setAnnouncements] = useState<GlobalAnnouncementRecord[]>([]);
  const [dismissedAnnouncements, setDismissedAnnouncements] = useState<string[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifOpen, setNotifOpen] = useState(false);
  const [verifyDismissed, setVerifyDismissed] = useState(false);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyFeedback, setVerifyFeedback] = useState<string | null>(null);

  const handleSendVerificationBanner = async () => {
    setVerifyBusy(true);
    setVerifyFeedback(null);
    try {
      const res = await apiRequest<{ sent?: boolean; alreadyVerified?: boolean; message?: string }>(
        '/api/auth/resend-verification',
        { method: 'POST' }
      );
      setVerifyFeedback(res.message || 'Verification email sent.');
    } catch (err) {
      setVerifyFeedback(err instanceof Error ? err.message : 'Could not send verification email.');
    } finally {
      setVerifyBusy(false);
    }
  };

  const loadNotifications = async () => {
    try {
      const data = await apiRequest<{
        notifications: NotificationRecord[];
        unreadCount: number;
      }>('/api/notifications');
      setNotifications(data.notifications || []);
      setUnreadCount(data.unreadCount || 0);
    } catch {
      // Ignore notification fetch failure so shell stays responsive
    }
  };

  useEffect(() => {
    let active = true;
    apiRequest<GlobalAnnouncementRecord[]>('/api/announcements/active')
      .then((rows) => {
        if (active) setAnnouncements(rows);
      })
      .catch(() => {});

    const refreshNotifications = () => {
      apiRequest<{ notifications: NotificationRecord[]; unreadCount: number }>('/api/notifications')
        .then((data) => {
          if (active) {
            setNotifications(data.notifications || []);
            setUnreadCount(data.unreadCount || 0);
          }
        })
        .catch(() => {});
    };

    refreshNotifications();
    const timer = window.setInterval(refreshNotifications, 30_000);
    const handleFocus = () => {
      if (document.visibilityState === 'visible') {
        refreshNotifications();
      }
    };
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleFocus);

    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleFocus);
    };
  }, [organization?.id]);

  const handleMarkNotificationRead = async (item: NotificationRecord) => {
    if (!item.isRead) {
      setNotifications((prev) =>
        prev.map((n) => (n.id === item.id ? { ...n, isRead: true } : n))
      );
      setUnreadCount((c) => Math.max(0, c - 1));
      apiRequest(`/api/notifications/${item.id}/read`, { method: 'POST' }).catch(() => {});
    }
    setNotifOpen(false);
    if (item.linkPath) {
      navigate(item.linkPath);
    }
  };

  const handleMarkAllRead = async () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    setUnreadCount(0);
    try {
      await apiRequest('/api/notifications/read-all', { method: 'POST' });
    } catch {
      await loadNotifications();
    }
  };

  const brandName = organization?.name || 'WebManager Pro';
  const accentColor = organization?.accentColor || '#1D4ED8';
  const activeWsSummary = workspaces.find((w) => w.id === organization?.id);

  const adminNav = [
    { label: 'Overview', to: '/dashboard', icon: LayoutDashboard, exact: true },
    { label: 'Clients', to: '/dashboard/clients', icon: Users },
    { label: 'Websites', to: '/dashboard/websites', icon: Globe },
    { label: 'Domains', to: '/dashboard/domains', icon: Globe2 },
    { label: 'Hosting', to: '/dashboard/hosting', icon: HardDrive },
    { label: 'Servers', to: '/dashboard/servers', icon: Server },
    { label: 'Deployments', to: '/dashboard/deployments', icon: Rocket },
    { label: 'Backups', to: '/dashboard/backups', icon: Archive },
    { label: 'Monitoring', to: '/dashboard/monitoring', icon: Activity },
    { label: 'Auto-Heal & Fixes', to: '/dashboard/diagnostics', icon: Wrench },
    { label: 'Change Requests', to: '/dashboard/requests', icon: MessageSquarePlus },
    { label: 'Tickets', to: '/dashboard/tickets', icon: LifeBuoy },
    { label: 'Billing & Plans', to: '/dashboard/billing', icon: Receipt },
    { label: 'Reports', to: '/dashboard/reports', icon: BarChart3 },
    ...(isAdmin ? [{ label: 'Staff & Roles', to: '/dashboard/staff', icon: ShieldCheck }] : []),
    ...(isAdmin ? [{ label: 'Security & Blocks', to: '/dashboard/security', icon: ShieldAlert }] : []),
    { label: 'Activity Logs', to: '/dashboard/activity', icon: Activity },
    { label: 'Video Tutorial', to: '/dashboard/tutorial', icon: PlayCircle },
    { label: 'Settings & Branding', to: '/dashboard/settings', icon: Settings },
  ];

  const clientNav = [
    { label: 'My Websites', shortLabel: 'Websites', to: '/portal', icon: Globe, exact: true },
    { label: 'Request Changes', shortLabel: 'Requests', to: '/portal/requests', icon: MessageSquarePlus },
    { label: 'Support Tickets', shortLabel: 'Tickets', to: '/portal/tickets', icon: LifeBuoy },
    { label: 'Invoices & Billing', shortLabel: 'Billing', to: '/portal/billing', icon: Receipt },
    { label: 'Update History', shortLabel: 'Updates', to: '/portal/activity', icon: Activity },
    { label: 'Video Tutorial', shortLabel: 'Tutorial', to: '/portal/tutorial', icon: PlayCircle },
    { label: 'Account & Help', shortLabel: 'Help', to: '/portal/account', icon: UserCircle },
  ];

  const navItems = isAdminOrStaff ? adminNav : clientNav;

  const isActivePath = (item: { to: string; exact?: boolean }) => {
    if (item.exact) return location.pathname === item.to;
    return location.pathname === item.to || location.pathname.startsWith(`${item.to}/`);
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const handleSwitchWorkspace = async (orgId: string) => {
    setSwitcherOpen(false);
    if (orgId === organization?.id) return;
    try {
      await switchWorkspace(orgId);
      navigate('/dashboard');
    } catch (err) {
      console.error('Failed to switch workspace:', err);
    }
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newWsName.trim()) return;
    setCreatingWs(true);
    setWsError(null);
    try {
      await createWorkspace({
        name: newWsName.trim(),
        country: newWsCountry,
        currency: newWsCurrency,
        timezone: newWsTimezone,
      });
      setShowCreateWorkspace(false);
      setSwitcherOpen(false);
      setNewWsName('');
      navigate('/dashboard');
    } catch (err) {
      setWsError(err instanceof Error ? err.message : 'Unable to create workspace.');
    } finally {
      setCreatingWs(false);
    }
  };

  const visibleAnnouncements = announcements.filter(
    (a) => !dismissedAnnouncements.includes(a.id)
  );

  const sidebarContent = (
    <div className="flex flex-col h-full bg-slate-50 border-r border-slate-200 w-64">
      <div className="p-3 border-b border-slate-200 relative shrink-0">
        <button
          type="button"
          onClick={() => setSwitcherOpen((v) => !v)}
          className="w-full px-2.5 py-2 rounded-lg bg-white border border-slate-200 hover:border-slate-300 flex items-center justify-between gap-2 text-left transition-colors"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {organization?.brandLogoUrl ? (
              <img
                src={organization.brandLogoUrl}
                alt={brandName}
                referrerPolicy="no-referrer"
                className="w-7 h-7 rounded object-contain bg-white border border-slate-200 shrink-0"
              />
            ) : (
              <div
                className="w-7 h-7 rounded flex items-center justify-center text-white text-xs font-bold shrink-0"
                style={{ backgroundColor: accentColor }}
              >
                {brandName.slice(0, 2).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <p className="text-xs font-bold text-slate-900 truncate">{brandName}</p>
              <p className="text-[11px] text-slate-500 font-mono truncate">
                {activeWsSummary?.planName || 'Free'} · {organization?.currency || 'KES'}
              </p>
            </div>
          </div>
          <ChevronsUpDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        </button>

        {switcherOpen && (
          <div className="absolute left-3 right-3 top-16 z-40 bg-white border border-slate-200 rounded-lg shadow-md p-1.5 space-y-1">
            <p className="px-2 py-1 text-[11px] font-semibold text-slate-500">
              Your Workspaces ({workspaces.length})
            </p>
            <div className="max-h-52 overflow-y-auto space-y-0.5">
              {workspaces.map((ws) => {
                const isCurrent = ws.id === organization?.id;
                return (
                  <button
                    key={ws.id}
                    type="button"
                    onClick={() => handleSwitchWorkspace(ws.id)}
                    className={`w-full px-2 py-1.5 rounded-md text-left flex items-center justify-between gap-2 text-xs ${
                      isCurrent ? 'bg-slate-100 text-slate-900 font-semibold' : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="truncate">{ws.name}</p>
                      <p className="text-[10px] text-slate-500 font-mono">
                        {ws.planName} · {ws.role.replace('_', ' ')}
                      </p>
                    </div>
                    {isCurrent && <Check className="w-3.5 h-3.5 text-blue-700 shrink-0" />}
                  </button>
                );
              })}
            </div>
            <div className="pt-1 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  setSwitcherOpen(false);
                  setShowCreateWorkspace(true);
                }}
                className="w-full px-2 py-1.5 rounded-md text-xs font-semibold text-blue-700 hover:bg-blue-50 flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>New Workspace</span>
              </button>
            </div>
          </div>
        )}
      </div>

      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Workspace navigation">
        {isPlatformAdmin && (
          <div className="pb-3 mb-3 border-b border-slate-200">
            <Link
              to="/platform"
              onClick={() => setSidebarOpen(false)}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap ${
                location.pathname.startsWith('/platform')
                  ? 'bg-slate-900 text-white'
                  : 'bg-blue-50 text-blue-800 border border-blue-200 hover:bg-blue-100'
              }`}
            >
              <Crown className="w-4 h-4 shrink-0" />
              <span className="truncate">Platform Super Admin</span>
            </Link>
          </div>
        )}

        {navItems.map((item) => {
          const Icon = item.icon;
          const active = isActivePath(item);
          return (
            <Link
              key={item.to}
              to={item.to}
              onClick={() => setSidebarOpen(false)}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                active
                  ? 'bg-white text-slate-900 border border-slate-200 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/80 border border-transparent'
              }`}
            >
              <Icon
                className="w-4 h-4 shrink-0"
                style={active ? { color: accentColor } : undefined}
              />
              <span className="truncate">{item.label}</span>
            </Link>
          );
        })}

        {isAdminOrStaff && (
          <div className="pt-4 mt-4 border-t border-slate-200 space-y-1">
            <p className="px-3 py-1 text-xs font-medium text-slate-500">Workspace Shortcuts</p>
            <Link
              to="/dashboard/websites"
              onClick={() => setSidebarOpen(false)}
              className="flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-slate-600 hover:text-slate-900 hover:bg-slate-100/80"
            >
              <FileCode2 className="w-4 h-4 shrink-0" />
              <span className="truncate">Source Editor</span>
            </Link>
            <Link
              to="/dashboard/settings"
              onClick={() => setSidebarOpen(false)}
              className="flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-slate-600 hover:text-slate-900 hover:bg-slate-100/80"
            >
              <FolderGit2 className="w-4 h-4 shrink-0" />
              <span className="truncate">GitHub Integration</span>
            </Link>
          </div>
        )}
      </nav>

      <div className="p-4 border-t border-slate-200 bg-white space-y-3 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-semibold text-slate-900 truncate">{profile?.fullName}</p>
            {isPlatformAdmin && (
              <span className="text-[10px] font-mono font-semibold uppercase px-1.5 py-0.5 rounded bg-slate-900 text-white shrink-0">
                Owner
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 truncate">
            {profile?.email} · {profile?.role.replace('_', ' ')}
          </p>
        </div>
        <div className="flex items-center justify-between gap-2">
          <Link
            to="/"
            className="text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
          >
            Public Site
          </Link>
          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:text-red-700 hover:bg-red-50 rounded-md transition-colors whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign out</span>
          </button>
        </div>
        <div className="pt-1">
          <PWAInstallButton compact />
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-white text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block shrink-0">{sidebarContent}</aside>

      {/* Mobile Sidebar Overlay */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="relative z-10 flex h-full">
            {sidebarContent}
            <button
              type="button"
              aria-label="Close sidebar"
              onClick={() => setSidebarOpen(false)}
              className="m-3 w-10 h-10 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-slate-700 shadow-sm"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div
            className="fixed inset-0 bg-slate-900/30"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="px-4 sm:px-6 py-2.5 sm:py-0 sm:h-16 border-b border-slate-200 bg-white flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0 w-full sm:w-auto">
            <button
              type="button"
              aria-label="Open menu"
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm min-w-0 flex-1 overflow-hidden">
              {breadcrumbs.map((crumb, idx) => (
                <React.Fragment key={`${crumb.label}-${idx}`}>
                  {idx > 0 && <span className="text-slate-300 shrink-0">/</span>}
                  {crumb.to ? (
                    <Link
                      to={crumb.to}
                      className="text-slate-500 hover:text-slate-900 font-medium truncate"
                    >
                      {crumb.label}
                    </Link>
                  ) : (
                    <span className="text-slate-900 font-semibold truncate">{crumb.label}</span>
                  )}
                </React.Fragment>
              ))}
            </nav>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
            <div className="relative">
              <button
                type="button"
                aria-label="Open notifications"
                aria-expanded={notifOpen}
                onClick={() => {
                  const next = !notifOpen;
                  setNotifOpen(next);
                  if (next) loadNotifications();
                }}
                className={`relative inline-flex items-center justify-center w-9 h-9 rounded-lg border transition-colors ${
                  notifOpen
                    ? 'border-blue-600 bg-blue-50 text-blue-700 ring-2 ring-blue-600/20'
                    : 'border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                }`}
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-blue-700 text-white text-[10px] font-bold flex items-center justify-center shadow-sm">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40 bg-slate-900/35 backdrop-blur-[1px] sm:bg-transparent sm:backdrop-blur-none"
                    onClick={() => setNotifOpen(false)}
                    aria-hidden="true"
                  />
                  <div
                    role="dialog"
                    aria-label="Notifications"
                    className="fixed inset-x-3 top-20 sm:inset-x-auto sm:top-auto sm:absolute sm:right-0 sm:mt-2 sm:w-96 z-50 bg-white border border-slate-200 rounded-xl shadow-2xl ring-1 ring-slate-900/5 overflow-hidden"
                  >
                    <div className="px-4 py-3 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-blue-100 text-blue-700">
                          <Bell className="w-3.5 h-3.5" />
                        </span>
                        <div>
                          <p className="text-xs font-bold text-slate-900">Live Notifications</p>
                          <p className="text-[11px] text-slate-500">
                            {unreadCount > 0 ? `${unreadCount} unread updates` : 'All caught up'}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {unreadCount > 0 && (
                          <button
                            type="button"
                            onClick={handleMarkAllRead}
                            className="text-xs font-semibold text-blue-700 hover:text-blue-900"
                          >
                            Mark all read
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label="Close notifications"
                          onClick={() => setNotifOpen(false)}
                          className="sm:hidden p-1 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-200/70"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                    <div className="max-h-[65vh] sm:max-h-80 overflow-y-auto divide-y divide-slate-100">
                      {notifications.length === 0 ? (
                        <div className="px-4 py-8 text-center text-xs text-slate-500">
                          No notifications yet for this workspace.
                        </div>
                      ) : (
                        notifications.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => handleMarkNotificationRead(item)}
                            className={`w-full px-4 py-3 text-left hover:bg-slate-50 transition-colors flex items-start gap-2.5 ${
                              item.isRead ? 'bg-white' : 'bg-blue-50/60'
                            }`}
                          >
                            <span
                              className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${
                                item.severity === 'critical'
                                  ? 'bg-red-600'
                                  : item.severity === 'warning'
                                    ? 'bg-amber-500'
                                    : item.severity === 'success'
                                      ? 'bg-emerald-600'
                                      : item.isRead
                                        ? 'bg-slate-300'
                                        : 'bg-blue-600'
                              }`}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <p className="text-xs font-semibold text-slate-900 truncate">
                                  {item.title}
                                </p>
                                <span className="text-[10px] font-mono text-slate-400 shrink-0">
                                  {new Date(item.createdAt).toLocaleDateString()}
                                </span>
                              </div>
                              <p className="text-xs text-slate-600 mt-0.5 line-clamp-2">
                                {item.message}
                              </p>
                            </div>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
            {action}
          </div>
        </header>

        <main
          className={`flex-1 bg-slate-50/50 p-4 sm:p-6 lg:p-8 overflow-y-auto ${
            !isAdminOrStaff ? 'pb-24 lg:pb-8' : ''
          }`}
        >
          <div className="max-w-7xl mx-auto space-y-4">
            {organization?.status === 'suspended' && (
              <div className="p-4 rounded-xl border border-red-200 bg-red-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-red-900">
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">Workspace Access Suspended</p>
                    <p className="mt-0.5">
                      {organization.suspensionReason ||
                        'This workspace is suspended pending subscription payment.'}
                    </p>
                  </div>
                </div>
                {isAdminOrStaff && (
                  <Link
                    to="/dashboard/billing?tab=plan"
                    className="inline-flex items-center justify-center px-3.5 py-2 text-xs font-semibold text-white bg-red-700 rounded-lg hover:bg-red-800 whitespace-nowrap shrink-0"
                  >
                    Renew via Paystack
                  </Link>
                )}
              </div>
            )}
            {!isAdminOrStaff && clientRecord?.status === 'suspended' && (
              <div className="p-4 rounded-xl border border-red-200 bg-red-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-red-900">
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">Account &amp; Hosted Websites Paused (Overdue Invoice)</p>
                    <p className="mt-0.5">
                      Your client account was automatically paused after an unpaid invoice exceeded
                      the 7-day grace period. Pay your balance with Paystack to restore access
                      immediately.
                    </p>
                  </div>
                </div>
                <Link
                  to="/portal/billing"
                  className="inline-flex items-center justify-center px-3.5 py-2 text-xs font-semibold text-white bg-red-700 rounded-lg hover:bg-red-800 whitespace-nowrap shrink-0"
                >
                  Pay Overdue Invoice
                </Link>
              </div>
            )}
            {profile && !profile.emailVerified && !verifyDismissed && (
              <div className="p-3.5 rounded-xl border border-amber-200 bg-amber-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-900">
                <div className="space-y-0.5 min-w-0">
                  <p className="font-semibold">Verify your email address ({profile.email})</p>
                  <p className="text-amber-800">
                    {verifyFeedback ||
                      'Confirm your email so you can receive password recovery links and critical account alerts.'}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={verifyBusy}
                    onClick={handleSendVerificationBanner}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-amber-800 rounded-lg hover:bg-amber-900 disabled:opacity-60 whitespace-nowrap"
                  >
                    {verifyBusy ? 'Sending...' : 'Send Verification Email'}
                  </button>
                  <button
                    type="button"
                    aria-label="Dismiss email verification reminder"
                    onClick={() => setVerifyDismissed(true)}
                    className="p-1 text-amber-700 hover:text-amber-900 rounded"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}
            {visibleAnnouncements.map((ann) => (
              <div
                key={ann.id}
                className={`p-3.5 rounded-lg border flex items-start justify-between gap-3 text-xs ${
                  ann.severity === 'critical'
                    ? 'bg-red-50 border-red-200 text-red-900'
                    : ann.severity === 'warning'
                      ? 'bg-amber-50 border-amber-200 text-amber-900'
                      : ann.severity === 'success'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-blue-50 border-blue-200 text-blue-900'
                }`}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <Megaphone className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">{ann.title}</p>
                    <p className="mt-0.5 opacity-90">{ann.message}</p>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="Dismiss announcement"
                  onClick={() => setDismissedAnnouncements((prev) => [...prev, ann.id])}
                  className="p-1 opacity-70 hover:opacity-100 shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
            {children}
          </div>
        </main>

        {/* Sticky Mobile Bottom Navigation for Clients */}
        {!isAdminOrStaff && (
          <nav
            aria-label="Client portal quick navigation"
            className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white border-t border-slate-200 grid grid-cols-6 h-16 shadow-[0_-2px_10px_rgba(15,23,42,0.06)]"
          >
            {clientNav.map((item) => {
              const Icon = item.icon;
              const active = isActivePath(item);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`flex flex-col items-center justify-center gap-1 px-1 text-[11px] font-medium transition-colors ${
                    active ? 'text-slate-900 font-semibold' : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  <Icon
                    className="w-4 h-4 shrink-0"
                    style={active ? { color: accentColor } : undefined}
                  />
                  <span className="truncate max-w-full">{item.shortLabel}</span>
                </Link>
              );
            })}
          </nav>
        )}
      </div>

      {/* Create Additional Workspace Modal */}
      {showCreateWorkspace && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Building2 className="w-4 h-4 text-blue-700" />
                <h2 className="text-base font-bold text-slate-900">Create New Workspace</h2>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setShowCreateWorkspace(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Each workspace maintains strictly isolated clients, websites, domains, staff, and invoices.
            </p>
            {wsError && (
              <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                {wsError}
              </div>
            )}
            <form onSubmit={handleCreateWorkspace} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Workspace / Agency Name
                </label>
                <input
                  type="text"
                  required
                  value={newWsName}
                  onChange={(e) => setNewWsName(e.target.value)}
                  placeholder="Acme Digital Studio"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Country</label>
                  <select
                    value={newWsCountry}
                    onChange={(e) => setNewWsCountry(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="KE">Kenya (KE)</option>
                    <option value="US">United States (US)</option>
                    <option value="NG">Nigeria (NG)</option>
                    <option value="GB">United Kingdom (GB)</option>
                    <option value="CA">Canada (CA)</option>
                    <option value="ZA">South Africa (ZA)</option>
                    <option value="DE">Germany (DE)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Currency</label>
                  <select
                    value={newWsCurrency}
                    onChange={(e) => setNewWsCurrency(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg bg-white"
                  >
                    {['KES', 'USD', 'NGN', 'GBP', 'EUR', 'CAD', 'ZAR'].map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Timezone</label>
                <input
                  type="text"
                  value={newWsTimezone}
                  onChange={(e) => setNewWsTimezone(e.target.value)}
                  placeholder="Africa/Nairobi or America/New_York"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateWorkspace(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingWs}
                  className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60"
                >
                  {creatingWs ? 'Creating…' : 'Create Workspace'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
