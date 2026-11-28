import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Mail, MessageSquare, RefreshCw, Send } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';

interface NotificationLogRow {
  id: number;
  student_id: number;
  admission_number: string;
  student_name: string;
  parent_name: string | null;
  channel: 'EMAIL' | 'SMS' | 'WHATSAPP';
  recipient: string;
  status: 'PENDING' | 'SENT' | 'FAILED';
  provider_message_id: string | null;
  error_message: string | null;
  sent_at: string;
  retry_count: number;
}

interface ProviderStatus {
  email: { configured: boolean; host: string; from: string };
  sms: { configured: boolean; provider: string; senderId: string };
  whatsapp: { configured: boolean; phoneNumberIdSet: boolean };
}

export function ParentNotificationsModule() {
  const [exams, setExams] = useState<Array<{ id: number; name: string; status: string; academic_year_name: string }>>([]);
  const [examId, setExamId] = useState<number | ''>('');
  const [channel, setChannel] = useState<'EMAIL' | 'SMS' | 'WHATSAPP'>('EMAIL');
  const [logs, setLogs] = useState<NotificationLogRow[]>([]);
  const [providers, setProviders] = useState<ProviderStatus | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<{ examinations: typeof exams }>('/api/examinations')
      .then((res) => {
        setExams(res.examinations);
        const published = res.examinations.find((e) => e.status === 'PUBLISHED') || res.examinations[0];
        if (published) setExamId(published.id);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Unable to load examinations.');
      });
  }, []);

  async function loadLogs() {
    if (!examId) return;
    try {
      const res = await apiRequest<{ logs: NotificationLogRow[]; providers: ProviderStatus }>(
        `/api/examinations/${examId}/notifications`
      );
      setLogs(res.logs);
      setProviders(res.providers);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to load notifications.');
    }
  }

  useEffect(() => {
    void loadLogs();
  }, [examId]);

  const selectedExam = exams.find((e) => e.id === examId);
  const isPublished = selectedExam?.status === 'PUBLISHED';

  async function handleBulkSend() {
    if (!examId) return;
    setSending(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        sentCount: number;
        failedCount: number;
        skippedDuplicate: number;
        skippedNoContact: number;
        errors: string[];
      }>(`/api/examinations/${examId}/notify-parents`, {
        method: 'POST',
        body: { channel },
      });
      setNotice(
        `Dispatch complete: ${res.sentCount} sent, ${res.failedCount} failed, ${res.skippedDuplicate} duplicate(s) prevented, ${res.skippedNoContact} student(s) missing parent ${channel} contact.`
      );
      if (res.errors.length > 0) {
        setError(`Provider error(s): ${res.errors.join(' | ')}`);
      }
      await loadLogs();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Notification dispatch failed.');
    } finally {
      setSending(false);
    }
  }

  async function handleRetry(logId: number) {
    setError(null);
    try {
      const res = await apiRequest<{ delivered: boolean; error?: string }>(
        `/api/notifications/${logId}/retry`,
        { method: 'POST' }
      );
      if (!res.delivered) {
        setError(res.error || 'Retry failed.');
      } else {
        setNotice('Notification resent successfully.');
      }
      await loadLogs();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Retry failed.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <h1 className="text-xl font-bold text-slate-900">Parent Result Notifications</h1>
        <p className="mt-1 text-sm text-slate-600">
          Send secure report links to registered parents via Email, SMS, or WhatsApp only after results are Approved and Published by the Headmaster.
        </p>

        {/* Provider Status Grid */}
        {providers && (
          <div className="mt-4 grid grid-cols-1 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-3">
            <div className="rounded-lg border border-slate-200 p-3 text-xs">
              <div className="flex items-center justify-between font-semibold text-slate-800">
                <span className="inline-flex items-center gap-1.5">
                  <Mail className="h-3.5 w-3.5" /> Email (SMTP)
                </span>
                <span className={providers.email.configured ? 'text-emerald-700' : 'text-amber-700'}>
                  {providers.email.configured ? 'Configured' : 'Not Configured'}
                </span>
              </div>
              <p className="mt-1 text-slate-500">
                {providers.email.configured ? providers.email.host : 'Set SMTP_HOST, SMTP_USER, SMTP_PASS'}
              </p>
            </div>
            <div className="rounded-lg border border-slate-200 p-3 text-xs">
              <div className="flex items-center justify-between font-semibold text-slate-800">
                <span className="inline-flex items-center gap-1.5">
                  <MessageSquare className="h-3.5 w-3.5" /> SMS Gateway
                </span>
                <span className={providers.sms.configured ? 'text-emerald-700' : 'text-amber-700'}>
                  {providers.sms.configured ? 'Configured' : 'Not Configured'}
                </span>
              </div>
              <p className="mt-1 text-slate-500">
                {providers.sms.configured
                  ? `Provider: ${providers.sms.provider}`
                  : 'Set SMS_PROVIDER & SMS_API_KEY'}
              </p>
            </div>
            <div className="rounded-lg border border-slate-200 p-3 text-xs">
              <div className="flex items-center justify-between font-semibold text-slate-800">
                <span>WhatsApp Cloud API</span>
                <span className={providers.whatsapp.configured ? 'text-emerald-700' : 'text-amber-700'}>
                  {providers.whatsapp.configured ? 'Configured' : 'Not Configured'}
                </span>
              </div>
              <p className="mt-1 text-slate-500">
                {providers.whatsapp.configured
                  ? 'Meta Graph API Ready'
                  : 'Set WHATSAPP_TOKEN & PHONE_NUMBER_ID'}
              </p>
            </div>
          </div>
        )}

        <div className="mt-4 flex flex-col gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-end">
          <div className="flex-1">
            <label className="mb-1 block text-xs font-semibold text-slate-700">Examination</label>
            <select
              value={examId}
              onChange={(e) => setExamId(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              {exams.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  {ex.name} ({ex.academic_year_name}) — {ex.status}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Channel</label>
            <select
              value={channel}
              onChange={(e) => setChannel(e.target.value as 'EMAIL' | 'SMS' | 'WHATSAPP')}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="EMAIL">Email (Real SMTP)</option>
              <option value="SMS">SMS Gateway</option>
              <option value="WHATSAPP">WhatsApp Cloud API</option>
            </select>
          </div>
          <button
            onClick={() => void handleBulkSend()}
            disabled={!isPublished || sending}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
            {sending ? 'Dispatching...' : 'Send Bulk Result Links'}
          </button>
        </div>

        {selectedExam && !isPublished && (
          <p className="mt-3 text-xs font-semibold text-amber-800">
            Notifications are locked until "{selectedExam.name}" is Approved and Published by the Headmaster.
          </p>
        )}
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3.5 text-sm text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Delivery Log */}
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <h2 className="text-sm font-bold text-slate-900">Notification Delivery Log ({logs.length})</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs text-slate-500">
                <th className="py-2">Time</th>
                <th className="py-2">Student</th>
                <th className="py-2">Parent / Recipient</th>
                <th className="py-2">Channel</th>
                <th className="py-2">Status & Details</th>
                <th className="py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-xs text-slate-500">
                    No parent notifications dispatched for this examination yet.
                  </td>
                </tr>
              ) : (
                logs.map((l) => (
                  <tr key={l.id}>
                    <td className="font-mono-tabular py-2.5 text-xs text-slate-500">{l.sent_at}</td>
                    <td className="py-2.5">
                      <p className="font-medium text-slate-900">{l.student_name}</p>
                      <p className="font-mono-tabular text-xs text-slate-500">{l.admission_number}</p>
                    </td>
                    <td className="py-2.5 text-xs">
                      <p className="font-medium text-slate-800">{l.parent_name || 'Guardian'}</p>
                      <p className="font-mono-tabular text-slate-500">{l.recipient}</p>
                    </td>
                    <td className="py-2.5 text-xs font-semibold text-slate-700">{l.channel}</td>
                    <td className="py-2.5 text-xs">
                      <span
                        className={`font-semibold ${
                          l.status === 'SENT' ? 'text-emerald-800' : 'text-red-700'
                        }`}
                      >
                        {l.status}
                      </span>
                      {l.error_message && (
                        <p className="mt-0.5 text-red-700">{l.error_message}</p>
                      )}
                    </td>
                    <td className="py-2.5 text-right">
                      {l.status === 'FAILED' && (
                        <button
                          onClick={() => void handleRetry(l.id)}
                          className="inline-flex items-center gap-1 rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <RefreshCw className="h-3 w-3" /> Retry
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
