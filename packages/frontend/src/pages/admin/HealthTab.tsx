import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity, HardDrive, HeartPulse, ListPlus, RefreshCw, Server, Trash2 } from 'lucide-react';
import api from '@/lib/api';
import { showToast, toastApiError } from '@/utils/toast';
import { AdminTabLayout } from './AdminTabLayout';
import { Spinner } from '@/components/Spinner';

interface Job {
  key: string;
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastResult: string | null;
}
interface Deletion {
  id: number;
  title: string;
  mediaType: string;
  scope: string;
  actorName: string | null;
  detail: string | null;
  createdAt: string;
}
interface ArrHealthItem { type: string; source: string; message: string }
interface ArrHealth {
  app: string;
  name: string;
  configured: boolean;
  online: boolean;
  version: string | null;
  link: string | null;
  health: ArrHealthItem[];
  error?: string;
}
interface Overview {
  digital: { total: number; dated: number; checked: number; upcoming: number };
  lists: { total: number; paused: number };
  jobs: Job[];
  zurg: { configured: boolean; name: string | null; base: string | null; davMs: number | null };
  rex: { configured: boolean; name: string | null };
  apps: ArrHealth[];
  deletions: Deletion[];
}

const ago = (iso: string | null) => {
  if (!iso) return '—';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
};

/** Admin → Health: the operational picture in one place. */
export function HealthTab() {
  const { t } = useTranslation();
  const [data, setData] = useState<Overview | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const { data: next } = await api.get<Overview>('/admin/health/overview');
      setData(next);
    } catch (err) {
      toastApiError(err, t('admin.health.load_failed', 'Could not load the health overview'));
    }
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  const run = async (key: string) => {
    setBusy(key);
    try {
      await api.post(`/admin/jobs/${key}/run`);
      showToast(t('admin.health.started', 'Job started'), 'success');
      window.setTimeout(() => { void load(); }, 4000);
    } catch (err) {
      toastApiError(err, t('admin.health.run_failed', 'Could not start the job'));
    } finally {
      setBusy(null);
    }
  };

  if (!data) {
    return <AdminTabLayout><div className="admin-group admin-row justify-center py-12 text-sm text-ndp-text-dim"><Spinner size="sm" />{t('common.loading')}</div></AdminTabLayout>;
  }

  const job = (key: string) => data.jobs.find((j) => j.key === key) ?? null;
  const pct = data.digital.total ? Math.round((data.digital.dated / data.digital.total) * 100) : 0;
  const stat = (label: string, value: string | number, tone = 'text-ndp-text') => (
    <div className="rounded-xl bg-ndp-surface ring-1 ring-inset ring-white/[0.06] px-4 py-3">
      <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-ndp-text-dim">{label}</p>
      <p className={`font-display text-3xl leading-none mt-1.5 ${tone}`}>{value}</p>
    </div>
  );

  return (
    <AdminTabLayout>
      <div className="space-y-7">
        <section>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {stat(t('admin.health.digital_dated', 'Digital dates'), `${pct}%`)}
            {stat(t('admin.health.digital_checked', 'Checked'), data.digital.checked)}
            {stat(t('admin.health.digital_upcoming', 'Upcoming'), data.digital.upcoming)}
            {stat(t('admin.health.deletions', 'Deletions'), data.deletions.length)}
          </div>
        </section>

        <section>
          <h3 className="admin-group-label">{t('admin.health.jobs_title', 'Background jobs')}</h3>
          <div className="admin-group divide-y divide-white/[0.06]">
            {[
              { key: 'digital_release_sync', label: t('admin.health.digital_job', 'Digital release dates') },
              { key: 'list_sync', label: t('admin.health.lists_job', 'List sync') },
              { key: 'library_scan', label: t('admin.health.library_job', 'Library scan') },
            ].map(({ key, label }) => {
              const j = job(key);
              return (
                <div key={key} className="admin-row">
                  <span className="admin-icon-tile"><HeartPulse className="w-4 h-4" /></span>
                  <div className="flex-1 min-w-0">
                    <p className="text-[15px] font-medium text-ndp-text">{label}</p>
                    <p className="text-xs text-ndp-text-dim mt-0.5">
                      {j?.lastRunAt ? `${ago(j.lastRunAt)} · ${j.lastStatus ?? '—'}` : t('admin.health.never', 'never run')}
                      {j?.lastResult ? ` · ${j.lastResult.slice(0, 90)}` : ''}
                    </p>
                  </div>
                  <button type="button" onClick={() => void run(key)} disabled={busy !== null} className="btn-secondary !px-3 !py-2 !text-sm flex items-center gap-1.5 flex-shrink-0 disabled:opacity-50">
                    {busy === key ? <Spinner size="sm" /> : <RefreshCw className="w-4 h-4" />}
                    {t('admin.health.run', 'Run now')}
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        <section>
          <h3 className="admin-group-label">{t('admin.health.apps_title', 'Apps')}</h3>
          <div className="admin-group divide-y divide-white/[0.06]">
            {(data.apps ?? []).map((a) => (
              <div key={a.app} className="admin-row items-start">
                <span className="admin-icon-tile"><Server className="w-4 h-4" /></span>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    {a.link ? (
                      <a href={a.link} target="_blank" rel="noreferrer" className="text-[15px] font-medium text-ndp-text hover:text-ndp-accent">{a.name}</a>
                    ) : (
                      <span className="text-[15px] font-medium text-ndp-text">{a.name}</span>
                    )}
                    {a.version && <span className="text-[11px] text-ndp-text-dim">{a.version}</span>}
                  </div>
                  {!a.configured ? (
                    <p className="text-xs text-ndp-text-dim mt-0.5">{t('admin.health.not_configured', 'not configured')}</p>
                  ) : !a.online ? (
                    <p className="text-xs text-ndp-danger mt-0.5">
                      {t('admin.health.app_offline', 'Not answering')}{a.error ? ` · ${a.error}` : ''}
                    </p>
                  ) : a.health.length === 0 ? (
                    <p className="text-xs text-emerald-300 mt-0.5">{t('admin.health.app_ok', 'No health warnings')}</p>
                  ) : (
                    <ul className="mt-1 space-y-1">
                      {a.health.map((h, i) => (
                        <li key={`${h.source}-${i}`} className={`text-xs ${h.type === 'error' ? 'text-ndp-danger' : h.type === 'warning' ? 'text-ndp-warning' : 'text-ndp-text-muted'}`}>
                          {h.message}
                          {h.source ? <span className="text-ndp-text-dim"> · {h.source}</span> : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section>
          <h3 className="admin-group-label">{t('admin.health.services_title', 'Library services')}</h3>
          <div className="admin-group divide-y divide-white/[0.06]">
            <div className="admin-row">
              <span className="admin-icon-tile"><HardDrive className="w-4 h-4" /></span>
              <div className="flex-1 min-w-0">
                <p className="text-[15px] font-medium text-ndp-text">Zurg</p>
                <p className="text-xs text-ndp-text-dim mt-0.5">
                  {data.zurg.configured
                    ? `${data.zurg.base ?? ''} · DAV ${data.zurg.davMs != null ? `${data.zurg.davMs} ms` : t('admin.health.unreachable', 'not answering')}`
                    : t('admin.health.not_configured', 'not configured')}
                </p>
              </div>
            </div>
            <div className="admin-row">
              <span className="admin-icon-tile"><Activity className="w-4 h-4" /></span>
              <div className="flex-1 min-w-0">
                <p className="text-[15px] font-medium text-ndp-text">rex</p>
                <p className="text-xs text-ndp-text-dim mt-0.5">{data.rex.configured ? (data.rex.name ?? t('admin.health.configured', 'configured')) : t('admin.health.not_configured', 'not configured')}</p>
              </div>
            </div>
            <div className="admin-row">
              <span className="admin-icon-tile"><ListPlus className="w-4 h-4" /></span>
              <div className="flex-1 min-w-0">
                <p className="text-[15px] font-medium text-ndp-text">{t('admin.health.lists', 'Lists')}</p>
                <p className="text-xs text-ndp-text-dim mt-0.5">
                  {t('admin.health.lists_summary', '{{total}} total · {{paused}} paused', { total: data.lists.total, paused: data.lists.paused })}
                </p>
              </div>
            </div>
          </div>
        </section>

        <section>
          <h3 className="admin-group-label">{t('admin.health.deletions_title', 'Recent deletions')}</h3>
          {data.deletions.length === 0 ? (
            <div className="admin-group">
              <div className="admin-row text-sm text-ndp-text-dim">{t('admin.health.no_deletions', 'Nothing deleted yet.')}</div>
            </div>
          ) : (
            <div className="admin-group divide-y divide-white/[0.06]">
              {data.deletions.map((d) => (
                <div key={d.id} className="admin-row">
                  <span className="admin-icon-tile"><Trash2 className="w-4 h-4" /></span>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-ndp-text truncate">{d.title}</p>
                    <p className="text-xs text-ndp-text-dim mt-0.5">
                      {[d.mediaType, d.scope, d.actorName, d.detail].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  <span className="text-[11px] text-ndp-text-dim whitespace-nowrap">{ago(d.createdAt)}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </AdminTabLayout>
  );
}
