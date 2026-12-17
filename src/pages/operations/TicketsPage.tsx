import React, { useCallback, useEffect, useState } from 'react';
import { LifeBuoy, Lock, Plus, Send, X } from 'lucide-react';
import { DashboardLayout } from '../../components/layouts/DashboardLayout.tsx';
import { StatusText } from '../../components/common/StatusText.tsx';
import { useAuth } from '../../context/AuthContext.tsx';
import { apiRequest } from '../../services/api.ts';
import type {
  ClientRecord,
  SupportTicketRecord,
  TicketMessageRecord,
} from '../../types/index.ts';

export function TicketsPage() {
  const { isAdminOrStaff } = useAuth();
  const [tickets, setTickets] = useState<SupportTicketRecord[]>([]);
  const [clients, setClients] = useState<ClientRecord[]>([]);
  const [selectedTicket, setSelectedTicket] = useState<SupportTicketRecord | null>(null);
  const [messages, setMessages] = useState<TicketMessageRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // New ticket modal
  const [showNew, setShowNew] = useState(false);
  const [subject, setSubject] = useState('');
  const [category, setCategory] = useState('general');
  const [priority, setPriority] = useState<'low' | 'normal' | 'high' | 'urgent'>('normal');
  const [clientId, setClientId] = useState('');
  const [body, setBody] = useState('');
  const [escalate, setEscalate] = useState(false);
  const [creating, setCreating] = useState(false);

  // Reply box
  const [replyText, setReplyText] = useState('');
  const [isInternalNote, setIsInternalNote] = useState(false);
  const [nextStatus, setNextStatus] = useState<string>('');
  const [sendingReply, setSendingReply] = useState(false);

  const loadTickets = useCallback(async () => {
    try {
      const [rows, clis] = await Promise.all([
        apiRequest<SupportTicketRecord[]>('/api/tickets'),
        isAdminOrStaff
          ? apiRequest<ClientRecord[]>('/api/clients').catch(() => [] as ClientRecord[])
          : Promise.resolve([] as ClientRecord[]),
      ]);
      setTickets(rows);
      setClients(clis);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load support tickets.');
    } finally {
      setLoading(false);
    }
  }, [isAdminOrStaff]);

  useEffect(() => {
    loadTickets();
  }, [loadTickets]);

  const openThread = async (ticket: SupportTicketRecord) => {
    setSelectedTicket(ticket);
    setNextStatus(ticket.status);
    try {
      const res = await apiRequest<{
        ticket: SupportTicketRecord;
        messages: TicketMessageRecord[];
      }>(`/api/tickets/${ticket.id}`);
      setSelectedTicket(res.ticket);
      setMessages(res.messages);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load ticket conversation.');
    }
  };

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError(null);
    try {
      const created = await apiRequest<SupportTicketRecord>('/api/tickets', {
        method: 'POST',
        body: JSON.stringify({
          subject,
          message: body,
          category,
          priority,
          clientId: clientId || undefined,
          escalatedToPlatform: isAdminOrStaff ? escalate : false,
        }),
      });
      setShowNew(false);
      setSubject('');
      setBody('');
      await loadTickets();
      await openThread(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create ticket.');
    } finally {
      setCreating(false);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTicket || !replyText.trim()) return;
    setSendingReply(true);
    setError(null);
    try {
      await apiRequest(`/api/tickets/${selectedTicket.id}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          message: replyText,
          isInternalNote: isAdminOrStaff ? isInternalNote : false,
          status: isAdminOrStaff && nextStatus ? nextStatus : undefined,
        }),
      });
      setReplyText('');
      setIsInternalNote(false);
      await loadTickets();
      await openThread(selectedTicket);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to post reply.');
    } finally {
      setSendingReply(false);
    }
  };

  const handleUpdateTicketStatus = async (status: string) => {
    if (!selectedTicket || !isAdminOrStaff) return;
    try {
      const updated = await apiRequest<SupportTicketRecord>(`/api/tickets/${selectedTicket.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setSelectedTicket(updated);
      await loadTickets();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update ticket status.');
    }
  };

  return (
    <DashboardLayout
      breadcrumbs={[
        { label: isAdminOrStaff ? 'Agency Console' : 'Client Portal', to: isAdminOrStaff ? '/dashboard' : '/portal' },
        { label: 'Support Tickets' },
      ]}
      action={
        <button
          type="button"
          onClick={() => setShowNew(true)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New Ticket</span>
        </button>
      }
    >
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Support Desk &amp; Ticket Threads</h1>
          <p className="text-sm text-slate-600 mt-1">
            {isAdminOrStaff
              ? 'Respond to client support tickets, collaborate with internal staff notes, or escalate platform issues.'
              : 'Open support tickets and track direct conversations with your website management team.'}
          </p>
        </div>

        {error && (
          <div className="p-3 rounded-lg border border-red-200 bg-red-50 text-sm text-red-700">{error}</div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Ticket List */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900">Tickets ({tickets.length})</h2>
            </div>
            {loading ? (
              <div className="p-6 text-sm text-slate-500">Loading tickets…</div>
            ) : tickets.length === 0 ? (
              <div className="p-8 text-center space-y-3">
                <LifeBuoy className="w-8 h-8 text-slate-400 mx-auto" />
                <p className="text-sm text-slate-600">No support tickets found.</p>
                <button type="button" onClick={() => setShowNew(true)} className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg">
                  Open First Ticket
                </button>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-[540px] overflow-y-auto">
                {tickets.map((t) => {
                  const active = selectedTicket?.id === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => openThread(t)}
                      className={`w-full text-left p-4 space-y-1.5 transition-colors ${
                        active ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-900 truncate">{t.subject}</span>
                        <StatusText status={t.status} />
                      </div>
                      <p className="text-xs text-slate-500 line-clamp-1">{t.message}</p>
                      <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
                        <span className="uppercase">{t.priority} · {t.category}</span>
                        <span>{new Date(t.updatedAt).toLocaleDateString()}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Conversation Thread */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl flex flex-col min-h-[460px]">
            {!selectedTicket ? (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-xs text-slate-500 space-y-2">
                <LifeBuoy className="w-8 h-8 text-slate-300" />
                <p>Select a ticket from the list to view conversation replies and status updates.</p>
              </div>
            ) : (
              <>
                <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-base font-bold text-slate-900 truncate">{selectedTicket.subject}</h3>
                    <p className="text-xs font-mono text-slate-500">
                      {selectedTicket.category} · Priority: {selectedTicket.priority}
                      {selectedTicket.escalatedToPlatform ? ' · Escalated to Platform' : ''}
                    </p>
                  </div>
                  {isAdminOrStaff ? (
                    <select
                      value={selectedTicket.status}
                      onChange={(e) => handleUpdateTicketStatus(e.target.value)}
                      className="px-2.5 py-1.5 text-xs font-semibold border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="open">Open</option>
                      <option value="in_progress">In Progress</option>
                      <option value="resolved">Resolved</option>
                      <option value="closed">Closed</option>
                    </select>
                  ) : (
                    <StatusText status={selectedTicket.status} />
                  )}
                </div>

                <div className="flex-1 p-5 space-y-3 overflow-y-auto max-h-[380px] bg-slate-50/40">
                  {messages.map((msg) => (
                    <div
                      key={msg.id}
                      className={`p-3.5 rounded-xl border text-xs space-y-1 ${
                        msg.isInternalNote
                          ? 'bg-amber-50 border-amber-200'
                          : 'bg-white border-slate-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 inline-flex items-center gap-1.5">
                          <span>{msg.authorName}</span>
                          <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 bg-slate-100 rounded text-slate-600">
                            {msg.authorRole.replace('_', ' ')}
                          </span>
                          {msg.isInternalNote && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-800">
                              <Lock className="w-3 h-3" /> Internal Staff Note
                            </span>
                          )}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          {new Date(msg.createdAt).toLocaleString()}
                        </span>
                      </div>
                      <p className="text-slate-700 whitespace-pre-wrap">{msg.message}</p>
                    </div>
                  ))}
                </div>

                <form onSubmit={handleSendReply} className="p-4 border-t border-slate-200 space-y-2.5 bg-white rounded-b-xl">
                  <textarea
                    rows={2}
                    required
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder={isInternalNote ? 'Write a private staff note (hidden from clients)…' : 'Write your reply…'}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    {isAdminOrStaff ? (
                      <label className="flex items-center gap-2 text-xs text-amber-800 font-medium">
                        <input
                          type="checkbox"
                          checked={isInternalNote}
                          onChange={(e) => setIsInternalNote(e.target.checked)}
                          className="rounded border-amber-300"
                        />
                        <span>Internal Staff Note only</span>
                      </label>
                    ) : (
                      <span />
                    )}
                    <button
                      type="submit"
                      disabled={sendingReply}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>{sendingReply ? 'Sending…' : 'Send Reply'}</span>
                    </button>
                  </div>
                </form>
              </>
            )}
          </div>
        </div>
      </div>

      {showNew && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40">
          <div className="w-full max-w-lg bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">Open Support Ticket</h2>
              <button type="button" onClick={() => setShowNew(false)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateTicket} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Subject</label>
                <input type="text" required value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="SSL renewal or DNS cutover help" className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                  <select value={category} onChange={(e) => setCategory(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
                    <option value="general">General Support</option>
                    <option value="hosting">Hosting / Server</option>
                    <option value="domain">Domain / DNS</option>
                    <option value="billing">Billing &amp; Invoices</option>
                    <option value="security">Security</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Priority</label>
                  <select value={priority} onChange={(e) => setPriority(e.target.value as typeof priority)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
                    <option value="low">Low</option>
                    <option value="normal">Normal</option>
                    <option value="high">High</option>
                    <option value="urgent">Urgent</option>
                  </select>
                </div>
              </div>
              {isAdminOrStaff && clients.length > 0 && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Related Client (Optional)</label>
                  <select value={clientId} onChange={(e) => setClientId(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white">
                    <option value="">Workspace Internal</option>
                    {clients.map((c) => (<option key={c.id} value={c.id}>{c.businessName}</option>))}
                  </select>
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Details</label>
                <textarea rows={4} required value={body} onChange={(e) => setBody(e.target.value)} placeholder="Describe the issue, affected website, or expected behavior..." className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg" />
              </div>
              {isAdminOrStaff && (
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input type="checkbox" checked={escalate} onChange={(e) => setEscalate(e.target.checked)} className="rounded border-slate-300" />
                  <span>Escalate ticket to WebManager Pro Platform Support</span>
                </label>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowNew(false)} className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg">Cancel</button>
                <button type="submit" disabled={creating} className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50">
                  {creating ? 'Submitting…' : 'Submit Ticket'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </DashboardLayout>
  );
}
