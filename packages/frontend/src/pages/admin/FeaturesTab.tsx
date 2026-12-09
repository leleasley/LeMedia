import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { clsx } from 'clsx';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import api from '@/lib/api';
import { useFeatures } from '@/context/FeaturesContext';
import { Spinner } from './Spinner';
import { AdminTabLayout } from './AdminTabLayout';
import { FloatingSaveBar } from '@/components/FloatingSaveBar';
import { COLOR_TOKENS } from '@lemedia/shared';
import Switch from '@/components/ui/Switch';

/**
 * "How LeMedia behaves" — feature flags + request policy + disabled-login behavior.
 * Split out of the old General tab. Everything here tunes what's on/off and how the site
 * responds to edge cases, without touching the instance's identity.
 */

interface SourceOption { id: string; label: string; category: string }

/** True when the chosen source is a media server, i.e. the one case that introduces a wait. */
function sourceIsLibrary(id: string, options: SourceOption[]): boolean {
  return options.find((o) => o.id === id)?.category === 'media-server';
}

export function FeaturesTab() {
  const { t, i18n } = useTranslation();
  const { refreshFeatures } = useFeatures();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [autoApproveRequests, setAutoApproveRequests] = useState(false);
  const [requestsEnabled, setRequestsEnabled] = useState(true);
  const [calendarEnabled, setCalendarEnabled] = useState(true);
  const [nsfwBlurEnabled, setNsfwBlurEnabled] = useState(true);
  const [missingSearchCooldownMin, setMissingSearchCooldownMin] = useState(60);
  const [disabledLoginMode, setDisabledLoginMode] = useState<'block' | 'friendly'>('friendly');
  const [arrUserTaggingEnabled, setArrUserTaggingEnabled] = useState(false);
  const [zurgRecentEnabled, setZurgRecentEnabled] = useState(false);
  const [releaseRegion, setReleaseRegion] = useState('');
  const [requestQuotaPerDay, setRequestQuotaPerDay] = useState(0);
  // Availability threshold — split by media type because a movie lands as one file while a series
  // imports episode by episode into a library rescanned on a schedule.
  const [movieAvailabilitySource, setMovieAvailabilitySource] = useState('radarr');
  const [tvAvailabilitySource, setTvAvailabilitySource] = useState('sonarr');
  // Only what the connectors declare they can do — the picker never offers a dead option.
  const [sources, setSources] = useState<{ movie: SourceOption[]; tv: SourceOption[] }>({ movie: [], tv: [] });
  const [importedStateLabel, setImportedStateLabel] = useState('');
  const [importedStateColor, setImportedStateColor] = useState('');

  const initialValues = useRef<Record<string, unknown>>({});

  // Refuse to render the form on load failure — otherwise the admin toggles against stale
  // hardcoded defaults and a save would overwrite real config silently.
  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const { data } = await api.get('/admin/settings');
      const vals = {
        autoApproveRequests: data.autoApproveRequests ?? false,
        requestsEnabled: data.requestsEnabled ?? true,
        calendarEnabled: data.calendarEnabled ?? true,
        nsfwBlurEnabled: data.nsfwBlurEnabled ?? true,
        missingSearchCooldownMin: data.missingSearchCooldownMin ?? 60,
        disabledLoginMode: (data.disabledLoginMode === 'block' ? 'block' : 'friendly') as 'block' | 'friendly',
        arrUserTaggingEnabled: data.arrUserTaggingEnabled ?? false,
        zurgRecentEnabled: data.zurgRecentEnabled ?? false,
        releaseRegion: data.releaseRegion ?? '',
        requestQuotaPerDay: data.requestQuotaPerDay ?? 0,
        movieAvailabilitySource: data.movieAvailabilitySource ?? 'radarr',
        tvAvailabilitySource: data.tvAvailabilitySource ?? 'sonarr',
        importedStateLabel: data.importedStateLabel ?? '',
        importedStateColor: data.importedStateColor ?? '',
      };
      setAutoApproveRequests(vals.autoApproveRequests);
      setRequestsEnabled(vals.requestsEnabled);
      setCalendarEnabled(vals.calendarEnabled);
      setNsfwBlurEnabled(vals.nsfwBlurEnabled);
      setMissingSearchCooldownMin(vals.missingSearchCooldownMin);
      setDisabledLoginMode(vals.disabledLoginMode);
      setArrUserTaggingEnabled(vals.arrUserTaggingEnabled);
      setZurgRecentEnabled(vals.zurgRecentEnabled);
      setReleaseRegion(vals.releaseRegion as string);
      setRequestQuotaPerDay(vals.requestQuotaPerDay as number);
      setMovieAvailabilitySource(vals.movieAvailabilitySource);
      setTvAvailabilitySource(vals.tvAvailabilitySource);
      try {
        const { data: srcs } = await api.get('/admin/availability-sources');
        setSources(srcs);
      } catch { /* picker falls back to the stored value alone */ }
      setImportedStateLabel(vals.importedStateLabel);
      setImportedStateColor(vals.importedStateColor);
      initialValues.current = vals;
    } catch (err) {
      console.error('FeaturesTab load failed', err);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadAll(); }, [loadAll]);

  const currentValues = useMemo(
    () => ({ autoApproveRequests, requestsEnabled, calendarEnabled, nsfwBlurEnabled, missingSearchCooldownMin, disabledLoginMode, arrUserTaggingEnabled, zurgRecentEnabled, releaseRegion, requestQuotaPerDay, movieAvailabilitySource, tvAvailabilitySource, importedStateLabel, importedStateColor }),
    [autoApproveRequests, requestsEnabled, calendarEnabled, nsfwBlurEnabled, missingSearchCooldownMin, disabledLoginMode, arrUserTaggingEnabled, zurgRecentEnabled, releaseRegion, requestQuotaPerDay, movieAvailabilitySource, tvAvailabilitySource, importedStateLabel, importedStateColor]
  );

  const hasChanges = !loading && Object.keys(initialValues.current).length > 0 &&
    Object.entries(currentValues).some(([k, v]) => initialValues.current[k] !== v);

  const handleReset = () => {
    const iv = initialValues.current;
    setAutoApproveRequests(iv.autoApproveRequests as boolean);
    setRequestsEnabled(iv.requestsEnabled as boolean);
    setCalendarEnabled(iv.calendarEnabled as boolean);
    setNsfwBlurEnabled(iv.nsfwBlurEnabled as boolean);
    setMissingSearchCooldownMin(iv.missingSearchCooldownMin as number);
    setDisabledLoginMode(iv.disabledLoginMode as 'block' | 'friendly');
    setArrUserTaggingEnabled(iv.arrUserTaggingEnabled as boolean);
    setZurgRecentEnabled(iv.zurgRecentEnabled as boolean);
    setReleaseRegion((iv.releaseRegion as string) ?? '');
    setRequestQuotaPerDay((iv.requestQuotaPerDay as number) ?? 0);
    setMovieAvailabilitySource(iv.movieAvailabilitySource as string);
    setTvAvailabilitySource(iv.tvAvailabilitySource as string);
    setImportedStateLabel(iv.importedStateLabel as string);
    setImportedStateColor(iv.importedStateColor as string);
  };

  const handleSave = async () => {
    setSaving(true); setSaved(false); setSaveError(null);
    try {
      await api.put('/admin/settings', {
        autoApproveRequests,
        requestsEnabled,
        calendarEnabled,
        nsfwBlurEnabled,
        missingSearchCooldownMin,
        disabledLoginMode,
        arrUserTaggingEnabled,
        zurgRecentEnabled,
        releaseRegion: releaseRegion.trim() ? releaseRegion.trim().toUpperCase() : null,
        requestQuotaPerDay,
        movieAvailabilitySource,
        tvAvailabilitySource,
        importedStateLabel: importedStateLabel.trim() || null,
        importedStateColor: importedStateColor || null,
      });
      await refreshFeatures();
      initialValues.current = { ...currentValues };
      setSaved(true); setTimeout(() => setSaved(false), 3000);
    } catch (err) {
      console.error('FeaturesTab save failed', err);
      setSaveError(t('admin.save_bar.save_failed'));
    } finally { setSaving(false); }
  };

  if (loading) return <Spinner />;

  if (loadError) {
    return (
      <AdminTabLayout>
        <div className="rounded-xl p-4 flex items-start gap-3 border border-ndp-danger/20 bg-ndp-danger/5">
          <AlertTriangle className="w-5 h-5 text-ndp-danger flex-shrink-0 mt-0.5" />
          <div className="flex-1">
            <p className="text-sm text-ndp-text">{t('admin.load.failed')}</p>
            <button onClick={loadAll} className="btn-secondary text-sm mt-3 inline-flex items-center gap-1.5">
              <RefreshCw className="w-3.5 h-3.5" />
              {t('admin.load.retry')}
            </button>
          </div>
        </div>
      </AdminTabLayout>
    );
  }

  const features = [
    { label: t('admin.features.requests'), desc: t('admin.features.requests_desc'), value: requestsEnabled, set: setRequestsEnabled },
    { label: t('admin.features.auto_approve'), desc: t('admin.features.auto_approve_desc'), value: autoApproveRequests, set: setAutoApproveRequests },
    { label: t('admin.features.calendar'), desc: t('admin.features.calendar_desc'), value: calendarEnabled, set: setCalendarEnabled },
    { label: t('admin.features.nsfw_blur'), desc: t('admin.features.nsfw_blur_desc'), value: nsfwBlurEnabled, set: setNsfwBlurEnabled },
    { label: t('admin.features.arr_user_tagging'), desc: t('admin.features.arr_user_tagging_desc'), value: arrUserTaggingEnabled, set: setArrUserTaggingEnabled },
    { label: t('admin.features.zurg_recent'), desc: t('admin.features.zurg_recent_desc'), value: zurgRecentEnabled, set: setZurgRecentEnabled },
  ];

  return (
    <AdminTabLayout>
      <div className="space-y-8">
        <section>
          <h2 className="admin-group-label">{t('admin.features.section_title')}</h2>
          <div className="admin-group divide-y divide-white/[0.06]">
            {features.map(({ label, desc, value, set }) => (
              <div key={label} className="admin-row">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-ndp-text">{label}</p>
                  <p className="text-xs text-ndp-text-dim mt-0.5 leading-relaxed">{desc}</p>
                </div>
                <Switch checked={value} onChange={(next) => set(next)} label={label} className="-mr-1.5" />
              </div>
            ))}
          </div>
          <p className="admin-hint">{t('admin.features.section_desc')}</p>
        </section>

        <section>
          <h2 className="admin-group-label">{t('admin.features.search_cooldown')}</h2>
          <div className="admin-group">
            <div className="admin-row">
              <input
                type="number"
                min={1}
                max={1440}
                value={missingSearchCooldownMin}
                onChange={(e) => setMissingSearchCooldownMin(Math.max(1, Number.parseInt(e.target.value) || 60))}
                className="input w-24 py-2 text-sm text-center"
              />
              <span className="text-sm text-ndp-text-dim">min</span>
            </div>
          </div>
          <p className="admin-hint">{t('admin.features.search_cooldown_desc')}</p>
        </section>

        <section>
          <h2 className="admin-group-label">{t('admin.features.availability_title')}</h2>
          <div className="admin-group divide-y divide-white/[0.06]">
            {([
              { key: 'movie', label: t('admin.features.source_movies'), value: movieAvailabilitySource, set: setMovieAvailabilitySource, options: sources.movie },
              { key: 'tv', label: t('admin.features.source_tv'), value: tvAvailabilitySource, set: setTvAvailabilitySource, options: sources.tv },
            ] as const).map(({ key, label, value, set, options }) => (
              <div key={key} className="admin-row flex-col items-stretch sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm font-medium text-ndp-text">{label}</p>
                <select value={value} onChange={(e) => set(e.target.value)} aria-label={label} className="input py-2 text-sm w-full sm:w-56">
                  {/* The stored value stays selectable even if its service was since disabled, so
                      opening this page never silently rewrites the configuration. */}
                  {!options.some((o) => o.id === value) && <option value={value}>{value}</option>}
                  {options.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}{o.category === 'arr' ? t('admin.features.source_arr_suffix') : ''}
                    </option>
                  ))}
                </select>
              </div>
            ))}

            {(sourceIsLibrary(movieAvailabilitySource, sources.movie) || sourceIsLibrary(tvAvailabilitySource, sources.tv)) && (
              <div className="px-4 py-3 space-y-3">
                <p className="text-xs text-ndp-text-dim leading-relaxed">{t('admin.features.imported_state_desc')}</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-ndp-text-muted mb-1.5">{t('admin.features.imported_label')}</label>
                    <input
                      value={importedStateLabel}
                      maxLength={40}
                      onChange={(e) => setImportedStateLabel(e.target.value)}
                      placeholder={t('status.imported')}
                      className="input py-2 text-sm w-full"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-ndp-text-muted mb-1.5">{t('admin.features.imported_color')}</label>
                    <select value={importedStateColor} onChange={(e) => setImportedStateColor(e.target.value)} className="input py-2 text-sm w-full">
                      <option value="">{t('admin.features.imported_color_default')}</option>
                      {COLOR_TOKENS.map((token) => (<option key={token} value={token}>{token}</option>))}
                    </select>
                  </div>
                </div>
              </div>
            )}
          </div>
          <p className="admin-hint">{t('admin.features.availability_desc')}</p>
        </section>

        <section>
          <h2 className="admin-group-label">{t('admin.features.release_region_title', 'Release region')}</h2>
          <div className="admin-group">
            <div className="admin-row flex-col items-stretch sm:flex-row sm:items-center sm:justify-between">
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-ndp-text">{t('admin.features.release_region', 'Country for release dates')}</p>
                <p className="text-xs text-ndp-text-dim mt-0.5">{t('admin.features.release_region_desc', 'Digital release dates and where-to-watch use this region. Falls back to the language country when it has no date, and the date is labelled with that country.')}</p>
              </div>
              <select value={releaseRegion} onChange={(e) => setReleaseRegion(e.target.value)} aria-label={t('admin.features.release_region', 'Country for release dates')} className="input py-2 text-sm w-full sm:w-56">
                <option value="">{t('admin.features.release_region_default', 'Default (GB)')}</option>
                {['GB','US','CA','AU','NZ','IE','FR','DE','ES','IT','NL','SE','NO','DK','FI','PL','BR','JP','IN'].map((code) => (
                  <option key={code} value={code}>{new Intl.DisplayNames([i18n.language], { type: 'region' }).of(code) ?? code} ({code})</option>
                ))}
              </select>
            </div>
          </div>
          <p className="admin-hint">{t('admin.features.release_region_hint', 'Existing dates keep their stored region until the next refresh.')}</p>
        </section>

        <section>
          <h2 className="admin-group-label">{t('admin.features.quota_title', 'Request limits')}</h2>
          <div className="admin-group">
            <div className="admin-row">
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-ndp-text">{t('admin.features.quota', 'Requests per user per day')}</p>
                <p className="text-xs text-ndp-text-dim mt-0.5">{t('admin.features.quota_desc', '0 means unlimited. Admins are never limited.')}</p>
              </div>
              <input
                type="number" min={0} max={1000}
                value={requestQuotaPerDay}
                onChange={(e) => setRequestQuotaPerDay(Math.max(0, Number.parseInt(e.target.value) || 0))}
                aria-label={t('admin.features.quota', 'Requests per user per day')}
                className="input w-24 py-2 text-sm text-center"
              />
            </div>
          </div>
        </section>

        <section>
          <h2 className="admin-group-label">{t('admin.features.disabled_login_title', 'Disabled accounts')}</h2>
          <div className="admin-group divide-y divide-white/[0.06]">
            <label className="admin-row items-start cursor-pointer hover:bg-white/[0.03] transition-colors">
              <input type="radio" name="disabledLoginMode" checked={disabledLoginMode === 'friendly'} onChange={() => setDisabledLoginMode('friendly')} className="mt-1 w-4 h-4 accent-ndp-accent flex-shrink-0" />
              <div className="min-w-0">
                <p className="text-sm font-medium text-ndp-text">{t('admin.features.disabled_login_friendly', 'Friendly message')}</p>
                <p className="text-xs text-ndp-text-dim mt-0.5 leading-relaxed">
                  {t('admin.features.disabled_login_friendly_desc', 'Login rejected with an explicit message telling the user their account is disabled.')}
                </p>
              </div>
            </label>
            <label className="admin-row items-start cursor-pointer hover:bg-white/[0.03] transition-colors">
              <input type="radio" name="disabledLoginMode" checked={disabledLoginMode === 'block'} onChange={() => setDisabledLoginMode('block')} className="mt-1 w-4 h-4 accent-ndp-accent flex-shrink-0" />
              <div className="min-w-0">
                <p className="text-sm font-medium text-ndp-text">{t('admin.features.disabled_login_silent', 'Silent block')}</p>
                <p className="text-xs text-ndp-text-dim mt-0.5 leading-relaxed">
                  {t('admin.features.disabled_login_silent_desc', 'Login rejected with a generic "Invalid credentials" error. The user has no indication their account was disabled.')}
                </p>
              </div>
            </label>
          </div>
          <p className="admin-hint">
            {t('admin.features.disabled_login_desc', 'Choose how the login screen responds when a user marked as disabled tries to sign in.')}
          </p>
        </section>
      </div>

      <FloatingSaveBar show={hasChanges} saving={saving} saved={saved} error={saveError} onSave={handleSave} onReset={handleReset} />
    </AdminTabLayout>
  );
}
