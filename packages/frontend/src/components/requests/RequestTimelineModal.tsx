import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { createPortal } from 'react-dom';
import { CheckCircle2, Clock, History, Loader2, RotateCcw, X } from 'lucide-react';
import api from '@/lib/api';
import { showToast, toastApiError } from '@/utils/toast';
import { useModal } from '@/hooks/useModal';

interface Step { key: string; at: string | null; approximate?: boolean }
interface Timeline { status: string; steps: Step[] }

const LABELS: Record<string, string> = {
  requested: 'requests.timeline_requested',
  approved: 'requests.timeline_approved',
  declined: 'requests.timeline_declined',
  sent: 'requests.timeline_sent',
  available: 'requests.timeline_available',
};

/** What happened to a request and when, plus a retry for failed ones. */
export function RequestTimelineModal({ requestId, title, canApprove, onClose, onChanged }: Readonly<{
  requestId: number;
  title: string;
  canApprove: boolean;
  onClose: () => void;
  onChanged?: () => void;
}>) {
  const { t } = useTranslation();
  const modal = useModal({ open: true, onClose });
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get<Timeline>(`/requests/${requestId}/timeline`);
      setTimeline(data);
      setError(null);
    } catch (err: any) {
      setError(err?.response?.data?.error || t('requests.timeline_failed', 'Could not load the request history'));
    }
  }, [requestId, t]);

  useEffect(() => { void load(); }, [load]);

  const retry = async () => {
    setRetrying(true);
    try {
      await api.post(`/requests/${requestId}/retry`);
      showToast(t('requests.retry_done', 'Request sent again'), 'success');
      onChanged?.();
      onClose();
    } catch (err) {
      toastApiError(err, t('requests.retry_failed', 'Could not retry the request'));
    } finally {
      setRetrying(false);
    }
  };

  return createPortal(
    <div className="modal-overlay z-[60]" onClick={onClose}>
      <div ref={modal.dialogRef} role="dialog" aria-modal="true" aria-labelledby={modal.titleId}
        className="modal-panel p-6 w-full max-w-md" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 id={modal.titleId} className="text-base font-bold text-ndp-text flex items-center gap-2">
            <History className="w-4 h-4 text-ndp-text-muted" />
            {t('requests.timeline_title', 'Request history')}
          </h3>
          <button onClick={onClose} aria-label={t('common.close')} className="text-ndp-text-dim hover:text-ndp-text">
            <X className="w-5 h-5" />
          </button>
        </div>
        <p className="text-sm text-ndp-text-muted mb-4 truncate">{title}</p>

        {error && <p className="text-sm text-ndp-danger">{error}</p>}
        {!timeline && !error && (
          <div className="flex justify-center py-6"><Loader2 className="w-5 h-5 animate-spin text-ndp-text-dim" /></div>
        )}

        {timeline && (
          <ol className="space-y-3">
            {timeline.steps.map((step) => (
              <li key={step.key} className="flex items-start gap-3">
                <span className="mt-0.5 w-6 h-6 rounded-full bg-white/5 flex items-center justify-center flex-shrink-0">
                  {step.at ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> : <Clock className="w-3.5 h-3.5 text-ndp-text-dim" />}
                </span>
                <div className="min-w-0">
                  <p className="text-sm text-ndp-text">{t(LABELS[step.key] ?? step.key, step.key)}</p>
                  <p className="text-xs text-ndp-text-dim">
                    {step.at
                      ? `${new Date(step.at).toLocaleString()}${step.approximate ? ` · ${t('requests.timeline_approx', 'approximate')}` : ''}`
                      : t('requests.timeline_pending', 'pending')}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        )}

        <div className="flex justify-end gap-2 mt-6">
          {timeline?.status === 'failed' && canApprove && (
            <button onClick={() => void retry()} disabled={retrying} className="btn-primary text-sm flex items-center gap-1.5 disabled:opacity-50">
              {retrying ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
              {t('requests.retry', 'Retry')}
            </button>
          )}
          <button onClick={onClose} className="btn-secondary text-sm">{t('common.close')}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
