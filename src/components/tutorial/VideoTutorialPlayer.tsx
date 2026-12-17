import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowUpRight,
  Captions,
  CheckCircle2,
  Database,
  Download,
  FileDown,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import { useOnlineStatus } from '../../hooks/useOnlineStatus.ts';

export type TutorialTrack = 'all' | 'agency' | 'client';
export type PlaybackQualityMode = 'auto' | 'hd' | 'lite' | 'slide';
export type ResolvedPlaybackMode = 'hd' | 'lite' | 'slide';

export type TutorialSceneType =
  | 'settings'
  | 'overview'
  | 'clients'
  | 'editor'
  | 'databases'
  | 'publishing'
  | 'infrastructure'
  | 'monitoring'
  | 'guardian'
  | 'requests'
  | 'billing'
  | 'security_portal';

export interface TutorialChapter {
  id: string;
  number: string;
  title: string;
  subtitle: string;
  audience:
    | 'Agency Setup'
    | 'Agency Ops'
    | 'Data & Security'
    | 'Site Protection'
    | 'Client & Ops'
    | 'Shared Billing'
    | 'Client Portal';
  trackTags: TutorialTrack[];
  durationSec: number;
  narration: string;
  captions: string[];
  bullets: string[];
  slideRows: Array<{ label: string; value: string; accent?: 'blue' | 'green' | 'amber' | 'slate' }>;
  adminPath: string;
  clientPath: string;
  publicPath: string;
  actionLabel: string;
  sceneType: TutorialSceneType;
}

export const TUTORIAL_CHAPTERS: TutorialChapter[] = [
  {
    id: 'settings',
    number: '01',
    title: 'Settings, Branding & Workspaces',
    subtitle: 'Configure Kenya Shillings (KES), Africa/Nairobi timezone, logo, and isolated workspaces.',
    audience: 'Agency Setup',
    trackTags: ['all', 'agency'],
    durationSec: 15,
    narration:
      'Step one: start in Settings and Branding. Set your agency name, upload your white-label logo, choose an accent color, and confirm Kenya, KES currency, and Africa Nairobi timezone. Create or switch isolated agency workspaces anytime from the sidebar.',
    captions: [
      '01. Configure agency name, logo, accent color, Kenya (KE), and Kenyan Shillings (KES).',
      'Switch or create separate row-isolated workspaces anytime from the top-left switcher.',
    ],
    bullets: [
      'Defaults to Kenya (KE), Kenyan Shillings (KES / Ksh), and Africa/Nairobi.',
      'Client portals, public status pages, and Ksh invoices inherit your brand identity.',
      'Row-level organization isolation keeps every workspace strictly separated.',
    ],
    slideRows: [
      { label: 'Agency Profile', value: 'White-label Name · Custom Logo · Accent Hex', accent: 'blue' },
      { label: 'Regional Defaults', value: 'Kenya (KE) · KES (Ksh) · Africa/Nairobi', accent: 'green' },
      { label: 'Multi-Workspace', value: 'Instant switcher with strict org isolation', accent: 'slate' },
    ],
    adminPath: '/dashboard/settings',
    clientPath: '/portal/account',
    publicPath: '/register',
    actionLabel: 'Open Settings & Branding',
    sceneType: 'settings',
  },
  {
    id: 'overview',
    number: '02',
    title: 'Overview Command Center & Checklist',
    subtitle: 'Monitor active websites, receivables in KES, requests, and run one-click health sweeps.',
    audience: 'Agency Ops',
    trackTags: ['all', 'agency'],
    durationSec: 15,
    narration:
      'Step two: the Overview dashboard summarizes your live portfolio. Track client counts, healthy websites, open change requests, tickets, and KES receivables, follow the 4-step launch checklist, or trigger a portfolio-wide health sweep in one click.',
    captions: [
      '02. Review active clients, healthy sites, open tickets, and KES receivables at a glance.',
      'Launch a portfolio-wide Health Check or export CSV summaries immediately.',
    ],
    bullets: [
      'Real-time counters for published websites, pending invoices, and active alerts.',
      'Built-in 4-step onboarding checklist verifies setup progress across your team.',
      'One-click Health Check tests live endpoints and records response latency.',
    ],
    slideRows: [
      { label: 'Live KPIs', value: '18 Clients · 34 Sites · Ksh 245,000 Receivables', accent: 'blue' },
      { label: 'Health Sweep', value: '34 / 34 endpoints HTTP 200 OK (avg 142ms)', accent: 'green' },
      { label: 'Quick Exports', value: 'CSV & JSON portfolio summaries ready anytime', accent: 'slate' },
    ],
    adminPath: '/dashboard',
    clientPath: '/portal',
    publicPath: '/features',
    actionLabel: 'Open Overview',
    sceneType: 'overview',
  },
  {
    id: 'clients',
    number: '03',
    title: 'Clients, Retainers & Collaborators',
    subtitle: 'Add clients with KES retainers, send 7-day invite links, and scope site collaborators.',
    audience: 'Agency Setup',
    trackTags: ['all', 'agency'],
    durationSec: 15,
    narration:
      'Step three: onboard customers inside Clients. Add monthly KES retainer plans, attach websites, and generate single-use invite links. You can also invite scoped website collaborators inside each site’s Access tab without exposing unrelated clients.',
    captions: [
      '03. Add clients with monthly Ksh retainers and send private 7-day portal invite links.',
      'Grant scoped per-website collaborator access without exposing other agency accounts.',
    ],
    bullets: [
      'Every client login is strictly scoped by Organization ID and Client ID.',
      'Share one-click invite links via email or copy link—no plaintext passwords.',
      'Website Collaborators tab adds external editors to individual projects safely.',
    ],
    slideRows: [
      { label: 'Client Retainers', value: 'Pestokil Kenya · Ksh 15,000/mo · Active Portal', accent: 'green' },
      { label: 'Onboarding Links', value: '7-day signed invite tokens with zero password sharing', accent: 'blue' },
      { label: 'Site Access', value: 'Granular per-website collaborator permissions', accent: 'slate' },
    ],
    adminPath: '/dashboard/clients',
    clientPath: '/portal',
    publicPath: '/register',
    actionLabel: 'Open Clients',
    sceneType: 'clients',
  },
  {
    id: 'editor',
    number: '04',
    title: 'Websites: Editor, ZIP/URL Import & Secrets',
    subtitle: 'Import live URLs or ZIP bundles, edit in Monaco, encrypt secrets, and preview frames.',
    audience: 'Agency Ops',
    trackTags: ['all', 'agency'],
    durationSec: 16,
    narration:
      'Step four: open any website workspace to build and edit. Upload ZIP builds or import any live URL to fetch HTML, CSS, JavaScript, fonts, and images cleanly. Edit inside Monaco Editor, store API credentials inside the AES-256 Secrets Vault, and test responsive Desktop and Mobile Live Preview.',
    captions: [
      '04. Upload ZIPs, import live URLs cleanly, and edit multi-file projects in Monaco.',
      'Store API keys in the AES-256-GCM Secrets Vault with desktop/mobile Live Preview.',
    ],
    bullets: [
      'Live URL importer automatically pulls stylesheets, scripts, fonts, and media assets.',
      'AES-256-GCM Secret Vault masks sensitive credentials from non-admin staff.',
      'Draft changes stay safely isolated from live production until published.',
    ],
    slideRows: [
      { label: 'Monaco Workspace', value: 'index.html · styles.css · app.ts · multi-file tabs', accent: 'blue' },
      { label: 'URL & ZIP Importer', value: 'Auto-fetches assets with clean path rewriting', accent: 'green' },
      { label: 'Secrets Vault', value: 'AES-256-GCM encrypted env vars masked by role', accent: 'amber' },
    ],
    adminPath: '/dashboard/websites',
    clientPath: '/portal',
    publicPath: '/features',
    actionLabel: 'Open Websites',
    sceneType: 'editor',
  },
  {
    id: 'databases',
    number: '05',
    title: 'Database Connections & Secret Sync',
    subtitle: 'Connect Supabase, Firebase, PostgreSQL, MySQL, MongoDB, Turso, or Upstash Redis.',
    audience: 'Data & Security',
    trackTags: ['all', 'agency'],
    durationSec: 16,
    narration:
      'Step five: open the Databases tab inside any website to manage external data backends. Connect Supabase, Firebase, PostgreSQL, MySQL, MongoDB, Turso, or Upstash Redis, run live connection latency tests, and automatically sync mapped environment variables directly into the website’s encrypted Secrets Vault.',
    captions: [
      '05. Connect Supabase, Firebase, PostgreSQL, MySQL, MongoDB, Turso, or Upstash Redis.',
      'Test live connection latency and auto-sync database credentials into Secrets Vault.',
    ],
    bullets: [
      'Supports 7 major database engines with per-environment staging/production routing.',
      'One-click Connection Test verifies TLS reachability and measures latency in ms.',
      'Synced keys stay AES-256 encrypted and masked across developer sessions.',
    ],
    slideRows: [
      { label: 'Supabase (Production)', value: 'Connected · 42ms latency · Keys synced to Vault', accent: 'green' },
      { label: 'PostgreSQL / Neon', value: 'TLS Verified · 38ms · DATABASE_URL mapped', accent: 'blue' },
      { label: 'Firebase / Upstash', value: 'Staging link healthy · Encrypted env injection', accent: 'slate' },
    ],
    adminPath: '/dashboard/websites',
    clientPath: '/portal',
    publicPath: '/features',
    actionLabel: 'Inspect Website Databases',
    sceneType: 'databases',
  },
  {
    id: 'publishing',
    number: '06',
    title: 'GitHub Webhooks & Edge Publishing',
    subtitle: 'Two-way GitHub OAuth sync, incoming push webhooks, and instant edge rollouts.',
    audience: 'Agency Ops',
    trackTags: ['all', 'agency'],
    durationSec: 16,
    narration:
      'Step six: link repositories in the GitHub tab via OAuth. Pull code or commit verified Monaco edits directly, or enable the Incoming Auto-Pull Webhook so git pushes automatically update your workspace. Open Publishing to deploy to WebManager Edge, Vercel, Netlify, or GitHub Pages—with immutable rollback snapshots.',
    captions: [
      '06. Enable GitHub OAuth and Incoming Auto-Pull Webhooks for automatic repo sync.',
      'Deploy to WebManager Hosting, Vercel, Netlify, or GitHub Pages with snapshot rollback.',
    ],
    bullets: [
      'Incoming signed GitHub webhook auto-pulls repository pushes cleanly.',
      'Pre-publish safety verification validates HTML integrity before serving live.',
      'Every publish creates an immutable versioned snapshot for instant rollback.',
    ],
    slideRows: [
      { label: 'Two-Way GitHub Sync', value: 'OAuth commits + Incoming Webhook Auto-Pull active', accent: 'blue' },
      { label: 'Multi-Target Deploy', value: 'WebManager Edge · Vercel · Netlify · GitHub Pages', accent: 'green' },
      { label: 'Snapshot History', value: 'Immutable production versions with 1-click rollback', accent: 'slate' },
    ],
    adminPath: '/dashboard/deployments',
    clientPath: '/portal',
    publicPath: '/features',
    actionLabel: 'View Deployments',
    sceneType: 'publishing',
  },
  {
    id: 'infrastructure',
    number: '07',
    title: 'Domains, Hosting, Servers & Backups',
    subtitle: 'Verify CNAME DNS records, assign KES plans, and schedule automated backups.',
    audience: 'Agency Ops',
    trackTags: ['all', 'agency'],
    durationSec: 16,
    narration:
      'Step seven: manage hosting infrastructure across Domains, Hosting, Servers, and Backups. Add custom domains like client.co.ke with automated CNAME verification, assign monthly or annual KES hosting packages, monitor server resources, and schedule automatic daily or weekly SHA-256 verified backups.',
    captions: [
      '07. Verify custom CNAME domains, assign KES hosting plans, and inspect server health.',
      'Configure automated Daily or Weekly offsite backups with retention and ZIP downloads.',
    ],
    bullets: [
      'Automated DNS checks confirm CNAME propagation for every client domain.',
      'Scheduled daily/weekly backups run unattended with retention cleanup & checksums.',
      'Export full ZIP archives or trigger 1-click restore from any verified backup.',
    ],
    slideRows: [
      { label: 'Custom CNAME Domain', value: 'pestokil.co.ke · DNS Verified · Auto-SSL Active', accent: 'green' },
      { label: 'Hosting & Servers', value: 'Ksh 2,500/mo plan · 24% CPU · 99.98% uptime', accent: 'blue' },
      { label: 'Scheduled Backups', value: 'Daily 02:00 EAT · 14-day retention · SHA-256 ok', accent: 'green' },
    ],
    adminPath: '/dashboard/backups',
    clientPath: '/portal',
    publicPath: '/features',
    actionLabel: 'Open Backups & Infra',
    sceneType: 'infrastructure',
  },
  {
    id: 'monitoring',
    number: '08',
    title: 'Monitoring, Auto-Heal & Status Pages',
    subtitle: '24/7 HTTP & SSL monitoring, automated asset repair, and public /status pages.',
    audience: 'Agency Ops',
    trackTags: ['all', 'agency'],
    durationSec: 16,
    narration:
      'Step eight: Monitoring and Auto-Heal run continuously in the background. Track HTTP availability, response latency, and SSL expiry dates, let Auto-Heal repair broken asset paths or runtime preview faults automatically, and share white-label public status pages at slash status slash your agency slug.',
    captions: [
      '08. Continuous HTTP latency and SSL checks alert you before certificates expire.',
      'Auto-Heal patches broken paths while public /status pages keep clients informed.',
    ],
    bullets: [
      'Scheduled checks measure HTTP response time and SSL days remaining.',
      'Auto-Heal diagnostics repair broken asset paths and log exact diffs cleanly.',
      'Branded white-label Status Page (/status/:slug) shares live service transparency.',
    ],
    slideRows: [
      { label: 'Uptime & SSL Sweep', value: 'HTTP 200 (118ms) · SSL valid 84 days remaining', accent: 'green' },
      { label: 'Auto-Heal Engine', value: 'Detected broken asset path -> Patched automatically', accent: 'blue' },
      { label: 'Public Status Page', value: '/status/your-agency · White-labeled incident view', accent: 'slate' },
    ],
    adminPath: '/dashboard/monitoring',
    clientPath: '/portal',
    publicPath: '/features',
    actionLabel: 'Open Monitoring & Auto-Heal',
    sceneType: 'monitoring',
  },
  {
    id: 'guardian',
    number: '09',
    title: 'Site Guardian & Self-Healing Recovery',
    subtitle: 'Block malware, prevent broken deploys, quarantine threats, and auto-restore clean baselines.',
    audience: 'Site Protection',
    trackTags: ['all', 'agency'],
    durationSec: 18,
    narration:
      'Step nine: Site Guardian protects every hosted website automatically. It scans file uploads, Monaco edits, URL imports, and GitHub webhook pulls to block malicious scripts or broken markup before going live. Lock a SHA-256 Verified Normal Baseline so if any live site is broken, defaced, or stolen, Site Guardian restores its clean normal state automatically.',
    captions: [
      '09. Gatekeeper blocks malware, XSS payloads, and broken HTML across uploads & webhooks.',
      'If a site breaks or files are stolen, Self-Healing Recovery restores the Verified Baseline automatically.',
    ],
    bullets: [
      'Real-time malware & syntax gatekeeper blocks threats on upload, edit, URL import, and push.',
      'Pre-publish blocker & post-publish verifier roll back broken deploys within seconds.',
      'Multi-source recovery: Verified Baseline -> Clean Snapshot -> Offsite Backup Vault.',
    ],
    slideRows: [
      { label: 'Upload & Commit Gate', value: 'Malicious eval() / XSS payload blocked pre-save', accent: 'amber' },
      { label: 'Verified Normal Baseline', value: 'SHA-256 locked · Auto-Restore ON for tamper/loss', accent: 'green' },
      { label: 'Self-Healing Recovery', value: 'Broken or stolen site restored cleanly in < 2s', accent: 'blue' },
    ],
    adminPath: '/dashboard/security',
    clientPath: '/portal',
    publicPath: '/features',
    actionLabel: 'Open Site Guardian & Security',
    sceneType: 'guardian',
  },
  {
    id: 'requests',
    number: '10',
    title: 'Change Requests, Tickets & Alerts',
    subtitle: 'Replace messy WhatsApp chats with tracked client queues and instant notifications.',
    audience: 'Client & Ops',
    trackTags: ['all', 'agency', 'client'],
    durationSec: 15,
    narration:
      'Step ten: replace scattered WhatsApp or email threads with structured Change Requests and Support Tickets. Clients submit prioritized updates tied directly to their website, your engineers transition tasks from Pending to Completed, and live notifications alert both desktop and mobile users.',
    captions: [
      '10. Clients submit scoped Change Requests and Support Tickets inside their portal.',
      'Live notification bells alert agencies and clients on both mobile and desktop.',
    ],
    bullets: [
      'Clear workflow tracking: Pending -> In Progress -> Completed.',
      'Every request links straight to the client website and assigned operator.',
      'Live notification drawer highlights updates on both mobile and desktop views.',
    ],
    slideRows: [
      { label: 'Change Request #CR-109', value: 'Update Nairobi Phone · Status: Completed', accent: 'green' },
      { label: 'Support Ticket Queue', value: 'Linked to site & operator · Priority SLA tracking', accent: 'blue' },
      { label: 'Live Notifications', value: 'Instant bell alerts across desktop & mobile drawers', accent: 'slate' },
    ],
    adminPath: '/dashboard/requests',
    clientPath: '/portal/requests',
    publicPath: '/login',
    actionLabel: 'Open Requests & Tickets',
    sceneType: 'requests',
  },
  {
    id: 'billing',
    number: '11',
    title: 'KES Billing, Paystack & Reports',
    subtitle: 'Automated Ksh invoices, Paystack M-Pesa/card checkout, auto-suspend & reactivation.',
    audience: 'Shared Billing',
    trackTags: ['all', 'agency', 'client'],
    durationSec: 16,
    narration:
      'Step eleven: run recurring Kenyan Shilling billing through Paystack. Invoices are issued automatically with reminder schedules, and clients pay via M-Pesa or card in seconds. Overdue sites pause cleanly after the grace period and reactivate automatically the instant Paystack confirms payment.',
    captions: [
      '11. Issue automated Ksh invoices paid via Paystack (M-Pesa, card, or bank transfer).',
      'Sites auto-suspend after unpaid grace periods and auto-reactivate upon payment.',
    ],
    bullets: [
      'Recurring hourly billing engine generates KES invoices and reminders cleanly.',
      'Exclusive Paystack integration verifies payment webhooks before marking Paid.',
      'Reports dashboard tracks collected Ksh revenue, overdue aging, and growth.',
    ],
    slideRows: [
      { label: 'Invoice #INV-2026-041', value: 'Ksh 15,000.00 · Monthly Hosting + Retainer', accent: 'blue' },
      { label: 'Paystack Checkout', value: 'M-Pesa / Card verified -> Instant Paid receipt', accent: 'green' },
      { label: 'Lifecycle Automation', value: 'Auto-suspend overdue -> Auto-reactivate on pay', accent: 'amber' },
    ],
    adminPath: '/dashboard/billing',
    clientPath: '/portal/billing',
    publicPath: '/pricing',
    actionLabel: 'Open Billing & Reports',
    sceneType: 'billing',
  },
  {
    id: 'security_portal',
    number: '12',
    title: '2FA Security, Staff RBAC & Client Portal',
    subtitle: 'QR 2FA + recovery codes, active sessions, IP blocks, RBAC roles, and Client Portal.',
    audience: 'Client Portal',
    trackTags: ['all', 'agency', 'client'],
    durationSec: 16,
    narration:
      'Step twelve: protect every account with Authenticator App Two-Factor Authentication, single-use recovery codes, active session controls, and IP blocks. Assign granular Staff permissions, audit chronological Activity Logs, and deliver an uncluttered Client Portal featuring Websites, Requests, Invoices, Update History, and this low-data Video Tutorial.',
    captions: [
      '12. Enable QR 2FA + single-use recovery codes, revoke sessions, and manage IP blocks.',
      'Clients enjoy an isolated portal with M-Pesa Paystack billing and offline tutorial guides.',
    ],
    bullets: [
      'Authenticator QR 2FA with single-use backup recovery codes & session revocation.',
      'Staff & Roles governs code, billing, and secret vault visibility by role.',
      'Client Portal hides server complexity while offering full uptime & billing clarity.',
    ],
    slideRows: [
      { label: 'Account 2FA & Sessions', value: 'TOTP QR verified · 8 recovery codes · Revoke sessions', accent: 'green' },
      { label: 'Security & Staff RBAC', value: 'IP/Account blocks + granular Admin vs Staff roles', accent: 'blue' },
      { label: 'Isolated Client Portal', value: 'My Websites · Requests · Tickets · Invoices · Help', accent: 'slate' },
    ],
    adminPath: '/dashboard/security',
    clientPath: '/portal',
    publicPath: '/login',
    actionLabel: 'Open Security & Portal Controls',
    sceneType: 'security_portal',
  },
];

const CANVAS_WIDTH = 1280;
const CANVAS_HEIGHT = 720;
const TUTORIAL_STORAGE_KEY = 'wmp_tutorial_state_v2';

interface PersistedTutorialState {
  track?: TutorialTrack;
  qualityMode?: PlaybackQualityMode;
  captionsEnabled?: boolean;
  voiceEnabled?: boolean;
  chapterId?: string;
  currentTime?: number;
}

interface NetworkTelemetry {
  effectiveType: string;
  downlinkMbps: number | null;
  rttMs: number | null;
  saveData: boolean;
  reducedMotion: boolean;
}

function readNetworkTelemetry(): NetworkTelemetry {
  if (typeof window === 'undefined') {
    return {
      effectiveType: 'unknown',
      downlinkMbps: null,
      rttMs: null,
      saveData: false,
      reducedMotion: false,
    };
  }
  const nav = navigator as Navigator & {
    connection?: {
      effectiveType?: string;
      downlink?: number;
      rtt?: number;
      saveData?: boolean;
    };
  };
  const conn = nav.connection;
  const reducedMotion =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return {
    effectiveType: conn?.effectiveType || 'unknown',
    downlinkMbps: typeof conn?.downlink === 'number' ? conn.downlink : null,
    rttMs: typeof conn?.rtt === 'number' ? conn.rtt : null,
    saveData: Boolean(conn?.saveData),
    reducedMotion,
  };
}

function loadPersistedState(): PersistedTutorialState {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(TUTORIAL_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as PersistedTutorialState) : {};
  } catch {
    return {};
  }
}

function savePersistedState(state: PersistedTutorialState) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(TUTORIAL_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private-mode failures
  }
}

function escapeHtml(input: string): string {
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatTimer(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function easeInOut(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return clamped < 0.5
    ? 2 * clamped * clamped
    : 1 - Math.pow(-2 * clamped + 2, 2) / 2;
}

function drawPointer(ctx: CanvasRenderingContext2D, x: number, y: number, clicking: boolean) {
  ctx.save();
  if (clicking) {
    ctx.beginPath();
    ctx.arc(x, y, 18, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(37, 99, 235, 0.55)';
    ctx.lineWidth = 3;
    ctx.stroke();
  }
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, 22);
  ctx.lineTo(6, 17);
  ctx.lineTo(11, 27);
  ctx.lineTo(15, 25);
  ctx.lineTo(10, 15);
  ctx.lineTo(17, 15);
  ctx.closePath();
  ctx.fillStyle = '#0f172a';
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

function renderTutorialFrame(
  ctx: CanvasRenderingContext2D,
  chapter: TutorialChapter,
  chapterProgress: number,
  showCaptions: boolean,
  brandName: string,
  scaleFactor = 1,
  lowDataMode = false
) {
  const p = Math.max(0, Math.min(1, chapterProgress));
  const enter = lowDataMode ? 1 : easeInOut(Math.min(1, p / 0.14));

  ctx.save();
  if (scaleFactor !== 1) {
    ctx.scale(scaleFactor, scaleFactor);
  }

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

  if (!lowDataMode) {
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
    ctx.lineWidth = 1;
    for (let gx = 0; gx <= CANVAS_WIDTH; gx += 64) {
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, CANVAS_HEIGHT);
      ctx.stroke();
    }
    for (let gy = 0; gy <= CANVAS_HEIGHT; gy += 64) {
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(CANVAS_WIDTH, gy);
      ctx.stroke();
    }
  }

  // Top Header Strip
  ctx.fillStyle = '#93c5fd';
  ctx.font = '600 15px "JetBrains Mono", monospace';
  ctx.fillText(`STEP ${chapter.number} OF ${TUTORIAL_CHAPTERS.length} · ${chapter.audience.toUpperCase()}`, 56, 50);

  ctx.fillStyle = '#ffffff';
  ctx.font = '700 30px Inter, system-ui, sans-serif';
  ctx.fillText(chapter.title, 56, 88);

  ctx.fillStyle = '#94a3b8';
  ctx.font = '400 17px Inter, system-ui, sans-serif';
  ctx.fillText(chapter.subtitle, 56, 118, CANVAS_WIDTH - 120);

  ctx.fillStyle = '#94a3b8';
  ctx.font = '600 14px "JetBrains Mono", monospace';
  const brandLabel = `${brandName} · KES / Paystack`;
  const brandW = ctx.measureText(brandLabel).width;
  ctx.fillText(brandLabel, CANVAS_WIDTH - 56 - brandW, 50);

  const frameX = 56;
  const frameY = 144 + (1 - enter) * 16;
  const frameW = CANVAS_WIDTH - 112;
  const frameH = showCaptions ? 468 : 516;

  ctx.save();
  ctx.globalAlpha = 0.25 + enter * 0.75;
  drawRoundedRect(ctx, frameX, frameY, frameW, frameH, 16);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.save();
  drawRoundedRect(ctx, frameX, frameY, frameW, frameH, 16);
  ctx.clip();

  // Browser chrome
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(frameX, frameY, frameW, 44);
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(frameX, frameY + 44);
  ctx.lineTo(frameX + frameW, frameY + 44);
  ctx.stroke();

  ['#cbd5e1', '#cbd5e1', '#cbd5e1'].forEach((dot, idx) => {
    ctx.beginPath();
    ctx.arc(frameX + 24 + idx * 18, frameY + 22, 5, 0, Math.PI * 2);
    ctx.fillStyle = dot;
    ctx.fill();
  });

  drawRoundedRect(ctx, frameX + 92, frameY + 10, 480, 24, 6);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#e2e8f0';
  ctx.stroke();
  ctx.fillStyle = '#475569';
  ctx.font = '500 13px "JetBrains Mono", monospace';
  const urlMap: Record<TutorialSceneType, string> = {
    settings: 'app.webmanager.ke/dashboard/settings',
    overview: 'app.webmanager.ke/dashboard',
    clients: 'app.webmanager.ke/dashboard/clients',
    editor: 'app.webmanager.ke/websites/pestokil-kenya?tab=editor',
    databases: 'app.webmanager.ke/websites/pestokil-kenya?tab=databases',
    publishing: 'app.webmanager.ke/websites/pestokil-kenya?tab=github',
    infrastructure: 'app.webmanager.ke/dashboard/backups',
    monitoring: 'app.webmanager.ke/status/jackson-agency',
    guardian: 'app.webmanager.ke/dashboard/security#guardian',
    requests: 'app.webmanager.ke/dashboard/requests',
    billing: 'app.webmanager.ke/dashboard/billing',
    security_portal: 'app.webmanager.ke/portal',
  };
  ctx.fillText(urlMap[chapter.sceneType], frameX + 104, frameY + 26);

  // Sidebar inside app preview
  const sideW = 216;
  const contentX = frameX + sideW;
  const contentY = frameY + 44;
  const contentW = frameW - sideW;
  const contentH = frameH - 44;

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(frameX, contentY, sideW, contentH);
  ctx.strokeStyle = '#e2e8f0';
  ctx.beginPath();
  ctx.moveTo(contentX, contentY);
  ctx.lineTo(contentX, frameY + frameH);
  ctx.stroke();

  drawRoundedRect(ctx, frameX + 14, contentY + 14, sideW - 28, 44, 8);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#e2e8f0';
  ctx.stroke();
  ctx.fillStyle = '#0f172a';
  ctx.font = '700 13px Inter, system-ui, sans-serif';
  ctx.fillText(brandName, frameX + 26, contentY + 33, sideW - 52);
  ctx.fillStyle = '#64748b';
  ctx.font = '500 11px "JetBrains Mono", monospace';
  ctx.fillText('Pro Workspace · KES', frameX + 26, contentY + 49);

  const navLabels = [
    'Overview',
    'Clients & Access',
    'Websites & Editor',
    'Databases & Vault',
    'GitHub & Webhooks',
    'Domains & Backups',
    'Auto-Heal & Status',
    'Site Guardian Shield',
    'Requests & Tickets',
    'Billing (Paystack)',
    '2FA, Staff & Portal',
    'Settings',
  ];
  const activeNavIdxMap: Record<TutorialSceneType, number> = {
    overview: 0,
    clients: 1,
    editor: 2,
    databases: 3,
    publishing: 4,
    infrastructure: 5,
    monitoring: 6,
    guardian: 7,
    requests: 8,
    billing: 9,
    security_portal: 10,
    settings: 11,
  };
  const activeNavIdx = activeNavIdxMap[chapter.sceneType];

  navLabels.forEach((lbl, idx) => {
    const ny = contentY + 68 + idx * 29;
    const isAct = idx === activeNavIdx;
    if (isAct) {
      drawRoundedRect(ctx, frameX + 14, ny, sideW - 28, 25, 6);
      ctx.fillStyle = '#0f172a';
      ctx.fill();
    }
    ctx.fillStyle = isAct ? '#ffffff' : '#475569';
    ctx.font = `${isAct ? '600' : '500'} 11.5px Inter, system-ui, sans-serif`;
    ctx.fillText(lbl, frameX + 24, ny + 16);
  });

  // Main Panel Content
  const px = contentX + 28;
  const py = contentY + 24;
  const pw = contentW - 56;

  if (chapter.sceneType === 'settings') {
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 21px Inter, system-ui, sans-serif';
    ctx.fillText('01. Agency Settings & White-Label Branding', px, py + 16);

    const fields = [
      { label: 'Agency Name', val: 'Jackson Web Solutions' },
      { label: 'Country', val: 'Kenya (KE)' },
      { label: 'Default Currency', val: 'KES (Ksh — Kenyan Shilling)' },
      { label: 'Timezone', val: 'Africa/Nairobi' },
    ];
    fields.forEach((f, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const fx = px + col * (pw / 2 + 10);
      const fy = py + 42 + row * 72;
      const fw = pw / 2 - 10;

      ctx.fillStyle = '#475569';
      ctx.font = '600 12px Inter, system-ui, sans-serif';
      ctx.fillText(f.label, fx, fy + 12);

      drawRoundedRect(ctx, fx, fy + 20, fw, 38, 8);
      ctx.fillStyle = idx === 2 && p > 0.3 ? '#eff6ff' : '#f8fafc';
      ctx.fill();
      ctx.strokeStyle = idx === 2 && p > 0.3 ? '#1d4ed8' : '#cbd5e1';
      ctx.stroke();

      ctx.fillStyle = '#0f172a';
      ctx.font = '600 14px "JetBrains Mono", monospace';
      ctx.fillText(f.val, fx + 12, fy + 44);
    });

    const saved = p > 0.65;
    drawRoundedRect(ctx, px, py + 204, pw, 96, 10);
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.strokeStyle = '#e2e8f0';
    ctx.stroke();
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 15px Inter, system-ui, sans-serif';
    ctx.fillText('Isolated Workspaces & White-Label Identity', px + 18, py + 234);
    ctx.fillStyle = '#475569';
    ctx.font = '400 13px Inter, system-ui, sans-serif';
    ctx.fillText('Portals, status pages, and Ksh invoices display your brand automatically.', px + 18, py + 258);

    drawRoundedRect(ctx, px + pw - 190, py + 228, 170, 40, 8);
    ctx.fillStyle = saved ? '#15803d' : '#0f172a';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '600 13px Inter, system-ui, sans-serif';
    ctx.fillText(saved ? 'Branding Saved' : 'Save Settings', px + pw - 154, py + 253);

    const curX = px + pw - 120 - (1 - easeInOut(Math.min(1, p / 0.58))) * 220;
    const curY = py + 248 - (1 - easeInOut(Math.min(1, p / 0.58))) * 80;
    drawPointer(ctx, curX, curY, p > 0.58 && p < 0.7);
  } else if (chapter.sceneType === 'overview') {
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 21px Inter, system-ui, sans-serif';
    ctx.fillText('02. Operations Overview Command Center', px, py + 16);

    const kpis = [
      { label: 'ACTIVE CLIENTS', val: '18', sub: 'Kenya & East Africa' },
      { label: 'LIVE WEBSITES', val: '34', sub: '34 Protected · 99.9%' },
      { label: 'KES RECEIVABLES', val: 'Ksh 245,000', sub: 'Paystack Auto-Sync' },
      { label: 'OPEN REQUESTS', val: '5', sub: '2 High Priority' },
    ];
    kpis.forEach((k, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const kx = px + col * (pw / 2 + 10);
      const ky = py + 40 + row * 94;
      const kw = pw / 2 - 10;

      drawRoundedRect(ctx, kx, ky, kw, 80, 10);
      ctx.fillStyle = '#f8fafc';
      ctx.fill();
      ctx.strokeStyle = '#e2e8f0';
      ctx.stroke();

      ctx.fillStyle = '#64748b';
      ctx.font = '600 11px "JetBrains Mono", monospace';
      ctx.fillText(k.label, kx + 16, ky + 24);

      ctx.fillStyle = '#0f172a';
      ctx.font = '700 22px "JetBrains Mono", monospace';
      ctx.fillText(k.val, kx + 16, ky + 52);

      ctx.fillStyle = '#475569';
      ctx.font = '400 12px Inter, system-ui, sans-serif';
      ctx.fillText(k.sub, kx + 16, ky + 70);
    });

    const scanned = p > 0.62;
    drawRoundedRect(ctx, px, py + 238, pw, 62, 10);
    ctx.fillStyle = scanned ? '#f0fdf4' : '#ffffff';
    ctx.fill();
    ctx.strokeStyle = scanned ? '#86efac' : '#cbd5e1';
    ctx.stroke();
    ctx.fillStyle = '#0f172a';
    ctx.font = '600 14px Inter, system-ui, sans-serif';
    ctx.fillText(
      scanned
        ? 'Health Check Complete: 34/34 websites responding (avg 142ms)'
        : '4-Step Launch Checklist & Portfolio Health Monitor',
      px + 18,
      py + 274
    );

    drawRoundedRect(ctx, px + pw - 166, py + 250, 148, 38, 8);
    ctx.fillStyle = '#0f172a';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '600 12px Inter, system-ui, sans-serif';
    ctx.fillText(scanned ? 'Export CSV Ready' : 'Run Health Check', px + pw - 148, py + 274);

    const curX = px + pw - 100 - (1 - easeInOut(Math.min(1, p / 0.56))) * 240;
    const curY = py + 268 - (1 - easeInOut(Math.min(1, p / 0.56))) * 100;
    drawPointer(ctx, curX, curY, p > 0.56 && p < 0.68);
  } else if (chapter.sceneType === 'clients') {
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 21px Inter, system-ui, sans-serif';
    ctx.fillText('03. Clients, KES Retainers & Scoped Collaborators', px, py + 16);

    drawRoundedRect(ctx, px, py + 38, pw, 258, 10);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#e2e8f0';
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(px + 1, py + 39, pw - 2, 36);
    ctx.fillStyle = '#64748b';
    ctx.font = '600 11px Inter, system-ui, sans-serif';
    ctx.fillText('CLIENT BUSINESS', px + 18, py + 61);
    ctx.fillText('LINKED SITE', px + 260, py + 61);
    ctx.fillText('RETAINER (KES)', px + 490, py + 61);
    ctx.fillText('PORTAL ACCESS', px + 680, py + 61);

    const clients = [
      { name: 'Pestokil Kenya Ltd', site: 'pestokil.co.ke', price: 'Ksh 15,000.00', status: 'Active Portal' },
      { name: 'Savanna Logistics', site: 'savannacargo.co.ke', price: 'Ksh 25,000.00', status: 'Invite Sent' },
      { name: 'Nairobi Dental Hub', site: 'nairobidental.ke', price: 'Ksh 12,000.00', status: p > 0.58 ? 'Invite Copied' : 'Send Invite' },
    ];

    clients.forEach((c, i) => {
      const ry = py + 90 + i * 64;
      if (i > 0) {
        ctx.strokeStyle = '#f1f5f9';
        ctx.beginPath();
        ctx.moveTo(px + 16, ry - 12);
        ctx.lineTo(px + pw - 16, ry - 12);
        ctx.stroke();
      }
      ctx.fillStyle = '#0f172a';
      ctx.font = '600 14px Inter, system-ui, sans-serif';
      ctx.fillText(c.name, px + 18, ry + 18);

      ctx.fillStyle = '#475569';
      ctx.font = '500 13px "JetBrains Mono", monospace';
      ctx.fillText(c.site, px + 260, ry + 18);

      ctx.fillStyle = '#0f172a';
      ctx.font = '700 13px "JetBrains Mono", monospace';
      ctx.fillText(c.price, px + 490, ry + 18);

      drawRoundedRect(ctx, px + 680, ry - 2, 132, 30, 6);
      ctx.fillStyle = i === 2 && p > 0.58 ? '#15803d' : i === 2 ? '#1d4ed8' : '#f1f5f9';
      ctx.fill();
      ctx.fillStyle = i === 2 ? '#ffffff' : '#334155';
      ctx.font = '600 12px Inter, system-ui, sans-serif';
      ctx.fillText(c.status, px + 698, ry + 17);
    });

    const curX = px + 735 - (1 - easeInOut(Math.min(1, p / 0.54))) * 260;
    const curY = py + 230 - (1 - easeInOut(Math.min(1, p / 0.54))) * 80;
    drawPointer(ctx, curX, curY, p > 0.54 && p < 0.64);
  } else if (chapter.sceneType === 'editor') {
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 21px Inter, system-ui, sans-serif';
    ctx.fillText('04. Monaco Code Editor, Import & AES-256 Secrets', px, py + 16);

    const leftW = pw * 0.52;
    drawRoundedRect(ctx, px, py + 38, leftW, 296, 10);
    ctx.fillStyle = '#0f172a';
    ctx.fill();

    ctx.fillStyle = '#1e293b';
    ctx.fillRect(px, py + 38, leftW, 34);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '600 12px "JetBrains Mono", monospace';
    ctx.fillText('index.html  ·  styles.css  ·  Secrets (AES-256)', px + 14, py + 59);

    const codeLines = [
      '<header class="hero-banner">',
      '  <h1>Pestokil Kenya Services</h1>',
      '  <p>Nairobi Certified Pest Control</p>',
      '  <a href="#book" class="cta">',
      '    Book Inspection · Ksh 3,500',
      '  </a>',
      '</header>',
      '// Secret Key: •••••••••••••••• (Masked)',
    ];
    codeLines.forEach((line, idx) => {
      const visibleChars =
        idx === 4 && p > 0.24
          ? Math.floor(line.length * Math.min(1, (p - 0.24) / 0.3))
          : line.length;
      ctx.fillStyle = '#64748b';
      ctx.font = '500 12px "JetBrains Mono", monospace';
      ctx.fillText(`${idx + 1}`, px + 14, py + 100 + idx * 25);

      ctx.fillStyle = idx === 7 ? '#94a3b8' : idx === 4 ? '#60a5fa' : '#e2e8f0';
      ctx.fillText(line.slice(0, visibleChars), px + 40, py + 100 + idx * 25);
    });

    const rightX = px + leftW + 18;
    const maxRightW = pw - leftW - 18;
    const mobileMode = p > 0.56;
    const previewW = mobileMode ? 220 : maxRightW;
    const previewOffsetX = mobileMode ? (maxRightW - previewW) / 2 : 0;

    drawRoundedRect(ctx, rightX + previewOffsetX, py + 38, previewW, 296, 12);
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#0f172a';
    ctx.font = '700 14px Inter, system-ui, sans-serif';
    ctx.fillText(
      mobileMode ? 'Mobile Preview (390px)' : 'Desktop Live Preview',
      rightX + previewOffsetX + 16,
      py + 66
    );

    drawRoundedRect(ctx, rightX + previewOffsetX + 16, py + 84, previewW - 32, 130, 8);
    ctx.fillStyle = '#1e3a8a';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 16px Inter, system-ui, sans-serif';
    ctx.fillText('Pestokil Kenya', rightX + previewOffsetX + 30, py + 124);
    ctx.fillStyle = '#bfdbfe';
    ctx.font = '400 12px Inter, system-ui, sans-serif';
    ctx.fillText('Same-day Nairobi dispatch', rightX + previewOffsetX + 30, py + 148);

    drawRoundedRect(ctx, rightX + previewOffsetX + 30, py + 166, 146, 30, 6);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 11px "JetBrains Mono", monospace';
    ctx.fillText('Book · Ksh 3,500', rightX + previewOffsetX + 42, py + 185);
  } else if (chapter.sceneType === 'databases') {
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 21px Inter, system-ui, sans-serif';
    ctx.fillText('05. Database Connections & Automatic Secrets Sync', px, py + 16);

    const dbs = [
      {
        engine: 'Supabase · Production',
        envVar: 'SUPABASE_URL + SERVICE_KEY',
        status: p > 0.35 ? 'TLS Connected · 42ms' : 'Testing latency...',
        synced: p > 0.45,
      },
      {
        engine: 'PostgreSQL · Cloud Cluster',
        envVar: 'DATABASE_URL -> Secrets Vault',
        status: p > 0.55 ? 'TLS Verified · 38ms' : 'Handshake queued...',
        synced: p > 0.62,
      },
      {
        engine: 'Firebase / Upstash Redis',
        envVar: 'FIREBASE_PROJECT + REDIS_URL',
        status: 'Staging · AES-256 Encrypted',
        synced: true,
      },
    ];

    dbs.forEach((db, idx) => {
      const sy = py + 42 + idx * 88;
      drawRoundedRect(ctx, px, sy, pw, 72, 10);
      ctx.fillStyle = db.synced ? '#f0fdf4' : '#f8fafc';
      ctx.fill();
      ctx.strokeStyle = db.synced ? '#86efac' : '#cbd5e1';
      ctx.stroke();

      ctx.fillStyle = '#0f172a';
      ctx.font = '700 15px Inter, system-ui, sans-serif';
      ctx.fillText(db.engine, px + 20, sy + 28);

      ctx.fillStyle = '#475569';
      ctx.font = '500 12px "JetBrains Mono", monospace';
      ctx.fillText(db.envVar, px + 20, sy + 50);

      drawRoundedRect(ctx, px + pw - 240, sy + 19, 220, 34, 6);
      ctx.fillStyle = db.synced ? '#15803d' : '#1d4ed8';
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = '600 12px "JetBrains Mono", monospace';
      ctx.fillText(db.status, px + pw - 224, sy + 40);
    });

    const curX = px + pw - 130 - (1 - easeInOut(Math.min(1, p / 0.52))) * 220;
    const curY = py + 150 - (1 - easeInOut(Math.min(1, p / 0.52))) * 60;
    drawPointer(ctx, curX, curY, p > 0.5 && p < 0.62);
  } else if (chapter.sceneType === 'publishing') {
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 21px Inter, system-ui, sans-serif';
    ctx.fillText('06. GitHub Two-Way Webhooks & Edge Publishing', px, py + 16);

    const stages = [
      { title: '01. Draft Saved in Monaco', detail: 'Snapshot #v14 stored cleanly in PostgreSQL', done: true },
      { title: '02. Incoming GitHub Push Webhook', detail: 'Verified HMAC push auto-pulled from main (8f4c12a)', done: p > 0.28 },
      { title: '03. Multi-Target Edge Publish', detail: 'Deployed to WebManager Hosted / Vercel / GH Pages', done: p > 0.56 },
      { title: '04. Immutable Snapshot Rollback', detail: 'Instant rollback to v13 preserved safely', done: p > 0.74 },
    ];

    stages.forEach((st, idx) => {
      const sy = py + 42 + idx * 70;
      drawRoundedRect(ctx, px, sy, pw, 56, 10);
      ctx.fillStyle = st.done ? '#f0fdf4' : '#f8fafc';
      ctx.fill();
      ctx.strokeStyle = st.done ? '#86efac' : '#e2e8f0';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(px + 28, sy + 28, 10, 0, Math.PI * 2);
      ctx.fillStyle = st.done ? '#15803d' : '#cbd5e1';
      ctx.fill();

      ctx.fillStyle = '#0f172a';
      ctx.font = '700 15px Inter, system-ui, sans-serif';
      ctx.fillText(st.title, px + 52, sy + 25);

      ctx.fillStyle = '#475569';
      ctx.font = '500 12px "JetBrains Mono", monospace';
      ctx.fillText(st.detail, px + 52, sy + 44);
    });
  } else if (chapter.sceneType === 'infrastructure') {
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 21px Inter, system-ui, sans-serif';
    ctx.fillText('07. Domains, Hosting, Servers & Scheduled Backups', px, py + 16);

    const cards = [
      { title: 'Custom CNAME Domain', val: 'pestokil.co.ke', note: p > 0.4 ? 'DNS CNAME Verified' : 'Checking CNAME...' },
      { title: 'KES Hosting Package', val: 'Ksh 2,500 / mo', note: '10 GB SSD · Auto SSL Included' },
      { title: 'Edge Server Cluster', val: 'Online · 99.98%', note: '24% CPU · 1.8 GB / 8 GB' },
      { title: 'Scheduled Offsite Backups', val: 'Daily @ 02:00 EAT', note: p > 0.6 ? '14-Day Retention · SHA-256 Verified' : 'Creating verified snapshot...' },
    ];
    cards.forEach((c, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const cx = px + col * (pw / 2 + 10);
      const cy = py + 44 + row * 124;
      const cw = pw / 2 - 10;

      drawRoundedRect(ctx, cx, cy, cw, 108, 10);
      ctx.fillStyle = (idx === 0 && p > 0.4) || (idx === 3 && p > 0.6) ? '#f0fdf4' : '#f8fafc';
      ctx.fill();
      ctx.strokeStyle = (idx === 0 && p > 0.4) || (idx === 3 && p > 0.6) ? '#86efac' : '#e2e8f0';
      ctx.stroke();

      ctx.fillStyle = '#64748b';
      ctx.font = '600 12px Inter, system-ui, sans-serif';
      ctx.fillText(c.title, cx + 18, cy + 28);

      ctx.fillStyle = '#0f172a';
      ctx.font = '700 20px "JetBrains Mono", monospace';
      ctx.fillText(c.val, cx + 18, cy + 62);

      ctx.fillStyle = '#475569';
      ctx.font = '500 12px "JetBrains Mono", monospace';
      ctx.fillText(c.note, cx + 18, cy + 88);
    });
  } else if (chapter.sceneType === 'monitoring') {
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 21px Inter, system-ui, sans-serif';
    ctx.fillText('08. Monitoring, Auto-Heal & White-Label Status Pages', px, py + 16);

    drawRoundedRect(ctx, px, py + 40, pw, 260, 12);
    ctx.fillStyle = '#0f172a';
    ctx.fill();

    ctx.fillStyle = '#38bdf8';
    ctx.font = '700 12px "JetBrains Mono", monospace';
    ctx.fillText('UPTIME SWEEP · AUTO-HEAL · PUBLIC /STATUS PAGE', px + 22, py + 72);

    const logs = [
      { txt: '[06:00:02] Scanning 34 client websites & SSL certificates...', done: true },
      { txt: '[06:00:04] pestokil.co.ke HTTP 200 OK (118ms) · SSL Valid 84d', done: p > 0.22 },
      { txt: '[06:00:06] Auto-Heal detected missing asset base-path on draft', done: p > 0.44 },
      { txt: '[06:00:08] Applied automatic path repair & logged clean diff', done: p > 0.65 },
      { txt: '[06:00:10] Updated /status/jackson-agency · All systems operational', done: p > 0.82 },
    ];
    logs.forEach((lg, idx) => {
      ctx.fillStyle = lg.done ? '#86efac' : '#94a3b8';
      ctx.font = '500 13px "JetBrains Mono", monospace';
      ctx.fillText(lg.txt, px + 22, py + 114 + idx * 36);
    });
  } else if (chapter.sceneType === 'guardian') {
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 21px Inter, system-ui, sans-serif';
    ctx.fillText('09. Site Guardian Shield & Self-Healing Recovery', px, py + 16);

    const colW = (pw - 20) / 2;
    drawRoundedRect(ctx, px, py + 40, colW, 276, 12);
    ctx.fillStyle = '#0f172a';
    ctx.fill();

    ctx.fillStyle = '#f87171';
    ctx.font = '700 12px "JetBrains Mono", monospace';
    ctx.fillText('MALWARE & BREAKAGE GATEKEEPER', px + 20, py + 70);

    const threats = [
      'Upload/Edit Scan: Blocked <script> eval shell',
      'Syntax Gatekeeper: Prevented broken HTML deploy',
      'Live Tamper Alert: File hash mismatch detected',
    ];
    threats.forEach((t, i) => {
      drawRoundedRect(ctx, px + 18, py + 94 + i * 62, colW - 36, 46, 8);
      ctx.fillStyle = '#1e293b';
      ctx.fill();
      ctx.strokeStyle = p > 0.25 + i * 0.15 ? '#f59e0b' : '#334155';
      ctx.stroke();
      ctx.fillStyle = '#f8fafc';
      ctx.font = '500 12px "JetBrains Mono", monospace';
      ctx.fillText(t, px + 30, py + 122 + i * 62, colW - 60);
    });

    const rx = px + colW + 20;
    const restored = p > 0.58;
    drawRoundedRect(ctx, rx, py + 40, colW, 276, 12);
    ctx.fillStyle = restored ? '#f0fdf4' : '#ffffff';
    ctx.fill();
    ctx.strokeStyle = restored ? '#16a34a' : '#1d4ed8';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = restored ? '#15803d' : '#1d4ed8';
    ctx.font = '700 12px "JetBrains Mono", monospace';
    ctx.fillText('SELF-HEALING NORMAL-STATE RECOVERY', rx + 20, py + 70);
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 16px Inter, system-ui, sans-serif';
    ctx.fillText(
      restored ? 'Normal State Restored Automatically' : 'Lock Clean Baseline (SHA-256)',
      rx + 20,
      py + 100
    );

    const recoverySteps = [
      '1. Verified Baseline SHA-256 Locked',
      '2. Fallback: Clean Snapshot -> Backup Vault',
      restored ? '3. Stolen / broken site healed in 1.4s' : '3. Auto-Restore Armed on Serve & Audit',
    ];
    recoverySteps.forEach((step, idx) => {
      ctx.fillStyle = restored ? '#166534' : '#334155';
      ctx.font = '500 13px Inter, system-ui, sans-serif';
      ctx.fillText(step, rx + 20, py + 142 + idx * 36);
    });

    drawRoundedRect(ctx, rx + 20, py + 252, colW - 40, 40, 8);
    ctx.fillStyle = restored ? '#15803d' : '#0f172a';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 13px Inter, system-ui, sans-serif';
    ctx.fillText(
      restored ? 'Clean Verified State Live' : 'Restore Normal State Now',
      rx + 84,
      py + 277
    );

    const curX = rx + 180 - (1 - easeInOut(Math.min(1, p / 0.56))) * 110;
    const curY = py + 272 - (1 - easeInOut(Math.min(1, p / 0.56))) * 70;
    drawPointer(ctx, curX, curY, p > 0.54 && p < 0.66);
  } else if (chapter.sceneType === 'requests') {
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 21px Inter, system-ui, sans-serif';
    ctx.fillText('10. Change Requests, Support Tickets & Live Alerts', px, py + 16);

    const colW = (pw - 20) / 2;
    drawRoundedRect(ctx, px, py + 42, colW, 262, 12);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#e2e8f0';
    ctx.stroke();

    ctx.fillStyle = '#1d4ed8';
    ctx.font = '700 12px "JetBrains Mono", monospace';
    ctx.fillText('CHANGE REQUEST #CR-109', px + 20, py + 72);
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 16px Inter, system-ui, sans-serif';
    ctx.fillText('Update Nairobi Office Phone Number', px + 20, py + 102);

    const statusText =
      p > 0.65 ? 'Completed · Live Snapshot Deployed' : p > 0.35 ? 'In Progress · Staff Editing' : 'Pending Review';
    drawRoundedRect(ctx, px + 20, py + 124, colW - 40, 44, 8);
    ctx.fillStyle = p > 0.65 ? '#f0fdf4' : '#eff6ff';
    ctx.fill();
    ctx.fillStyle = '#0f172a';
    ctx.font = '600 13px Inter, system-ui, sans-serif';
    ctx.fillText(`Status: ${statusText}`, px + 34, py + 151);

    const rx = px + colW + 20;
    drawRoundedRect(ctx, rx, py + 42, colW, 262, 12);
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.strokeStyle = '#e2e8f0';
    ctx.stroke();

    ctx.fillStyle = '#0f172a';
    ctx.font = '700 15px Inter, system-ui, sans-serif';
    ctx.fillText('Live Notifications (Desktop & Mobile)', rx + 20, py + 74);

    const alerts = [
      'New Change Request from Pestokil Kenya',
      'Paystack Payment Received: Ksh 15,000.00',
      'Site Guardian restored clean normal baseline',
    ];
    alerts.forEach((al, idx) => {
      const ay = py + 98 + idx * 58;
      drawRoundedRect(ctx, rx + 20, ay, colW - 40, 46, 8);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = idx === 0 && p > 0.5 ? '#1d4ed8' : '#e2e8f0';
      ctx.stroke();
      ctx.fillStyle = '#0f172a';
      ctx.font = '500 12px Inter, system-ui, sans-serif';
      ctx.fillText(al, rx + 32, ay + 27);
    });
  } else if (chapter.sceneType === 'billing') {
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 21px Inter, system-ui, sans-serif';
    ctx.fillText('11. KES Billing, Paystack & Auto-Reactivation', px, py + 16);

    const cardW = pw * 0.48;
    drawRoundedRect(ctx, px, py + 42, cardW, 286, 12);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#e2e8f0';
    ctx.stroke();

    const paid = p > 0.6;
    ctx.fillStyle = '#64748b';
    ctx.font = '600 12px "JetBrains Mono", monospace';
    ctx.fillText('INVOICE #INV-2026-041 · KES', px + 20, py + 72);

    ctx.fillStyle = '#0f172a';
    ctx.font = '700 28px "JetBrains Mono", monospace';
    ctx.fillText('Ksh 15,000.00', px + 20, py + 114);

    ctx.fillStyle = '#475569';
    ctx.font = '400 13px Inter, system-ui, sans-serif';
    ctx.fillText('Monthly Hosting + Retainer', px + 20, py + 144);
    ctx.fillText('Gateway: Paystack Exclusive (M-Pesa / Card)', px + 20, py + 166);

    drawRoundedRect(ctx, px + 20, py + 236, cardW - 40, 44, 8);
    ctx.fillStyle = paid ? '#15803d' : '#0f172a';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 14px Inter, system-ui, sans-serif';
    ctx.fillText(
      paid ? 'Paid via Paystack · Site Online' : 'Pay Now via Paystack',
      px + 68,
      py + 263
    );

    const rightX = px + cardW + 20;
    const rightW = pw - cardW - 20;
    drawRoundedRect(ctx, rightX, py + 42, rightW, 286, 12);
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.strokeStyle = '#e2e8f0';
    ctx.stroke();

    ctx.fillStyle = '#0f172a';
    ctx.font = '700 15px Inter, system-ui, sans-serif';
    ctx.fillText('Automated Billing Lifecycle', rightX + 20, py + 74);

    const rules = [
      { label: '01. Recurring KES Invoice', state: 'Auto-issued on billing cycle', active: true },
      { label: '02. Grace Period Expired', state: 'Auto-suspends site if unpaid', active: !paid && p > 0.24 },
      { label: '03. Paystack Confirmed', state: 'Marks Paid + auto-reactivates site', active: paid },
    ];
    rules.forEach((r, idx) => {
      const ry = py + 100 + idx * 66;
      drawRoundedRect(ctx, rightX + 20, ry, rightW - 40, 52, 8);
      ctx.fillStyle = r.active ? '#ffffff' : '#f1f5f9';
      ctx.fill();
      ctx.strokeStyle = r.active ? '#1d4ed8' : '#e2e8f0';
      ctx.stroke();
      ctx.fillStyle = '#0f172a';
      ctx.font = '600 13px Inter, system-ui, sans-serif';
      ctx.fillText(r.label, rightX + 34, ry + 22);
      ctx.fillStyle = '#475569';
      ctx.font = '400 12px Inter, system-ui, sans-serif';
      ctx.fillText(r.state, rightX + 34, ry + 40);
    });

    const curX = px + 180 - (1 - easeInOut(Math.min(1, p / 0.56))) * 80;
    const curY = py + 258 - (1 - easeInOut(Math.min(1, p / 0.56))) * 100;
    drawPointer(ctx, curX, curY, p > 0.55 && p < 0.65);
  } else {
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 21px Inter, system-ui, sans-serif';
    ctx.fillText('12. 2FA Security, Staff RBAC & Client Portal', px, py + 16);

    const colW = (pw - 20) / 2;
    drawRoundedRect(ctx, px, py + 42, colW, 276, 12);
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.strokeStyle = '#e2e8f0';
    ctx.stroke();
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 15px Inter, system-ui, sans-serif';
    ctx.fillText('2FA & Agency Governance', px + 20, py + 74);

    const govItems = [
      'QR 2FA + Single-Use Recovery Codes',
      'Active Session Revocation & IP Blocks',
      'Staff RBAC & Chronological Audit Logs',
    ];
    govItems.forEach((g, idx) => {
      drawRoundedRect(ctx, px + 20, py + 96 + idx * 62, colW - 40, 48, 8);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#e2e8f0';
      ctx.stroke();
      ctx.fillStyle = '#334155';
      ctx.font = '500 12px Inter, system-ui, sans-serif';
      ctx.fillText(g, px + 32, py + 124 + idx * 62);
    });

    const rx = px + colW + 20;
    drawRoundedRect(ctx, rx, py + 42, colW, 276, 12);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#1d4ed8';
    ctx.stroke();
    ctx.fillStyle = '#1d4ed8';
    ctx.font = '700 12px "JetBrains Mono", monospace';
    ctx.fillText('CLIENT PORTAL EXPERIENCE', rx + 20, py + 72);
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 16px Inter, system-ui, sans-serif';
    ctx.fillText('What Your Clients See', rx + 20, py + 100);

    const portalMenu = [
      'My Websites · Uptime & Live Site Link',
      'Request Changes & Support Tickets',
      'Ksh Invoices · One-Click Paystack Checkout',
      'Update History, Offline Tutorial & 2FA Help',
    ];
    portalMenu.forEach((m, idx) => {
      ctx.fillStyle = idx === 2 && p > 0.5 ? '#15803d' : '#475569';
      ctx.font = '500 13px Inter, system-ui, sans-serif';
      ctx.fillText(`• ${m}`, rx + 20, py + 140 + idx * 38);
    });
  }

  ctx.restore();
  ctx.restore();

  // Captions bar
  if (showCaptions) {
    const captionIdx = p < 0.5 ? 0 : 1;
    const text = chapter.captions[captionIdx] || chapter.narration;

    drawRoundedRect(ctx, 96, CANVAS_HEIGHT - 84, CANVAS_WIDTH - 192, 56, 10);
    ctx.fillStyle = 'rgba(2, 6, 23, 0.92)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.font = '500 17px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(text, CANVAS_WIDTH / 2, CANVAS_HEIGHT - 50, CANVAS_WIDTH - 240);
    ctx.textAlign = 'left';
  }

  ctx.restore();
}

function buildOfflineHtmlGuide(chapters: TutorialChapter[], brandName: string, trackLabel: string): string {
  const safeBrand = escapeHtml(brandName);
  const safeTrack = escapeHtml(trackLabel);
  const serializedChapters = JSON.stringify(
    chapters.map((c) => ({
      id: c.id,
      number: c.number,
      title: c.title,
      subtitle: c.subtitle,
      audience: c.audience,
      durationSec: c.durationSec,
      narration: c.narration,
      bullets: c.bullets,
      slideRows: c.slideRows,
    }))
  ).replace(/</g, '\\u003c');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${safeBrand} · Offline Interactive Tutorial (${safeTrack})</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #f8fafc; color: #0f172a; line-height: 1.5; }
    header { background: #0f172a; color: #fff; padding: 20px 24px; }
    .wrap { max-width: 1020px; margin: 0 auto; padding: 20px; }
    .meta { font-family: ui-monospace, monospace; font-size: 12px; color: #93c5fd; margin-bottom: 6px; }
    h1 { margin: 0; font-size: 22px; }
    .sub { color: #cbd5e1; font-size: 14px; margin-top: 4px; }
    .grid { display: grid; grid-template-columns: 1fr; gap: 20px; margin-top: 16px; }
    @media (min-width: 820px) { .grid { grid-template-columns: 320px 1fr; } }
    .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; }
    .list button { display: block; width: 100%; text-align: left; background: #fff; border: 0; border-bottom: 1px solid #e2e8f0; padding: 12px 14px; cursor: pointer; font: inherit; }
    .list button.active { background: #eff6ff; border-left: 3px solid #1d4ed8; }
    .stage { padding: 20px; }
    .row { border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 12px; margin-top: 8px; background: #f8fafc; }
    .row b { display: block; font-size: 12px; color: #475569; }
    .row span { font-family: ui-monospace, monospace; font-size: 13px; color: #0f172a; }
    .controls { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 14px; }
    .btn { padding: 8px 14px; border-radius: 8px; border: 1px solid #cbd5e1; background: #fff; font-weight: 600; cursor: pointer; font-size: 13px; }
    .btn.primary { background: #0f172a; color: #fff; border-color: #0f172a; }
    ul { padding-left: 18px; }
    li { margin-bottom: 6px; font-size: 14px; }
  </style>
</head>
<body>
  <header>
    <div class="wrap" style="padding:0">
      <div class="meta">OFFLINE INTERACTIVE WALKTHROUGH · ${safeBrand.toUpperCase()} · ${safeTrack.toUpperCase()}</div>
      <h1>${safeBrand} Platform Guide (${chapters.length} Steps)</h1>
      <div class="sub">Self-contained low-bandwidth HTML guide. Works 100% offline with zero data usage.</div>
    </div>
  </header>
  <main class="wrap">
    <div class="grid">
      <aside class="card list" id="toc"></aside>
      <section class="card stage">
        <div class="controls">
          <button class="btn primary" id="prev">Previous</button>
          <button class="btn primary" id="next">Next Step</button>
          <button class="btn" id="auto">Auto-Advance: Off</button>
        </div>
        <div id="content"></div>
      </section>
    </div>
  </main>
  <script>
    const CHAPTERS = ${serializedChapters};
    let idx = 0;
    let timer = null;
    const toc = document.getElementById('toc');
    const content = document.getElementById('content');
    const autoBtn = document.getElementById('auto');
    function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
    function render() {
      toc.innerHTML = CHAPTERS.map((c, i) => '<button class="'+(i===idx?'active':'')+'" onclick="go('+i+')"><div style="font-size:11px;font-family:monospace;color:#64748b">'+esc(c.number)+' · '+esc(c.audience)+'</div><div style="font-weight:600;font-size:14px">'+esc(c.title)+'</div></button>').join('');
      const c = CHAPTERS[idx];
      content.innerHTML = '<div style="font-family:monospace;font-size:12px;color:#1d4ed8;font-weight:700">STEP '+esc(c.number)+' OF '+CHAPTERS.length+' · '+esc(c.audience)+'</div>'
        + '<h2 style="margin:6px 0 4px">' + esc(c.title) + '</h2>'
        + '<p style="color:#475569;margin-top:0">' + esc(c.subtitle) + '</p>'
        + c.slideRows.map(r => '<div class="row"><b>'+esc(r.label)+'</b><span>'+esc(r.value)+'</span></div>').join('')
        + '<h3 style="margin-top:18px;font-size:14px">Walkthrough Notes</h3><p style="font-size:14px">' + esc(c.narration) + '</p>'
        + '<h3 style="font-size:14px">Key Takeaways</h3><ul>' + c.bullets.map(b => '<li>'+esc(b)+'</li>').join('') + '</ul>';
    }
    window.go = function(i){ idx = Math.max(0, Math.min(CHAPTERS.length - 1, i)); render(); };
    document.getElementById('prev').onclick = () => go(idx - 1);
    document.getElementById('next').onclick = () => go(idx + 1);
    autoBtn.onclick = () => {
      if (timer) { clearInterval(timer); timer = null; autoBtn.textContent = 'Auto-Advance: Off'; }
      else { timer = setInterval(() => { idx = (idx + 1) % CHAPTERS.length; render(); }, 9000); autoBtn.textContent = 'Auto-Advance: On (9s)'; }
    };
    render();
  </script>
</body>
</html>`;
}

export function VideoTutorialPlayer({
  mode = 'public',
  brandName = 'WebManager Pro',
}: {
  mode?: 'public' | 'admin' | 'client';
  brandName?: string;
}) {
  const { isOnline, isLowNetwork } = useOnlineStatus();
  const [telemetry, setTelemetry] = useState<NetworkTelemetry>(readNetworkTelemetry);

  const initialPersisted = useMemo(() => loadPersistedState(), []);

  const [track, setTrack] = useState<TutorialTrack>(() => {
    if (initialPersisted.track && (mode === 'public' || mode !== 'client' || initialPersisted.track === 'client')) {
      return initialPersisted.track;
    }
    return mode === 'client' ? 'client' : 'all';
  });
  const [qualityMode, setQualityMode] = useState<PlaybackQualityMode>(
    initialPersisted.qualityMode || 'auto'
  );
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState<1 | 1.25 | 1.5>(1);
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(
    typeof initialPersisted.voiceEnabled === 'boolean' ? initialPersisted.voiceEnabled : true
  );
  const [captionsEnabled, setCaptionsEnabled] = useState<boolean>(
    typeof initialPersisted.captionsEnabled === 'boolean' ? initialPersisted.captionsEnabled : true
  );
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [exporting, setExporting] = useState<'hd' | 'lite' | null>(null);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [speechSupported] = useState<boolean>(
    () => typeof window !== 'undefined' && 'speechSynthesis' in window
  );
  const [mediaRecorderSupported] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') return false;
    const testCanvas = document.createElement('canvas');
    return typeof testCanvas.captureStream === 'function';
  });

  const playerWrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastSpokenChapterRef = useRef<string | null>(null);
  const cancelExportRef = useRef(false);

  const activeChapters = useMemo(() => {
    return TUTORIAL_CHAPTERS.filter((ch) => ch.trackTags.includes(track));
  }, [track]);

  const chapterTimeline = useMemo(() => {
    let acc = 0;
    return activeChapters.map((ch) => {
      const start = acc;
      acc += ch.durationSec;
      return { chapter: ch, start, end: acc };
    });
  }, [activeChapters]);

  const totalDuration = useMemo(() => {
    return activeChapters.reduce((sum, ch) => sum + ch.durationSec, 0);
  }, [activeChapters]);

  const [currentTime, setCurrentTime] = useState<number>(() => {
    if (typeof initialPersisted.currentTime === 'number' && initialPersisted.currentTime > 0) {
      return Math.min(initialPersisted.currentTime, totalDuration);
    }
    return 0;
  });

  // Monitor network quality changes & reduced motion live
  useEffect(() => {
    const updateTelemetry = () => setTelemetry(readNetworkTelemetry());
    const nav = navigator as Navigator & {
      connection?: {
        addEventListener?: (t: string, fn: () => void) => void;
        removeEventListener?: (t: string, fn: () => void) => void;
      };
    };
    nav.connection?.addEventListener?.('change', updateTelemetry);
    const mq =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    mq?.addEventListener?.('change', updateTelemetry);
    return () => {
      nav.connection?.removeEventListener?.('change', updateTelemetry);
      mq?.removeEventListener?.('change', updateTelemetry);
    };
  }, []);

  const networkIsWeak = useMemo(() => {
    if (!isOnline || isLowNetwork || telemetry.saveData) return true;
    if (telemetry.effectiveType === 'slow-2g' || telemetry.effectiveType === '2g' || telemetry.effectiveType === '3g') {
      return true;
    }
    if (telemetry.downlinkMbps !== null && telemetry.downlinkMbps < 1.5) return true;
    if (telemetry.rttMs !== null && telemetry.rttMs > 400) return true;
    return false;
  }, [isOnline, isLowNetwork, telemetry]);

  const resolvedMode: ResolvedPlaybackMode = useMemo(() => {
    if (qualityMode !== 'auto') return qualityMode;
    if (!isOnline || telemetry.reducedMotion || telemetry.effectiveType === 'slow-2g' || telemetry.effectiveType === '2g') {
      return 'slide';
    }
    if (networkIsWeak) {
      return 'lite';
    }
    return 'hd';
  }, [qualityMode, isOnline, telemetry.reducedMotion, telemetry.effectiveType, networkIsWeak]);

  const currentSlice = useMemo(() => {
    const found =
      chapterTimeline.find((s) => currentTime >= s.start && currentTime < s.end) ||
      chapterTimeline[chapterTimeline.length - 1];
    return found;
  }, [chapterTimeline, currentTime]);

  const currentChapter = currentSlice.chapter;
  const currentChapterIndex = activeChapters.findIndex((c) => c.id === currentChapter.id);
  const chapterElapsed = Math.max(0, currentTime - currentSlice.start);
  const chapterProgress = Math.min(1, chapterElapsed / currentChapter.durationSec);

  // Persist user progress offline-safely so reconnects/reloads resume at exact chapter/time
  useEffect(() => {
    savePersistedState({
      track,
      qualityMode,
      captionsEnabled,
      voiceEnabled,
      chapterId: currentChapter.id,
      currentTime: Math.round(currentTime * 10) / 10,
    });
  }, [track, qualityMode, captionsEnabled, voiceEnabled, currentChapter.id, currentTime]);

  const stopSpeech = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    lastSpokenChapterRef.current = null;
  }, []);

  const speakChapter = useCallback(
    (ch: TutorialChapter) => {
      if (!voiceEnabled || !speechSupported) return;
      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(ch.narration);
        utterance.rate = speed;
        utterance.pitch = 1;
        window.speechSynthesis.speak(utterance);
        lastSpokenChapterRef.current = ch.id;
      } catch {
        // Ignore browser speech synthesis failures cleanly
      }
    },
    [voiceEnabled, speed, speechSupported]
  );

  useEffect(() => {
    if (!isPlaying || !voiceEnabled) {
      stopSpeech();
      return;
    }
    if (lastSpokenChapterRef.current !== currentChapter.id) {
      speakChapter(currentChapter);
    }
  }, [isPlaying, voiceEnabled, currentChapter, speakChapter, stopSpeech]);

  useEffect(() => {
    return () => {
      stopSpeech();
    };
  }, [stopSpeech]);

  // Adaptive Playback Timer:
  // - HD uses smooth requestAnimationFrame (~60fps)
  // - Lite throttles to ~8fps (125ms interval) to save CPU & battery on weak devices
  // - Slide Reader ticks cleanly at 250ms with zero canvas GPU drawing
  useEffect(() => {
    if (!isPlaying) return;

    if (resolvedMode === 'hd') {
      let lastTs = performance.now();
      let rafId = 0;
      const tick = (now: number) => {
        const dt = ((now - lastTs) / 1000) * speed;
        lastTs = now;
        setCurrentTime((prev) => {
          const next = prev + dt;
          if (next >= totalDuration) {
            setIsPlaying(false);
            stopSpeech();
            return totalDuration;
          }
          return next;
        });
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
      return () => cancelAnimationFrame(rafId);
    }

    const intervalMs = resolvedMode === 'lite' ? 125 : 250;
    let lastTs = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const dt = ((now - lastTs) / 1000) * speed;
      lastTs = now;
      setCurrentTime((prev) => {
        const next = prev + dt;
        if (next >= totalDuration) {
          setIsPlaying(false);
          stopSpeech();
          return totalDuration;
        }
        return next;
      });
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [isPlaying, resolvedMode, speed, totalDuration, stopSpeech]);

  // Render canvas when in HD or Lite Canvas mode
  useEffect(() => {
    if (resolvedMode === 'slide') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const isLite = resolvedMode === 'lite';
    const targetW = isLite ? CANVAS_WIDTH / 2 : CANVAS_WIDTH;
    const targetH = isLite ? CANVAS_HEIGHT / 2 : CANVAS_HEIGHT;
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    renderTutorialFrame(
      ctx,
      currentChapter,
      chapterProgress,
      captionsEnabled,
      brandName,
      isLite ? 0.5 : 1,
      isLite
    );
  }, [resolvedMode, currentChapter, chapterProgress, captionsEnabled, brandName]);

  const handleTogglePlay = () => {
    if (currentTime >= totalDuration) {
      setCurrentTime(0);
      setIsPlaying(true);
      return;
    }
    setIsPlaying((prev) => !prev);
  };

  const handleSelectChapter = (idx: number, autoplay = true) => {
    const target = chapterTimeline[idx];
    if (!target) return;
    stopSpeech();
    setCurrentTime(target.start + 0.01);
    if (autoplay) {
      setIsPlaying(true);
    }
  };

  const handleTrackChange = (nextTrack: TutorialTrack) => {
    stopSpeech();
    setIsPlaying(false);
    setCurrentTime(0);
    setTrack(nextTrack);
  };

  const handleToggleFullscreen = async () => {
    const el = playerWrapperRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      await el.requestFullscreen?.().catch(() => {});
      setIsFullscreen(true);
    } else {
      await document.exitFullscreen?.().catch(() => {});
      setIsFullscreen(false);
    }
  };

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const handleDownloadOfflineGuide = () => {
    const trackLabel =
      track === 'all' ? 'Complete Guide' : track === 'agency' ? 'Agency Console' : 'Client Portal';
    const html = buildOfflineHtmlGuide(activeChapters, brandName, trackLabel);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `webmanager-pro-offline-guide-${track}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setExportMessage(
      `Saved ${activeChapters.length}-step Offline Interactive Guide (.html, ${Math.round(blob.size / 1024)} KB) — works with zero internet on any phone or desktop.`
    );
  };

  const handleExportVideo = async (preset: 'hd' | 'lite') => {
    if (exporting) return;
    if (!mediaRecorderSupported) {
      setExportMessage(
        'Browser WebM video recording is unavailable here. Use "Save Offline Guide (.html)" for an instant < 40 KB offline walkthrough.'
      );
      return;
    }

    const isLiteExport = preset === 'lite';
    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = isLiteExport ? 640 : CANVAS_WIDTH;
    exportCanvas.height = isLiteExport ? 360 : CANVAS_HEIGHT;
    const ctx = exportCanvas.getContext('2d');
    if (!ctx) {
      setExportMessage('Canvas video recording is unavailable in this browser.');
      return;
    }

    cancelExportRef.current = false;
    setExporting(preset);
    setExportProgress(0);
    setExportMessage(
      isLiteExport
        ? `Rendering Low-Data 360p walkthrough video (${activeChapters.length} steps)...`
        : `Rendering HD 720p walkthrough video (${activeChapters.length} steps)...`
    );
    setIsPlaying(false);
    stopSpeech();

    const fps = isLiteExport ? 12 : 24;
    const stream = exportCanvas.captureStream(fps);
    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : 'video/webm';
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: isLiteExport ? 380_000 : 1_800_000,
    });

    const chunks: Blob[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    const donePromise = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });

    recorder.start(250);

    const secPerChapter = isLiteExport ? 2.5 : 3.2;
    const totalFrames = activeChapters.length * Math.round(secPerChapter * fps);
    let frame = 0;

    for (const ch of activeChapters) {
      const chFrames = Math.round(secPerChapter * fps);
      for (let f = 0; f < chFrames; f += 1) {
        if (cancelExportRef.current) break;
        renderTutorialFrame(
          ctx,
          ch,
          f / chFrames,
          captionsEnabled,
          brandName,
          isLiteExport ? 0.5 : 1,
          isLiteExport
        );
        frame += 1;
        setExportProgress(Math.min(100, Math.round((frame / totalFrames) * 100)));
        await new Promise((r) => setTimeout(r, 1000 / fps));
      }
      if (cancelExportRef.current) break;
    }

    recorder.stop();
    await donePromise;

    if (!cancelExportRef.current && chunks.length > 0) {
      const blob = new Blob(chunks, { type: 'video/webm' });
      const sizeLabel =
        blob.size > 1024 * 1024
          ? `${(blob.size / (1024 * 1024)).toFixed(1)} MB`
          : `${Math.round(blob.size / 1024)} KB`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `webmanager-pro-tutorial-${track}-${preset}.webm`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setExportMessage(
        `${activeChapters.length}-step ${isLiteExport ? 'Low-Data (360p)' : 'HD (720p)'} tutorial video downloaded (${sizeLabel}).`
      );
    } else {
      setExportMessage('Video export cancelled.');
    }

    setExporting(null);
  };

  const targetActionPath =
    mode === 'admin'
      ? currentChapter.adminPath
      : mode === 'client'
      ? currentChapter.clientPath
      : currentChapter.publicPath;

  const networkSummaryText = !isOnline
    ? 'Offline Mode · Cached interactive player active'
    : networkIsWeak
    ? `Weak Network (${telemetry.effectiveType.toUpperCase()}${telemetry.saveData ? ' · Data Saver' : ''}) · Low-bandwidth optimization enabled`
    : `Connected · Streaming-free in-browser playback (0 KB video bandwidth)`;

  return (
    <div className="space-y-5">
      {/* Track Filter & Adaptive Network / Export Bar */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="inline-flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'all', label: `Complete Guide (${TUTORIAL_CHAPTERS.length} Steps)` },
              {
                id: 'agency',
                label: `Agency Console (${TUTORIAL_CHAPTERS.filter((c) => c.trackTags.includes('agency')).length} Steps)`,
              },
              { id: 'client', label: 'Client Portal & Billing' },
            ] as const
          ).map((item) => {
            const active = track === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleTrackChange(item.id)}
                className={`px-3.5 py-2 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Quality / Bandwidth Selector */}
          <div
            role="group"
            aria-label="Playback bandwidth mode"
            className="inline-flex items-center rounded-lg border border-slate-300 bg-white p-0.5"
          >
            {(
              [
                { id: 'auto', label: 'Auto' },
                { id: 'hd', label: 'HD' },
                { id: 'lite', label: 'Low-Data' },
                { id: 'slide', label: 'Slide Reader' },
              ] as const
            ).map((opt) => {
              const selected = qualityMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setQualityMode(opt.id)}
                  className={`px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                    selected
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {exporting ? (
            <div className="flex items-center gap-2.5">
              <span className="text-xs font-mono tabular-nums text-slate-700">
                Rendering {exportProgress}%
              </span>
              <button
                type="button"
                onClick={() => {
                  cancelExportRef.current = true;
                }}
                className="px-3 py-1.5 text-xs font-semibold text-rose-700 border border-rose-300 rounded-lg hover:bg-rose-50 whitespace-nowrap"
              >
                Cancel
              </button>
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={handleDownloadOfflineGuide}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 whitespace-nowrap shrink-0"
              >
                <FileDown className="w-3.5 h-3.5" />
                <span>Offline Guide (.html)</span>
              </button>

              {mediaRecorderSupported && (
                <>
                  <button
                    type="button"
                    onClick={() => handleExportVideo('lite')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Lite Video (360p)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExportVideo('hd')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>HD Video (.webm)</span>
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </div>

      {/* Network & Zero-Bandwidth Status Strip (Clean Metadata Line, Zero Pills) */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 border-b border-slate-200 pb-3">
        <div className="flex items-center gap-2 font-mono">
          {!isOnline ? (
            <WifiOff className="w-3.5 h-3.5 text-amber-600 shrink-0" />
          ) : networkIsWeak ? (
            <Zap className="w-3.5 h-3.5 text-amber-600 shrink-0" />
          ) : (
            <Wifi className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          )}
          <span>{networkSummaryText}</span>
        </div>
        <div className="font-mono tabular-nums text-slate-500">
          Mode: {resolvedMode === 'slide' ? 'Slide Reader (0 GPU)' : resolvedMode === 'lite' ? 'Low-Data 360p · 8fps' : 'Full HD 720p · 60fps'} · Progress auto-saved locally
        </div>
      </div>

      {exportMessage && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-700 flex items-center justify-between gap-4">
          <span>{exportMessage}</span>
          <button
            type="button"
            onClick={() => setExportMessage(null)}
            className="text-slate-500 hover:text-slate-900 font-medium shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Video Player & Chapter Rail Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 space-y-4">
          <div
            ref={playerWrapperRef}
            className="rounded-xl border border-slate-200 bg-slate-950 overflow-hidden shadow-sm"
          >
            {resolvedMode === 'slide' ? (
              /* Ultra-Lightweight Interactive Slide Reader (Zero Video/Canvas Overhead) */
              <div
                onClick={handleTogglePlay}
                role="region"
                aria-label="Interactive slide walkthrough"
                className="relative aspect-video bg-slate-950 text-white p-5 sm:p-8 flex flex-col justify-between cursor-pointer select-none overflow-y-auto"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                  <span className="text-xs font-mono font-semibold text-blue-300">
                    STEP {currentChapter.number} OF {TUTORIAL_CHAPTERS.length} · {currentChapter.audience.toUpperCase()}
                  </span>
                  <span className="text-xs font-mono text-slate-400">
                    {brandName} · Slide Reader
                  </span>
                </div>

                <div className="my-auto py-3 space-y-4">
                  <div>
                    <h3 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
                      {currentChapter.title}
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-300 mt-1">
                      {currentChapter.subtitle}
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {currentChapter.slideRows.map((row, idx) => {
                      const activeBorder =
                        row.accent === 'green'
                          ? 'border-emerald-700/60 bg-emerald-950/30'
                          : row.accent === 'amber'
                          ? 'border-amber-700/60 bg-amber-950/30'
                          : row.accent === 'blue'
                          ? 'border-blue-700/60 bg-blue-950/30'
                          : 'border-slate-800 bg-slate-900/70';
                      const highlight = Math.floor(chapterProgress * 3) === idx;
                      return (
                        <div
                          key={row.label}
                          className={`rounded-lg border p-3 transition-colors ${activeBorder} ${
                            highlight ? 'ring-1 ring-blue-400' : ''
                          }`}
                        >
                          <p className="text-[11px] font-mono uppercase text-slate-400 flex items-center gap-1.5">
                            {currentChapter.sceneType === 'databases' && idx === 0 && (
                              <Database className="w-3 h-3 text-emerald-400" />
                            )}
                            {currentChapter.sceneType === 'guardian' && idx === 1 && (
                              <ShieldCheck className="w-3 h-3 text-emerald-400" />
                            )}
                            <span>{row.label}</span>
                          </p>
                          <p className="text-xs sm:text-sm font-medium text-white mt-1 leading-snug">
                            {row.value}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {captionsEnabled && (
                  <div className="rounded-lg bg-slate-900/95 border border-slate-700 px-4 py-2.5 text-center text-xs sm:text-sm text-slate-100">
                    {currentChapter.captions[chapterProgress < 0.5 ? 0 : 1] || currentChapter.narration}
                  </div>
                )}

                {!isPlaying && currentTime === 0 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleTogglePlay();
                    }}
                    aria-label="Play slide walkthrough"
                    className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/55 hover:bg-slate-950/40 transition-colors group"
                  >
                    <span className="w-16 h-16 rounded-full bg-white text-slate-900 flex items-center justify-center shadow-lg group-hover:scale-105 transition-transform">
                      <Play className="w-7 h-7 ml-0.5 fill-slate-900" />
                    </span>
                    <span className="mt-3 text-sm font-semibold text-white">
                      Start {activeChapters.length}-Step Low-Bandwidth Walkthrough ({formatTimer(totalDuration)})
                    </span>
                  </button>
                )}
              </div>
            ) : (
              <div className="relative aspect-video bg-slate-950">
                <canvas
                  ref={canvasRef}
                  width={resolvedMode === 'lite' ? CANVAS_WIDTH / 2 : CANVAS_WIDTH}
                  height={resolvedMode === 'lite' ? CANVAS_HEIGHT / 2 : CANVAS_HEIGHT}
                  onClick={handleTogglePlay}
                  className="w-full h-full block cursor-pointer"
                />

                {!isPlaying && currentTime === 0 && (
                  <button
                    type="button"
                    onClick={handleTogglePlay}
                    aria-label="Play video tutorial"
                    className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/45 hover:bg-slate-950/35 transition-colors group"
                  >
                    <span className="w-16 h-16 rounded-full bg-white text-slate-900 flex items-center justify-center shadow-lg group-hover:scale-105 transition-transform">
                      <Play className="w-7 h-7 ml-0.5 fill-slate-900" />
                    </span>
                    <span className="mt-3 text-sm font-semibold text-white px-4 text-center">
                      Play {activeChapters.length}-Step Video Tutorial ({formatTimer(totalDuration)})
                    </span>
                  </button>
                )}
              </div>
            )}

            {/* Scrubber & Controls */}
            <div className="bg-slate-900 border-t border-slate-800 px-4 py-3 space-y-2.5 text-white">
              <div className="space-y-1.5">
                <input
                  type="range"
                  min={0}
                  max={totalDuration}
                  step={0.1}
                  value={Math.min(currentTime, totalDuration)}
                  onChange={(e) => {
                    stopSpeech();
                    setCurrentTime(Number(e.target.value));
                  }}
                  aria-label="Video timeline"
                  className="w-full accent-blue-500 cursor-pointer h-1.5"
                />
                <div
                  className="grid gap-1"
                  style={{
                    gridTemplateColumns: `repeat(${activeChapters.length}, minmax(0, 1fr))`,
                  }}
                >
                  {chapterTimeline.map((slice, idx) => {
                    const isCurrent = slice.chapter.id === currentChapter.id;
                    return (
                      <button
                        key={slice.chapter.id}
                        type="button"
                        onClick={() => handleSelectChapter(idx)}
                        title={`${slice.chapter.number}. ${slice.chapter.title}`}
                        className={`text-center text-[11px] font-mono tabular-nums px-1 py-0.5 rounded transition-colors ${
                          isCurrent
                            ? 'bg-slate-800 text-blue-300 font-semibold'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {slice.chapter.number}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleTogglePlay}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white text-slate-900 text-xs font-semibold hover:bg-slate-100 whitespace-nowrap"
                  >
                    {isPlaying ? (
                      <>
                        <Pause className="w-3.5 h-3.5" />
                        <span>Pause</span>
                      </>
                    ) : currentTime >= totalDuration ? (
                      <>
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Replay</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5" />
                        <span>Play</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSelectChapter(Math.max(0, currentChapterIndex - 1))}
                    disabled={currentChapterIndex === 0}
                    aria-label="Previous step"
                    className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 disabled:opacity-40"
                  >
                    <SkipBack className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleSelectChapter(
                        Math.min(activeChapters.length - 1, currentChapterIndex + 1)
                      )
                    }
                    disabled={currentChapterIndex >= activeChapters.length - 1}
                    aria-label="Next step"
                    className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 disabled:opacity-40"
                  >
                    <SkipForward className="w-4 h-4" />
                  </button>

                  <span className="ml-2 text-xs font-mono tabular-nums text-slate-300">
                    {formatTimer(currentTime)} / {formatTimer(totalDuration)}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (!speechSupported) return;
                      const next = !voiceEnabled;
                      setVoiceEnabled(next);
                      if (!next) stopSpeech();
                      else if (isPlaying) speakChapter(currentChapter);
                    }}
                    disabled={!speechSupported}
                    title={
                      speechSupported
                        ? 'Toggle voiceover narration'
                        : 'Browser voiceover unavailable — captions active'
                    }
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border ${
                      voiceEnabled && speechSupported
                        ? 'border-slate-700 text-slate-200 hover:bg-slate-800'
                        : 'border-slate-800 text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    {voiceEnabled && speechSupported ? (
                      <Volume2 className="w-3.5 h-3.5" />
                    ) : (
                      <VolumeX className="w-3.5 h-3.5" />
                    )}
                    <span>{speechSupported ? 'Voiceover' : 'Captioned Only'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setCaptionsEnabled((v) => !v)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border ${
                      captionsEnabled
                        ? 'border-slate-700 text-slate-200 hover:bg-slate-800'
                        : 'border-slate-800 text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    <Captions className="w-3.5 h-3.5" />
                    <span>Captions</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setSpeed((s) => (s === 1 ? 1.25 : s === 1.25 ? 1.5 : 1))
                    }
                    className="px-2.5 py-1.5 rounded-lg text-xs font-mono font-semibold border border-slate-700 text-slate-200 hover:bg-slate-800 tabular-nums"
                  >
                    {speed}x
                  </button>

                  <button
                    type="button"
                    onClick={handleToggleFullscreen}
                    aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                    className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800"
                  >
                    {isFullscreen ? (
                      <Minimize2 className="w-4 h-4" />
                    ) : (
                      <Maximize2 className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Active Chapter Transcript & Key Points */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
              <div>
                <p className="text-xs font-mono font-semibold text-blue-700">
                  Step {currentChapter.number} · {currentChapter.audience} · Starts at{' '}
                  {formatTimer(currentSlice.start)}
                </p>
                <h2 className="text-lg font-bold text-slate-900 mt-0.5">
                  {currentChapter.title}
                </h2>
              </div>
              <Link
                to={targetActionPath}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-900 border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <span>{currentChapter.actionLabel}</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </Link>
            </div>

            <p className="text-sm text-slate-700 leading-relaxed">{currentChapter.narration}</p>

            <ul className="space-y-2 pt-1">
              {currentChapter.bullets.map((pt) => (
                <li key={pt} className="flex items-start gap-2.5 text-sm text-slate-700">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>{pt}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        {/* Timestamped Step-by-Step Chapter Index */}
        <div className="lg:col-span-4 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Step-by-Step Sections</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Jump straight to any section — works offline
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-600">
              {activeChapters.length} steps
            </span>
          </div>

          <div className="divide-y divide-slate-200 max-h-[680px] overflow-y-auto">
            {chapterTimeline.map((slice, idx) => {
              const ch = slice.chapter;
              const isCurrent = ch.id === currentChapter.id;
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => handleSelectChapter(idx)}
                  className={`w-full text-left px-5 py-3.5 transition-colors ${
                    isCurrent ? 'bg-slate-50' : 'hover:bg-slate-50/70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-mono tabular-nums text-slate-500 mb-0.5">
                    <span className={isCurrent ? 'text-blue-700 font-semibold' : ''}>
                      {ch.number} · {ch.audience}
                    </span>
                    <span>{formatTimer(slice.start)}</span>
                  </div>
                  <p className="text-sm font-semibold text-slate-900">{ch.title}</p>
                  <p className="text-xs text-slate-600 mt-0.5 line-clamp-2 leading-relaxed">
                    {ch.subtitle}
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
