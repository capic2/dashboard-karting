import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, ArrowDownToLine, CalendarDays, Check, ChevronDown, Clapperboard, Film, Gauge,
  Link2, LoaderCircle, LogOut, MapPin, Pencil, Play, RefreshCw, Save, Search, Settings, Settings2, Timer, Upload,
  Trash2, SquarePlay, Zap, X,
} from 'lucide-react';
import { api, type AppVersion, type KartingSession, type MediaVideo, type OverlayWidget } from './api';
import { DEFAULT_OVERLAY_LAYOUT, OVERLAY_METRICS, YoutubeOverlayPreview } from './YoutubeOverlayPreview';
import type { GlobalOverlayLayout } from './api';
const isBusy = (session: KartingSession) => ['queued', 'processing'].includes(session.render_status) || ['queued', 'uploading'].includes(session.youtube_status);
const clientVersion = import.meta.env.VITE_APP_VERSION || '0.1.0';

function isNewerVersion(candidate: string, current: string) {
  const candidateParts = candidate.split('.').map(Number);
  const currentParts = current.split('.').map(Number);
  if ([...candidateParts, ...currentParts].some(part => !Number.isInteger(part))) return false;
  for (let index = 0; index < Math.max(candidateParts.length, currentParts.length); index++) {
    const difference = (candidateParts[index] ?? 0) - (currentParts[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

function AppUpdateBanner({ version, onReload }: { version: string; onReload: () => void }) {
  return <div className="app-update-banner" role="status" aria-live="polite">
    <div><strong>Nouvelle version disponible</strong><span>La version {version} est prête.</span></div>
    <button className="primary small" onClick={onReload}><RefreshCw size={14} /> Actualiser</button>
  </div>;
}

function Login({ onLogin, appVersion }: { onLogin: () => void; appVersion: AppVersion | null }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setLoading(true); setError('');
    try { await api.login(email, password); onLogin(); } catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  }
  return <main className="login-page"><div className="login-card">
    <div className="brand-mark large"><FlagIcon /></div><div className="eyebrow">ESPACE PILOTE · PRIVÉ</div>
    <h1>Prêt pour la<br /><em>prochaine session.</em></h1><p>Connecte-toi pour retrouver tes vidéos et tes rendus karting.</p>
    <form onSubmit={submit} className="login-form"><label>Adresse e-mail<input type="email" value={email} onChange={e => setEmail(e.target.value)} required autoComplete="username" /></label>
      <label>Mot de passe<input type="password" value={password} onChange={e => setPassword(e.target.value)} required autoComplete="current-password" /></label>
      {error && <div className="form-error">{error}</div>}<button className="primary wide" disabled={loading}>{loading ? 'Connexion…' : 'Ouvrir mon espace'} <ArrowRightIcon /></button>
    </form><div className="login-foot"><span className="live-dot" /> Session locale sécurisée</div>
  </div>{appVersion && <VersionBadge appVersion={appVersion} />}</main>;
}

function VersionBadge({ appVersion }: { appVersion: AppVersion }) {
  const [open, setOpen] = useState(false);
  return <>
    <button className="version-badge" onClick={() => setOpen(true)} aria-haspopup="dialog">
      Version {appVersion.version}
    </button>
    {open && <div className="modal-backdrop" onClick={() => setOpen(false)}>
      <section className="version-modal" role="dialog" aria-modal="true" aria-labelledby="version-title" onClick={event => event.stopPropagation()}>
        <button className="modal-close icon-button" onClick={() => setOpen(false)} aria-label="Fermer">×</button>
        <div className="eyebrow">INFORMATIONS DE VERSION</div>
        <h2 id="version-title">Version {appVersion.version}</h2>
        <p>Déployée le {appVersion.build_date} · build {appVersion.build_number}</p>
        {appVersion.release_notes_url
          ? <a href={appVersion.release_notes_url} target="_blank" rel="noreferrer">Voir le commit ↗</a>
          : <p>Aucun récapitulatif n’est disponible pour cette version.</p>}
      </section>
    </div>}
  </>;
}

function FlagIcon() { return <span className="checkered" aria-hidden="true">▧</span>; }
function ArrowRightIcon() { return <span aria-hidden="true">↗</span>; }

function localDateTime(value: string | null) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

function formatDuration(seconds: number | null) {
  if (seconds == null || !Number.isFinite(seconds)) return 'Durée —';
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainingSeconds = total % 60;
  return `Durée ${hours ? `${hours}:` : ''}${String(minutes).padStart(2, '0')}:${String(remainingSeconds).padStart(2, '0')}`;
}

function displayTelemetryValue(values: Record<string, number | string>, metricId: string) {
  const metric = OVERLAY_METRICS.find(item => item.id === metricId);
  if (!metric) return '—';
  const normalize = (name: string) => name.toLowerCase().replaceAll('_', ' ').replaceAll('-', ' ').replace(/\s+/g, ' ').trim();
  const keys = new Set(metric.keys.map(normalize));
  const key = Object.keys(values).find(name => keys.has(normalize(name)) && values[name] !== '');
  if (!key) return '—';
  const raw = values[key];
  const speedAlreadyInKmh = metricId === 'speed' && ['speed kmh', 'speed kph'].includes(normalize(key));
  const factor = metricId === 'speed' && !speedAlreadyInKmh ? 3.6 : 1;
  const formatted = typeof raw === 'number' ? (raw * factor).toLocaleString('fr-FR', { maximumFractionDigits: 0 }) : String(raw);
  return metric.unit ? `${formatted} ${metric.unit}` : formatted;
}

function telemetryMaximum(points: import('./api').TelemetryPoint[], metricId: string) {
  const metric = OVERLAY_METRICS.find(item => item.id === metricId);
  if (!metric) return '—';
  const normalize = (name: string) => name.toLowerCase().replaceAll('_', ' ').replaceAll('-', ' ').replace(/\s+/g, ' ').trim();
  const keys = new Set(metric.keys.map(normalize));
  const values = points.flatMap(point => Object.entries(point.values).flatMap(([name, raw]) => {
    if (!keys.has(normalize(name))) return [];
    const numeric = typeof raw === 'number' ? raw : Number.parseFloat(String(raw));
    return Number.isFinite(numeric) ? [numeric * (metricId === 'speed' && !['speed kmh', 'speed kph'].includes(normalize(name)) ? 3.6 : 1)] : [];
  }));
  if (!values.length) return '—';
  const value = values.reduce((maximum, current) => Math.max(maximum, current), -Infinity).toLocaleString('fr-FR', { maximumFractionDigits: 0 });
  return metric.unit ? `${value} ${metric.unit}` : value;
}

function RunDetails({ session, onSaved, onError }: { session: KartingSession; onSaved: (updated: KartingSession) => void; onError: (message: string) => void }) {
  const [runAt, setRunAt] = useState(localDateTime(session.run_at));
  const [track, setTrack] = useState(session.track ?? '');
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => { setRunAt(localDateTime(session.run_at)); setTrack(session.track ?? ''); }, [session.id, session.run_at, session.track]);
  function cancel() {
    setRunAt(localDateTime(session.run_at));
    setTrack(session.track ?? '');
    setEditing(false);
  }
  async function save() {
    setSaving(true);
    try { onSaved(await api.sessionDetails(session.id, { run_at: runAt ? new Date(runAt).toISOString() : null, track })); setEditing(false); }
    catch (error) { onError((error as Error).message); }
    finally { setSaving(false); }
  }
  const date = session.run_at
    ? new Date(session.run_at).toLocaleString('fr-FR', { dateStyle: 'full', timeStyle: 'short' })
    : 'Date à renseigner';
  return <div className="panel grid gap-3 p-3.5">
    <div className="flex items-center justify-between gap-3 border-b border-[#292d27] pb-2.5">
      <div><div className="eyebrow">INFORMATIONS DU RUN</div><h2 className="m-0 mt-1 text-xs font-bold text-[#e2e6dc]">Date, heure et circuit</h2></div>
      {editing
        ? <div className="flex gap-2"><button className="secondary small" onClick={cancel} disabled={saving}>Annuler</button><button className="secondary small" onClick={save} disabled={saving}>{saving ? <LoaderCircle className="spin" size={13} /> : <Save size={13} />} Enregistrer</button></div>
        : <button className="secondary small" onClick={() => setEditing(true)}><Pencil size={13} /> Modifier</button>}
    </div>
    {editing ? <div className="grid grid-cols-2 items-end gap-2 max-[620px]:grid-cols-1">
      <label className="min-w-0 text-[9px] text-[#9da496]"><span className="mb-1.5 flex items-center gap-1.5 font-mono"><CalendarDays size={13} /> DATE ET HEURE</span><input className="h-[34px] w-full rounded border border-[#343a31] bg-[#111310] px-2 text-[10px] text-[#e8ecdf] focus:border-[#8ea849] focus:outline-none" type="datetime-local" value={runAt} onChange={event => setRunAt(event.target.value)} /></label>
      <label className="min-w-0 text-[9px] text-[#9da496]"><span className="mb-1.5 flex items-center gap-1.5 font-mono"><MapPin size={13} /> CIRCUIT</span><input className="h-[34px] w-full rounded border border-[#343a31] bg-[#111310] px-2 text-[10px] text-[#e8ecdf] focus:border-[#8ea849] focus:outline-none" value={track} onChange={event => setTrack(event.target.value)} placeholder="Ex. Le Mans Karting" maxLength={255} /></label>
    </div> : <dl className="m-0 grid grid-cols-2 gap-3 max-[620px]:grid-cols-1">
      <div><dt className="mb-1 flex items-center gap-1.5 text-[9px] text-[#92998b]"><CalendarDays size={13} /> DATE ET HEURE</dt><dd className="m-0 text-[11px] text-[#dce1d7]">{date}</dd></div>
      <div><dt className="mb-1 flex items-center gap-1.5 text-[9px] text-[#92998b]"><MapPin size={13} /> CIRCUIT</dt><dd className="m-0 text-[11px] text-[#dce1d7]">{session.track || 'Circuit à renseigner'}</dd></div>
    </dl>}
  </div>;
}

function SessionSummary({ session, telemetryPoints, connected }: { session: KartingSession; telemetryPoints: import('./api').TelemetryPoint[]; connected: boolean }) {
  const fileName = (path: string | null) => path?.split('/').pop() || 'Non associé';
  const date = session.run_at
    ? new Date(session.run_at).toLocaleString('fr-FR', { dateStyle: 'full', timeStyle: 'short' })
    : 'Date à renseigner';
  const renderLabel: Record<KartingSession['render_status'], string> = {
    ready: 'À générer', queued: 'En attente', processing: 'En cours', completed: 'Terminé', failed: 'Échec', cancelled: 'Annulé',
  };
  const youtubeLabel: Record<KartingSession['youtube_status'], string> = {
    not_uploaded: 'Pas encore publié', queued: 'En attente', uploading: 'Envoi en cours', uploaded: 'Publié', failed: 'Échec', cancelled: 'Annulé',
  };
  const rowClass = 'flex items-start justify-between gap-3 border-b border-[#252923] py-2 last:border-0 last:pb-0';
  const rowLabelClass = 'shrink-0 text-[10px] text-[#92998b]';
  const rowValueClass = 'min-w-0 break-words text-right text-[10px] text-[#dce1d7]';
  const summaryLinkClass = 'text-[#c8f05a] hover:underline';
  return <section className="grid gap-3" aria-label="Résumé de la session">
    <div className="grid grid-cols-3 gap-2 max-[620px]:gap-1.5">
      <div className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-[#2a2e29] bg-[#171a17] p-3 max-[620px]:px-2"><span className="flex items-center gap-1.5 font-mono text-[8px] tracking-wide text-[#92998b] max-[620px]:text-[7px]"><Timer size={14} className="text-[#b9da61]" /> DURÉE</span><strong className="truncate text-[13px] text-[#e8ecdf] max-[620px]:text-[11px]">{formatDuration(session.duration_seconds).replace('Durée ', '')}</strong></div>
      <div className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-[#2a2e29] bg-[#171a17] p-3 max-[620px]:px-2"><span className="flex items-center gap-1.5 font-mono text-[8px] tracking-wide text-[#92998b] max-[620px]:text-[7px]"><Activity size={14} className="text-[#b9da61]" /> VITESSE MAX.</span><strong className="truncate text-[13px] text-[#e8ecdf] max-[620px]:text-[11px]">{telemetryMaximum(telemetryPoints, 'speed')}</strong></div>
      <div className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-[#2a2e29] bg-[#171a17] p-3 max-[620px]:px-2"><span className="flex items-center gap-1.5 font-mono text-[8px] tracking-wide text-[#92998b] max-[620px]:text-[7px]"><Gauge size={14} className="text-[#b9da61]" /> RÉGIME MAX.</span><strong className="truncate text-[13px] text-[#e8ecdf] max-[620px]:text-[11px]">{telemetryMaximum(telemetryPoints, 'rpm')}</strong></div>
    </div>
    <div className="grid grid-cols-2 gap-2.5 max-[620px]:grid-cols-1">
      <section className="panel min-w-0 p-3.5"><div className="mb-1 flex items-center gap-2 border-b border-[#292d27] pb-3"><CalendarDays size={15} className="text-[#8fab40]" /><h3 className="m-0 text-xs font-bold text-[#e2e6dc]">Session</h3></div><dl className="m-0 grid">
        <div className={rowClass}><dt className={rowLabelClass}>Date et heure</dt><dd className={rowValueClass}>{date}</dd></div><div className={rowClass}><dt className={rowLabelClass}>Circuit</dt><dd className={rowValueClass}>{session.track || 'À renseigner'}</dd></div><div className={rowClass}><dt className={rowLabelClass}>Durée</dt><dd className={rowValueClass}>{formatDuration(session.duration_seconds).replace('Durée ', '')}</dd></div><div className={rowClass}><dt className={rowLabelClass}>Dossier source</dt><dd className={rowValueClass} title={session.folder}>{fileName(session.folder)}</dd></div>
      </dl></section>
      <section className="panel min-w-0 p-3.5"><div className="mb-1 flex items-center gap-2 border-b border-[#292d27] pb-3"><Link2 size={15} className="text-[#8fab40]" /><h3 className="m-0 text-xs font-bold text-[#e2e6dc]">Fichiers et données</h3></div><dl className="m-0 grid">
        <div className={rowClass}><dt className={rowLabelClass}>Vidéo embarquée</dt><dd className={rowValueClass}>{fileName(session.video_path)}</dd></div><div className={rowClass}><dt className={rowLabelClass}>Source YouTube</dt><dd className={rowValueClass}>{session.youtube_source_url ? <a className={summaryLinkClass} href={session.youtube_source_url} target="_blank" rel="noreferrer">Vidéo associée ↗</a> : 'Non associée'}</dd></div><div className={rowClass}><dt className={rowLabelClass}>CSV MyChron</dt><dd className={rowValueClass}>{fileName(session.csv_path)}</dd></div><div className={rowClass}><dt className={rowLabelClass}>Fichier OSV</dt><dd className={rowValueClass}>{session.osv_paths.length ? session.osv_paths.map(fileName).join(', ') : 'Non associé'}</dd></div><div className={rowClass}><dt className={rowLabelClass}>Points synchronisés</dt><dd className={rowValueClass}>{telemetryPoints.length ? telemetryPoints.length.toLocaleString('fr-FR') : 'Aucun'}</dd></div>
      </dl></section>
      <section className="panel min-w-0 p-3.5"><div className="mb-1 flex items-center gap-2 border-b border-[#292d27] pb-3"><Gauge size={15} className="text-[#8fab40]" /><h3 className="m-0 text-xs font-bold text-[#e2e6dc]">Traitement vidéo</h3></div><dl className="m-0 grid">
        <div className={rowClass}><dt className={rowLabelClass}>Rendu</dt><dd className={rowValueClass}>{renderLabel[session.render_status]}{session.render_status === 'processing' || session.render_status === 'queued' ? ` · ${session.render_progress}%` : ''}</dd></div><div className={rowClass}><dt className={rowLabelClass}>Publication YouTube</dt><dd className={rowValueClass}>{youtubeLabel[session.youtube_status]}{session.youtube_status === 'uploaded' && session.youtube_video_id ? <> · <a className={summaryLinkClass} href={`https://www.youtube.com/watch?v=${session.youtube_video_id}`} target="_blank" rel="noreferrer">Voir la vidéo ↗</a> · <a className={summaryLinkClass} href={`https://studio.youtube.com/video/${session.youtube_video_id}/edit`} target="_blank" rel="noreferrer">Modifier dans Studio ↗</a></> : ''}</dd></div><div className={rowClass}><dt className={rowLabelClass}>Chaîne connectée</dt><dd className={rowValueClass}>{connected ? 'Oui' : 'Non'}</dd></div><div className={rowClass}><dt className={rowLabelClass}>Vidéo rendue</dt><dd className={rowValueClass}>{session.output_url ? <a className={summaryLinkClass} href={session.output_url} download>Télécharger le rendu ↗</a> : 'Pas encore disponible'}</dd></div>
        <div className={rowClass}><dt className={rowLabelClass}>Titre YouTube</dt><dd className={rowValueClass}>{session.youtube_title || 'Non défini'}</dd></div><div className={rowClass}><dt className={rowLabelClass}>Layout d’incrustation</dt><dd className={rowValueClass}>{session.layout_id}</dd></div><div className={rowClass}><dt className={rowLabelClass}>Décalage de synchronisation</dt><dd className={rowValueClass}>{session.gpx_offset_seconds.toLocaleString('fr-FR')} s</dd></div><div className={rowClass}><dt className={rowLabelClass}>Mesures affichées</dt><dd className={rowValueClass}>{session.overlay_layout.filter(widget => widget.visible).length}</dd></div>
      </dl>{session.render_message && <p className="mb-0 mt-2.5 break-words text-[10px] text-[#b8c793]">{session.render_message}</p>}{session.youtube_error && <p className="mb-0 mt-2.5 break-words text-[10px] text-[#f18a7d]">{session.youtube_error}</p>}</section>
    </div>
  </section>;
}

function MediaWorkflow({ connected, onConnect, onToast, children }: { connected: boolean; onConnect: () => void; onToast: (message: string) => void; children: (youtubeUrl: string | null) => React.ReactNode }) {
  const [videos, setVideos] = useState<MediaVideo[]>([]);
  const [loadingVideos, setLoadingVideos] = useState(true);
  const [videosError, setVideosError] = useState('');
  const [selectedVideo, setSelectedVideo] = useState<MediaVideo | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [privacy, setPrivacy] = useState('unlisted');
  const [sending, setSending] = useState(false);
  const [deletingPath, setDeletingPath] = useState<string | null>(null);
  const [deletingYouTubeId, setDeletingYouTubeId] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try { setVideos(await api.mediaVideos()); setVideosError(''); }
    catch (error) { setVideosError((error as Error).message); onToast((error as Error).message); }
    finally { setLoadingVideos(false); }
  }, [onToast]);
  useEffect(() => { void refresh(); }, [refresh]);
  const uploadedVideos = videos.filter(video => video.upload?.status === 'uploaded' && video.upload.video_id);
  const preferredVideo = uploadedVideos.find(video => /(^|[^a-z])face([^a-z]|$)/i.test(video.name)) ?? uploadedVideos[0];
  const mediaYoutubeUrl = preferredVideo?.upload?.video_id ? `https://www.youtube.com/watch?v=${preferredVideo.upload.video_id}` : null;
  const activeUploads = videos.filter(video => video.upload && ['queued', 'uploading'].includes(video.upload.status)).length;
  useEffect(() => {
    if (!activeUploads) return;
    const timer = window.setInterval(() => void refresh(), 2500);
    return () => window.clearInterval(timer);
  }, [activeUploads, refresh]);
  function prepareUpload(video: MediaVideo) {
    setSelectedVideo(video);
    setTitle(video.name.split('/').pop()?.replace(/\.mp4$/i, '') ?? video.name);
    setDescription('');
    setPrivacy('unlisted');
  }
  async function submitUpload() {
    if (!selectedVideo) return;
    setSending(true);
    try {
      await api.uploadMediaVideo({ path: selectedVideo.path, title: title.trim(), description, privacy });
      setSelectedVideo(null);
      onToast('Envoi YouTube ajouté à la file');
      await refresh();
    } catch (error) { onToast((error as Error).message); }
    finally { setSending(false); }
  }
  async function deleteLocalVideo(video: MediaVideo) {
    if (!window.confirm(`Supprimer la copie locale de « ${video.name} » ? La vidéo publiée sur YouTube restera disponible.`)) return;
    setDeletingPath(video.path);
    try {
      await api.deleteMediaVideo(video.path);
      onToast('Copie locale supprimée');
      await refresh();
    } catch (error) { onToast((error as Error).message); }
    finally { setDeletingPath(null); }
  }
  async function deleteYouTubeVideo(video: MediaVideo) {
    if (!connected) { onConnect(); return; }
    if (!video.upload?.id || !window.confirm(`Supprimer définitivement « ${video.name} » de YouTube ? Cette action est irréversible${video.local_exists ? ' ; la copie locale restera disponible.' : '.'}`)) return;
    setDeletingYouTubeId(video.upload.id);
    try {
      await api.deleteYouTubeVideo(video.upload.id);
      onToast('Vidéo supprimée de YouTube');
      await refresh();
    } catch (error) { onToast((error as Error).message); }
    finally { setDeletingYouTubeId(null); }
  }
  const formatSize = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Go` : `${(bytes / 1024 ** 2).toLocaleString('fr-FR', { maximumFractionDigits: 0 })} Mo`;
  return <>
    <section className="panel grid gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3"><div><div className="eyebrow">ÉTAPE 1 · PUBLICATION YOUTUBE</div><h2 className="m-0 mt-1 text-sm font-bold text-[#e8ecdf]">Vidéos MP4 disponibles</h2><p className="mb-0 mt-1 text-[10px] text-[#92988c]">Chaque vidéo envoyée est ajoutée à la playlist « Karting ».</p></div><button className="secondary small" onClick={() => void refresh()}><RefreshCw size={14} /> Actualiser</button></div>
    <section className="mb-5 grid grid-cols-[auto_1fr_auto] items-center gap-3 rounded-xl border border-[#3e4930] bg-[#191d15] p-4" aria-label="Étapes du workflow média">
      <span className="grid size-9 place-items-center rounded-full bg-[#c8f05a] font-mono text-sm font-bold text-[#18210e]">1</span>
      <div><div className="font-mono text-[9px] tracking-[.13em] text-[#b9da61]">ÉTAPE 1</div><p className="m-0 mt-1 text-[10px] text-[#92988c]">{videos.length} vidéo{videos.length === 1 ? '' : 's'} disponible{videos.length === 1 ? '' : 's'}{activeUploads ? ` · ${activeUploads} envoi${activeUploads === 1 ? '' : 's'} en cours` : ''}</p></div>
      <span className={`rounded-full border px-2.5 py-1 font-mono text-[9px] ${uploadedVideos.length ? 'border-[#4b6331] text-[#c8f05a]' : 'border-[#343a31] text-[#a6ac9c]'}`}>{loadingVideos ? 'CHARGEMENT' : uploadedVideos.length ? `${uploadedVideos.length} PUBLIÉE${uploadedVideos.length > 1 ? 'S' : ''}` : 'EN COURS'}</span>
    </section>
    {loadingVideos ? <div className="panel grid min-h-40 place-items-center text-xs text-[#92988c]"><LoaderCircle className="spin" /> Chargement des MP4…</div> : videosError ? <div className="panel flex flex-wrap items-center justify-between gap-3 p-4 text-xs text-[#f18a7d]" role="alert"><span>Impossible de charger les vidéos MP4.</span><button className="secondary small" onClick={() => void refresh()}>Réessayer</button></div> : videos.length ? <section className="grid gap-2.5" aria-label="Vidéos MP4 disponibles">{videos.map(video => {
      const upload = video.upload;
      const uploaded = upload?.status === 'uploaded';
      const hasYouTubeVideo = Boolean(upload?.video_id);
      const busy = upload && ['queued', 'uploading'].includes(upload.status);
      return <article key={video.path} className="panel grid grid-cols-[42px_minmax(0,1fr)_auto] items-center gap-3 p-3.5 max-[620px]:grid-cols-[36px_minmax(0,1fr)]">
        <span className="grid size-10 place-items-center rounded-lg border border-[#422b28] bg-[#2b1d1b] text-[#f07a68]"><Film size={18} /></span>
        <div className="min-w-0"><h3 className="m-0 truncate text-xs font-semibold text-[#e5e9df]" title={video.name}>{video.name}</h3><div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[9px] text-[#92988c]">{video.local_exists ? <><span>{formatSize(video.size ?? 0)}</span><span>{new Date(video.modified_at).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })}</span></> : <span>Copie locale supprimée</span>}{upload?.video_id && <><a className="text-[#c8f05a] hover:underline" href={`https://www.youtube.com/watch?v=${upload.video_id}`} target="_blank" rel="noreferrer">Voir sur YouTube ↗</a><a className="text-[#c8f05a] hover:underline" href={`https://studio.youtube.com/video/${upload.video_id}/edit`} target="_blank" rel="noreferrer">Modifier dans Studio ↗</a></>}</div>
          {busy && <div className="mt-2 h-1 overflow-hidden rounded bg-[#302b28]"><i className="block h-full bg-[#f07a68] transition-all" style={{ width: `${Math.max(4, upload.progress)}%` }} /></div>}{upload?.status === 'failed' && <p className="mb-0 mt-1.5 break-words text-[9px] text-[#f18a7d]">{upload.error}</p>}
        </div>
        <div className="max-[620px]:col-span-2 max-[620px]:justify-self-end"><div className="flex flex-wrap items-center justify-end gap-2">{uploaded && video.local_exists && (video.in_use ? <span className="text-[9px] text-[#92988c]">Utilisée par une session</span> : <button className="secondary small" onClick={() => void deleteLocalVideo(video)} disabled={deletingPath === video.path} title="Supprimer la copie locale"><Trash2 size={13} /> {deletingPath === video.path ? 'Suppression…' : 'Supprimer localement'}</button>)}{hasYouTubeVideo && <button className="secondary small" onClick={() => void deleteYouTubeVideo(video)} disabled={deletingYouTubeId === upload?.id} title="Supprimer définitivement sur YouTube"><Trash2 size={13} /> {deletingYouTubeId === upload?.id ? 'Suppression…' : 'Supprimer de YouTube'}</button>}{uploaded && <span className="inline-flex items-center gap-1.5 text-[10px] text-[#c8f05a]"><Check size={13} /> Publiée</span>}{upload?.status === 'failed' && video.local_exists && <button className="secondary small" onClick={() => connected ? prepareUpload(video) : onConnect()}><SquarePlay size={13} /> {connected ? 'Réessayer' : 'Connecter YouTube'}</button>}{!uploaded && !busy && upload?.status !== 'failed' && video.local_exists && <button className="secondary small" onClick={() => connected ? prepareUpload(video) : onConnect()}><SquarePlay size={13} /> {connected ? 'Envoyer sur YouTube' : 'Connecter YouTube'}</button>}{busy && <span className="text-[10px] text-[#c5a58b]">{upload.status === 'queued' ? 'En attente' : `Envoi ${upload.progress}%`}</span>}{!video.local_exists && !hasYouTubeVideo && <span className="text-[10px] text-[#92988c]">Non publiée</span>}</div></div>
      </article>;
    })}</section> : <div className="panel grid min-h-56 place-items-center p-8 text-center"><div><Film size={27} className="mx-auto mb-3 text-[#8fab40]" /><h2 className="m-0 text-sm font-semibold text-[#e5e9df]">Aucun MP4 disponible</h2><p className="mb-0 mt-2 text-[10px] text-[#92988c]">Les vidéos du serveur média apparaîtront ici.</p></div></div>}
    </section>
    {mediaYoutubeUrl ? children(mediaYoutubeUrl) : <section className="grid gap-3 rounded-xl border border-[#2a2e29] bg-[#141612] p-4" aria-label="Étape 2 du workflow média" aria-live="polite">
      <div className="flex items-center justify-between gap-3"><div><div className="font-mono text-[9px] tracking-[.13em] text-[#b9da61]">ÉTAPE 2 · CALAGE VIDÉO</div><h2 className="m-0 mt-1 text-sm font-bold text-[#e8ecdf]">Caler la vidéo de session</h2></div><span className="rounded-full border border-[#343a31] px-2.5 py-1 font-mono text-[9px] text-[#92988c]">VERROUILLÉE</span></div>
      <p className="m-0 text-[10px] text-[#92988c]">Publie au moins une vidéo MP4 sur YouTube pour continuer.</p>
    </section>}
    {selectedVideo && <div className="modal-backdrop" onClick={() => !sending && setSelectedVideo(null)}><div className="upload-modal" role="dialog" aria-modal="true" aria-labelledby="media-upload-title" onClick={event => event.stopPropagation()}><button className="modal-close icon-button" onClick={() => setSelectedVideo(null)} disabled={sending}>×</button><div className="action-icon red"><SquarePlay size={19} /></div><div className="eyebrow">YOUTUBE · PLAYLIST KARTING</div><h2 id="media-upload-title">Publier cette vidéo</h2><p className="modal-sub">{selectedVideo.name} sera envoyée sur la chaîne connectée et ajoutée à la playlist « Karting ».</p><label>Titre<input value={title} onChange={event => setTitle(event.target.value)} maxLength={100} /></label><label>Description<textarea value={description} onChange={event => setDescription(event.target.value)} rows={4} maxLength={5000} placeholder="Description de la vidéo…" /></label><label>Visibilité<select value={privacy} onChange={event => setPrivacy(event.target.value)}><option value="private">Privée</option><option value="unlisted">Non répertoriée</option><option value="public">Publique</option></select></label><div className="modal-actions"><button className="secondary" onClick={() => setSelectedVideo(null)} disabled={sending}>Annuler</button><button className="primary" onClick={() => void submitUpload()} disabled={sending || !title.trim()}>{sending ? <LoaderCircle className="spin" size={14} /> : <Upload size={15} />} Mettre en file d’envoi</button></div></div></div>}
  </>;
}

function GlobalOverlayLayoutEditor({ layout, onLayoutChange, mainVideoSource, onMainVideoSourceChange, selected, youtubeUrl, telemetryPoints, offsetSeconds, onTelemetryValues, saving, onSave }: {
  layout: OverlayWidget[];
  onLayoutChange: (layout: OverlayWidget[]) => void;
  mainVideoSource: NonNullable<KartingSession['main_video_source']>;
  onMainVideoSourceChange: (source: NonNullable<KartingSession['main_video_source']>) => void;
  selected: KartingSession | null;
  youtubeUrl: string;
  telemetryPoints: import('./api').TelemetryPoint[];
  offsetSeconds: number;
  onTelemetryValues: (values: Record<string, number | string>) => void;
  saving: boolean;
  onSave: () => void;
}) {
  const [newMetric, setNewMetric] = useState('');
  const localVideo = Boolean(selected?.video_url);
  const useLocal = mainVideoSource === 'session' || (mainVideoSource === 'auto' && localVideo);
  const useYoutube = mainVideoSource === 'youtube' || (mainVideoSource === 'auto' && !localVideo);
  const hasPreview = useLocal ? localVideo : useYoutube && Boolean(youtubeUrl);
  const updateWidget = (id: string, updates: Partial<OverlayWidget>) => onLayoutChange(layout.map(widget => widget.id === id ? { ...widget, ...updates } : widget));

  return <section className="grid gap-4">
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div><div className="font-mono text-[9px] tracking-[.13em] text-[#b9da61]">CONFIGURATION · TÉLÉMÉTRIE</div><h1 className="m-0 mt-1 text-2xl font-bold text-[#e8ecdf]">Layout global</h1><p className="m-0 mt-1 max-w-2xl text-xs text-[#92988c]">Ce layout est le défaut partagé par les runs. Une session peut le remplacer depuis son étape Overlay dynamique.</p></div>
      <button className="primary" onClick={onSave} disabled={saving}>{saving ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />} {saving ? 'Enregistrement…' : 'Enregistrer le layout global'}</button>
    </header>
    <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(18rem,0.8fr)]">
      <div className="overflow-hidden rounded-xl border border-[#2a2e29] bg-[#090a09]">
        {hasPreview && selected
          ? <YoutubeOverlayPreview key={`global-layout-${mainVideoSource}-${selected.id}-${useLocal ? selected.video_url : youtubeUrl}`} videoSrc={useLocal ? selected.video_url ?? undefined : undefined} url={useYoutube && !useLocal ? youtubeUrl : undefined} points={telemetryPoints} offsetSeconds={offsetSeconds} layout={layout} editable showOverlay onLayoutChange={onLayoutChange} onTelemetryValues={onTelemetryValues} />
          : <div className="grid aspect-video place-content-center gap-2 p-6 text-center text-[#92988c]"><Film className="mx-auto text-[#b9da61]" size={28} /><b className="text-sm text-[#e8ecdf]">Aucune vidéo pour l’aperçu</b><span className="text-xs">Associe une vidéo à un run pour déplacer les instruments sur l’image.</span></div>}
        <div className="flex items-center justify-between gap-3 border-t border-[#292d27] px-4 py-3 font-mono text-[9px] text-[#92988c]"><span>{useLocal ? 'Vidéo embarquée du run' : 'Source YouTube'} · aperçu</span><span>{telemetryPoints.length ? `${telemetryPoints.length.toLocaleString('fr-FR')} points MyChron` : 'Télémétrie indisponible'}</span></div>
      </div>
      <aside className="grid content-start gap-3 rounded-xl border border-[#2a2e29] bg-[#141612] p-4">
        <label className="grid gap-2"><span className="font-mono text-[9px] tracking-[.1em] text-[#b9da61]">VIDÉO PRINCIPALE DU LAYOUT</span><select className="min-w-0 rounded-md border border-[#343a32] bg-[#111310] px-3 py-2 text-xs text-[#dce1d7]" value={mainVideoSource} onChange={event => onMainVideoSourceChange(event.target.value as NonNullable<KartingSession['main_video_source']>)}><option value="auto">Automatique · vidéo locale puis YouTube</option><option value="session">Vidéo embarquée du run</option><option value="youtube">Source YouTube du run</option></select></label>
        <div className="rounded-lg border border-[#2a2e29] bg-[#101210] p-3 text-[11px] leading-5 text-[#92988c]">L’aperçu et le rendu reprennent cette source, les positions et les styles. Le calage temporel reste propre à chaque run.</div>
        <label className="grid gap-2"><span className="font-mono text-[9px] tracking-[.1em] text-[#92988c]">AJOUTER UNE MESURE</span><select className="min-w-0 rounded-md border border-[#343a32] bg-[#111310] px-3 py-2 text-xs text-[#dce1d7]" value={newMetric} onChange={event => {
          const metric = event.target.value;
          setNewMetric('');
          if (!metric || layout.some(widget => widget.metric === metric)) return;
          onLayoutChange([...layout, { id: `${metric}-${Date.now()}`, metric, x: 120, y: 120 + layout.length * 72, width: 280, height: 110, size: 40, color: '#ffffff', visible: true, show_label: true, show_unit: true, background: true, variant: metric === 'speed' ? 'speedometer' : metric === 'rpm' ? 'bar' : 'value' }]);
        }}><option value="">Sélectionner…</option>{OVERLAY_METRICS.filter(metric => !layout.some(widget => widget.metric === metric.id)).map(metric => <option key={metric.id} value={metric.id}>{metric.label}</option>)}</select></label>
        <button className="text-left text-[10px] text-[#b9da61] hover:underline" onClick={() => onLayoutChange(DEFAULT_OVERLAY_LAYOUT.map(widget => ({ ...widget })))}>Réinitialiser le layout</button>
      </aside>
    </div>
    <div className="grid gap-2">
      {layout.map(widget => <div key={widget.id} className="grid gap-3 rounded-lg border border-[#2a2e29] bg-[#141612] p-3 sm:grid-cols-2 xl:grid-cols-4">
        <label className="grid gap-1 text-[9px] text-[#92988c]"><span>MESURE</span><select className="rounded border border-[#343a32] bg-[#111310] p-2 text-xs text-[#dce1d7]" value={widget.metric} onChange={event => updateWidget(widget.id, { metric: event.target.value })}>{OVERLAY_METRICS.map(metric => <option key={metric.id} value={metric.id}>{metric.label}</option>)}</select></label>
        <label className="grid gap-1 text-[9px] text-[#92988c]"><span>STYLE</span><select className="rounded border border-[#343a32] bg-[#111310] p-2 text-xs text-[#dce1d7]" value={widget.variant ?? 'value'} onChange={event => updateWidget(widget.id, { variant: event.target.value as OverlayWidget['variant'] })}><option value="value">Valeur</option><option value="speedometer">Compteur</option><option value="arc">Arc</option><option value="radial">Radial</option><option value="digital">Numérique</option><option value="compass">Boussole</option><option value="bar">Barre</option><option value="chart">Graphique</option><option value="asi">Jauge segmentée</option></select></label>
        {(['x', 'y', 'width', 'height', 'size'] as const).map(key => <label key={key} className="grid gap-1 text-[9px] text-[#92988c]"><span>{{ x: 'X', y: 'Y', width: 'LARGEUR', height: 'HAUTEUR', size: 'TAILLE' }[key]}</span><input className="rounded border border-[#343a32] bg-[#111310] p-2 text-xs text-[#dce1d7]" type="number" min={key === 'size' ? 8 : 0} max={{ x: 1920, y: 1080, width: 900, height: 360, size: 128 }[key]} value={widget[key] ?? (key === 'width' ? 280 : key === 'height' ? 110 : key === 'size' ? 40 : 0)} onChange={event => updateWidget(widget.id, { [key]: Number(event.target.value) })} /></label>)}
        <label className="grid gap-1 text-[9px] text-[#92988c]"><span>COULEUR</span><input className="h-9 w-full rounded border border-[#343a32] bg-[#111310] p-1" type="color" value={widget.color} onChange={event => updateWidget(widget.id, { color: event.target.value })} /></label>
        {(['visible', 'show_label', 'show_unit', 'background'] as const).map(key => <label key={key} className="flex items-center gap-2 text-[10px] text-[#c9d0c3]"><input type="checkbox" checked={widget[key] !== false} disabled={key === 'visible' && widget.visible && layout.filter(item => item.visible).length <= 1} onChange={event => updateWidget(widget.id, { [key]: event.target.checked })} />{{ visible: 'Visible', show_label: 'Libellé', show_unit: 'Unité', background: 'Fond' }[key]}</label>)}
        <button className="text-left text-[10px] text-[#f46a59] hover:underline" disabled={layout.length <= 1} onClick={() => onLayoutChange(layout.filter(item => item.id !== widget.id))}>Supprimer la mesure</button>
      </div>)}
    </div>
  </section>;
}

function App() {
  const [user, setUser] = useState<string | null>(null);
  const [sessions, setSessions] = useState<KartingSession[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [search, setSearch] = useState('');
  const [toast, setToast] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const csvInput = useRef<HTMLInputElement>(null);
  const cookieInput = useRef<HTMLInputElement>(null);
  const [youtubeSourceUrl, setYoutubeSourceUrl] = useState('');
  const [mainVideoSource, setMainVideoSource] = useState<NonNullable<KartingSession['main_video_source']>>('auto');
  const [layoutScope, setLayoutScope] = useState<'global' | 'session'>('global');
  const [globalOverlayLayout, setGlobalOverlayLayout] = useState<GlobalOverlayLayout>({ layout_id: 'layout_karting_1080.xml', overlay_layout: DEFAULT_OVERLAY_LAYOUT.map(widget => ({ ...widget })), main_video_source: 'auto' });
  const [overlayOffset, setOverlayOffset] = useState('0');
  const [layoutId, setLayoutId] = useState('layout_karting_1080.xml');
  const [overlayLayout, setOverlayLayout] = useState<OverlayWidget[]>(DEFAULT_OVERLAY_LAYOUT.map(widget => ({ ...widget })));
  const [telemetryPoints, setTelemetryPoints] = useState<import('./api').TelemetryPoint[]>([]);
  const [telemetryError, setTelemetryError] = useState('');
  const [telemetryLoading, setTelemetryLoading] = useState(false);
  const [previewValues, setPreviewValues] = useState<Record<string, number | string>>({});
  const [layoutEditorOpen, setLayoutEditorOpen] = useState(false);
  const [selectedWidgetId, setSelectedWidgetId] = useState<string | null>(null);
  const [savingOverlay, setSavingOverlay] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadSourceUrl, setUploadSourceUrl] = useState<string | null>(null);
  const [youtubeTitle, setYoutubeTitle] = useState('');
  const [youtubeDescription, setYoutubeDescription] = useState('');
  const [youtubePrivacy, setYoutubePrivacy] = useState('unlisted');
  const [loading, setLoading] = useState(true);
  const [appVersion, setAppVersion] = useState<AppVersion | null>(null);
  const [availableVersion, setAvailableVersion] = useState<string | null>(null);
  const [activeSessionTab, setActiveSessionTab] = useState<'summary' | 'video'>('summary');
  const [activeView, setActiveView] = useState<'sessions' | 'settings' | 'global-layout'>('sessions');
  const selected = sessions.find(item => item.id === selectedId) ?? sessions[0] ?? null;
  const handlePreviewTelemetry = useCallback((values: Record<string, number | string>) => setPreviewValues(values), []);

  useEffect(() => {
    if (!layoutEditorOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLayoutEditorOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [layoutEditorOpen]);

  const load = useCallback(async () => {
    try {
      const [rows, youtube] = await Promise.all([api.sessions(), api.youtube()]);
      setSessions(rows); setConnected(youtube.connected);
      setSelectedId(current => current && rows.some(row => row.id === current) ? current : rows[0]?.id ?? null);
    } catch (e) {
      if ((e as Error).message.includes('Connexion') || (e as Error).message.includes('Session expirée')) setUser(null);
      else setToast((e as Error).message);
    } finally { setLoading(false); }
  }, []);

  useEffect(() => {
    let active = true;
    const checkVersion = () => api.version().then(version => {
      if (!active) return;
      setAppVersion(version);
      setAvailableVersion(isNewerVersion(version.version, clientVersion) ? version.version : null);
    }).catch(() => {
      if (active) setAppVersion(null);
    });
    void checkVersion();
    const timer = window.setInterval(checkVersion, 30_000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  useEffect(() => {
    api.me().then(result => { setUser(result.email); load(); }).catch(() => { setUser(null); setLoading(false); });
  }, [load]);

  useEffect(() => {
    if (!user) return;
    const timer = window.setInterval(() => { if (sessions.some(isBusy)) load(); }, 2500);
    return () => window.clearInterval(timer);
  }, [user, sessions, load]);

  useEffect(() => {
    setActiveSessionTab('summary');
    if (!selected) return;
    let active = true;
    api.candidates(selected.id).then(async found => {
      if (!active) return;
      if (!selected.osv_paths.length && found.osvs[0]) {
        const updated = await api.sources(selected.id, {
          video_path: selected.video_path,
          osv_paths: [found.osvs[0].path],
          csv_path: selected.csv_path,
        });
        if (active) setSessions(rows => rows.map(row => row.id === updated.id ? updated : row));
      }
    }).catch(e => { if (active) setToast((e as Error).message); });
    setYoutubeTitle(selected.youtube_title || selected.title);
    setYoutubeSourceUrl(selected.youtube_source_url || '');
    setOverlayOffset(String(selected.gpx_offset_seconds ?? 0));
    const hasSessionLayout = Boolean(selected.overlay_layout?.length);
    const hasSessionOverride = hasSessionLayout || selected.main_video_source !== null;
    setLayoutScope(hasSessionOverride ? 'session' : 'global');
    api.globalOverlayLayout().then(global => {
      if (!active) return;
      const normalized = { ...global, overlay_layout: global.overlay_layout?.length ? global.overlay_layout : DEFAULT_OVERLAY_LAYOUT.map(widget => ({ ...widget })) };
      setGlobalOverlayLayout(normalized);
      const sessionWidgets = selected.overlay_layout?.length ? selected.overlay_layout : null;
      setLayoutId(hasSessionLayout ? selected.layout_id || normalized.layout_id : normalized.layout_id);
      setOverlayLayout(sessionWidgets || normalized.overlay_layout);
      setMainVideoSource(selected.main_video_source || normalized.main_video_source || 'auto');
    }).catch(error => {
      if (!active) return;
      setToast((error as Error).message);
      setLayoutId(selected.layout_id || 'layout_karting_1080.xml');
      setOverlayLayout(selected.overlay_layout?.length ? selected.overlay_layout : DEFAULT_OVERLAY_LAYOUT.map(widget => ({ ...widget })));
      setMainVideoSource(selected.main_video_source || 'auto');
    });
    return () => { active = false; };
  }, [selectedId]);

  useEffect(() => {
    if (!selected || !selected.csv_path) { setTelemetryPoints([]); setTelemetryError(''); setTelemetryLoading(false); return; }
    setTelemetryPoints([]);
    setTelemetryError('');
    setTelemetryLoading(true);
    let active = true;
    api.telemetry(selected.id).then(result => { if (active) setTelemetryPoints(result.points); }).catch(error => {
      if (active) {
        setTelemetryPoints([]);
        setTelemetryError((error as Error).message);
      }
    }).finally(() => { if (active) setTelemetryLoading(false); });
    return () => { active = false; };
  }, [selected?.id, selected?.csv_path, selected?.osv_paths.join('|')]);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('youtube') === 'connected') { setToast('YouTube est connecté'); history.replaceState({}, '', '/'); load(); }
    if (params.get('youtube') === 'error') { setToast('La connexion YouTube a échoué'); history.replaceState({}, '', '/'); }
  }, [load]);

  const filtered = useMemo(() => sessions
    .filter(item => item.title.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => {
      const dateA = Date.parse(a.run_at || a.created_at || '') || 0;
      const dateB = Date.parse(b.run_at || b.created_at || '') || 0;
      return dateB - dateA;
    }), [sessions, search]);

  async function importCsv(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setImportBusy(true);
    try {
      const created = await api.importCsv(file);
      await load();
      setSelectedId(created.id);
      setToast(`Run « ${created.title} » importé`);
    } catch (e) { setToast((e as Error).message); }
    finally { setImportBusy(false); }
  }

  async function persistSourceSettings(sourceUrl = youtubeSourceUrl.trim()) {
    if (!selected) return;
    const updated = await api.videoOverlay(selected.id, {
      youtube_source_url: sourceUrl || null,
      gpx_offset_seconds: Number(overlayOffset) || 0,
    });
    setSessions(rows => rows.map(row => row.id === updated.id ? updated : row));
    return updated;
  }

  async function persistVideoOverlay(sourceUrl = youtubeSourceUrl.trim()) {
    if (!selected) return;
    let updated: KartingSession | undefined;
    if (layoutScope === 'global') {
      const saved = await api.saveGlobalOverlayLayout({ layout_id: layoutId, overlay_layout: overlayLayout, main_video_source: mainVideoSource });
      setGlobalOverlayLayout(saved);
      updated = await api.videoOverlay(selected.id, { youtube_source_url: sourceUrl || null, main_video_source: null, layout_id: null, overlay_layout: [], gpx_offset_seconds: Number(overlayOffset) || 0 });
    } else {
      updated = await api.videoOverlay(selected.id, { youtube_source_url: sourceUrl || null, main_video_source: mainVideoSource, layout_id: layoutId, overlay_layout: overlayLayout, gpx_offset_seconds: Number(overlayOffset) || 0 });
    }
    if (updated) setSessions(rows => rows.map(row => row.id === updated!.id ? updated! : row));
    return updated;
  }

  async function saveVideoOverlay(sourceUrl = youtubeSourceUrl.trim()) {
    setSavingOverlay(true);
    try { await persistSourceSettings(sourceUrl); setToast('Source YouTube et décalage enregistrés'); }
    catch (error) { setToast((error as Error).message); }
    finally { setSavingOverlay(false); }
  }

  async function saveLayoutConfiguration(sourceUrl = youtubeSourceUrl.trim()) {
    setSavingOverlay(true);
    try { await persistVideoOverlay(sourceUrl); setToast(layoutScope === 'global' ? 'Layout global enregistré' : 'Layout de cette session enregistré'); }
    catch (error) { setToast((error as Error).message); }
    finally { setSavingOverlay(false); }
  }

  async function openGlobalLayoutPage() {
    setActiveView('global-layout');
    setLayoutScope('global');
    try {
      const saved = await api.globalOverlayLayout();
      const normalized = { ...saved, overlay_layout: saved.overlay_layout?.length ? saved.overlay_layout : DEFAULT_OVERLAY_LAYOUT.map(widget => ({ ...widget })) };
      setGlobalOverlayLayout(normalized);
      setOverlayLayout(normalized.overlay_layout.map(widget => ({ ...widget })));
      setLayoutId(normalized.layout_id);
      setMainVideoSource(normalized.main_video_source);
    } catch (error) { setToast((error as Error).message); }
  }

  async function saveGlobalLayoutOnly() {
    setSavingOverlay(true);
    try {
      const saved = await api.saveGlobalOverlayLayout({ layout_id: layoutId, overlay_layout: overlayLayout, main_video_source: mainVideoSource });
      setGlobalOverlayLayout(saved);
      setOverlayLayout(saved.overlay_layout);
      setToast('Layout global enregistré');
    } catch (error) { setToast((error as Error).message); }
    finally { setSavingOverlay(false); }
  }

  async function deleteSession(session: KartingSession) {
    const title = session.title.replaceAll('_', ' ');
    if (!window.confirm(`Supprimer le run « ${title} » ? Le CSV importé et le rendu local seront supprimés. Les fichiers source du NAS et une éventuelle vidéo YouTube resteront en place.`)) return;
    setDeletingId(session.id);
    try {
      await api.deleteSession(session.id);
      await load();
      setToast(`Run « ${title} » supprimé`);
    } catch (e) { setToast((e as Error).message); }
    finally { setDeletingId(null); }
  }

  async function render(sourceUrl = youtubeSourceUrl.trim()) {
    if (!selected) return;
    try { await persistVideoOverlay(sourceUrl); await api.render(selected.id, { publish_to_youtube: false }); await load(); setToast('Rendu ajouté à la file'); }
    catch (e) { setToast((e as Error).message); }
  }

  async function connectYoutube() {
    try { const response = await api.youtubeAuthorize(); location.assign(response.url); }
    catch (e) { setToast((e as Error).message); }
  }

  async function uploadCookies(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try { await api.youtubeCookies(file); setToast('Cookies YouTube enregistrés de façon chiffrée'); }
    catch (error) { setToast((error as Error).message); }
  }

  async function upload(sourceUrl: string | null = youtubeSourceUrl.trim()) {
    if (!selected) return;
    try {
      if (sourceUrl) {
        await persistVideoOverlay(sourceUrl);
        await api.render(selected.id, { publish_to_youtube: true, title: youtubeTitle, description: youtubeDescription, privacy: youtubePrivacy });
        setToast('Export composé puis publication YouTube ajoutés à la file');
      } else {
        await api.upload(selected.id, { title: youtubeTitle, description: youtubeDescription, privacy: youtubePrivacy });
        setToast('Envoi YouTube ajouté à la file');
      }
      setUploadOpen(false); await load();
    }
    catch (e) { setToast((e as Error).message); }
  }

  if (!user) return <Login appVersion={appVersion} onLogin={() => { setLoading(true); api.me().then(r => { setUser(r.email); load(); }).catch(() => setLoading(false)); }} />;
  if (loading) return <div className="boot"><LoaderCircle className="spin" /> Chargement de l’espace karting</div>;

  return <div className="app-shell flex min-h-screen">
    {availableVersion && <AppUpdateBanner version={availableVersion} onReload={() => window.location.reload()} />}
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark"><FlagIcon /></div><div><b>GRIDLINE</b><span>KARTING LAB</span></div></div>
      <div className="side-label">ESPACE DE TRAVAIL</div>
      <button className={`nav-item ${activeView === 'sessions' ? 'active' : ''} max-[820px]:!flex max-[820px]:justify-center max-[820px]:text-[0px] max-[820px]:px-3 max-[820px]:py-3`} onClick={() => setActiveView('sessions')} aria-label="Sessions"><Activity size={17} /> Sessions <span className="nav-count">{sessions.length}</span></button>
      <button className={`nav-item ${activeView === 'settings' || activeView === 'global-layout' ? 'active' : ''} max-[820px]:!flex max-[820px]:justify-center max-[820px]:text-[0px] max-[820px]:px-3 max-[820px]:py-3`} onClick={() => setActiveView('settings')} aria-label="Paramètres"><Settings size={17} /> Paramètres</button>
      <div className="sidebar-spacer" />
      <div className="integrations">
        <div className="integration-head"><span>INTÉGRATIONS</span><Settings2 size={14} /></div>
        <div className="integration-row"><span className="integration-icon"><SquarePlay size={15} /></span><span>YouTube</span><span className={`connection ${connected ? 'on' : ''}`}>{connected ? 'Connecté' : 'À connecter'}</span></div>
        {!connected && <button className="connect-link" onClick={connectYoutube}>Connecter la chaîne <ArrowRightIcon /></button>}
      </div>
      <div className="profile"><div className="avatar">{user.slice(0, 1).toUpperCase()}</div><div className="profile-copy"><b>{user}</b><span>Compte personnel</span></div><button title="Déconnexion" className="icon-button" onClick={async () => { await api.logout(); setUser(null); }}><LogOut size={16} /></button></div>
    </aside>

    <main className="main-area min-w-0 flex-1">
      <header className="topbar"><div className="breadcrumb"><span>WORKSPACE</span><b>/</b><strong>{activeView === 'sessions' ? 'SESSIONS' : 'PARAMÈTRES'}</strong>{activeView === 'global-layout' && <><b>/</b><strong>LAYOUT GLOBAL</strong></>}</div><div className="topbar-right"><div className="system-status"><span className="live-dot" /> MEDIA SERVER ONLINE</div><button className="icon-button top-user" title="Rafraîchir" onClick={load}><RefreshCw size={16} /></button></div></header>
      {activeView === 'sessions' ? <div className="content-wrap">
        <section className="page-heading"><div><div className="eyebrow">ANALYSE VIDÉO · KARTING</div><h1>Sessions <span>de piste.</span></h1><p>Importe tes runs MyChron, puis associe les médias pour préparer tes vidéos.</p></div><div className="heading-actions"><button className="primary" onClick={() => csvInput.current?.click()} disabled={importBusy}>{importBusy ? <LoaderCircle className="spin" size={17} /> : <Upload size={16} />} Importer un CSV</button><input ref={csvInput} type="file" accept=".csv,text/csv" hidden onChange={importCsv} /></div></section>
        <section className="stat-row">
          <div className="stat-card"><span className="stat-icon"><Film size={16} /></span><div><small>RUNS IMPORTÉS</small><strong>{String(sessions.length).padStart(2, '0')}</strong></div><span className="stat-foot">dans la bibliothèque</span></div>
          <div className="stat-card"><span className="stat-icon amber"><Zap size={16} /></span><div><small>RENDU EN COURS</small><strong>{sessions.filter(s => ['queued', 'processing'].includes(s.render_status)).length.toString().padStart(2, '0')}</strong></div><span className="stat-foot">file vidéo</span></div>
          <div className="stat-card"><span className="stat-icon violet"><SquarePlay size={16} /></span><div><small>YOUTUBE</small><strong>{connected ? 'ON' : '—'}</strong></div><span className="stat-foot">{connected ? 'chaîne autorisée' : 'à connecter'}</span></div>
        </section>

        <section className="session-layout">
          <div className="session-list-panel panel">
            <div className="panel-heading"><div><div className="eyebrow">BIBLIOTHÈQUE</div><h2>Runs récents <span className="muted-count">{sessions.length}</span></h2></div></div>
            <div className="search-box"><Search size={16} /><input placeholder="Rechercher une session…" value={search} onChange={e => setSearch(e.target.value)} /></div>
            <div className="session-list">
              {filtered.map((item, index) => <div key={item.id} className={`session-row ${selected?.id === item.id ? 'selected' : ''}`}>
                <button className="session-card" onClick={() => setSelectedId(item.id)}>
                  <div className="session-thumb"><Film size={20} /><span>{String(index + 1).padStart(2, '0')}</span></div><div className="session-card-copy"><b>{item.title.replaceAll('_', ' ')}</b><span className="run-meta"><span><CalendarDays size={11} /> {item.run_at ? new Date(item.run_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : 'Date à renseigner'}</span><span><MapPin size={11} /> {item.track || 'Circuit à renseigner'}</span><span><Timer size={11} /> {formatDuration(item.duration_seconds)}</span></span><div className="session-tags"><span className={item.csv_path ? 'tag good' : 'tag'}>{item.csv_path ? <Check size={11} /> : <span className="tag-dot" />} MyChron</span><span className={item.osv_paths.length ? 'tag good' : 'tag'}>{item.osv_paths.length ? <Check size={11} /> : <span className="tag-dot" />} OSV</span></div></div><ChevronDown className="session-chevron" size={15} />
                </button>
                <button className="icon-button delete-session" onClick={() => deleteSession(item)} disabled={deletingId === item.id || isBusy(item)} title={isBusy(item) ? 'Annule le rendu ou l’envoi en cours avant de supprimer' : 'Supprimer le run'} aria-label={`Supprimer ${item.title.replaceAll('_', ' ')}`}>
                  {deletingId === item.id ? <LoaderCircle className="spin" size={15} /> : <Trash2 size={15} />}
                </button>
              </div>)}
              {!filtered.length && <div className="empty-list"><div className="empty-graphic"><Film size={25} /></div><b>Aucun run importé</b><span>Choisis un export CSV MyChron pour créer ton premier run.</span><button className="secondary small" onClick={() => csvInput.current?.click()}>Importer un CSV</button></div>}
            </div>
            <div className="library-foot"><span className="live-dot" /> Lecture depuis le serveur média</div>
          </div>

          {selected ? <div className="detail-column">
            <div className="flex gap-1.5 rounded-lg border border-[#2a2e29] bg-[#141612] p-1" role="tablist" aria-label="Informations de session">
              <button id="session-tab-summary" role="tab" aria-selected={activeSessionTab === 'summary'} aria-controls="session-panel-summary" className={`flex min-h-[35px] flex-1 items-center justify-center gap-2 rounded-md border px-3 py-2 text-[11px] font-semibold transition-colors ${activeSessionTab === 'summary' ? 'border-[#3e4930] bg-[#252b1f] text-[#c8f05a]' : 'border-transparent text-[#9da297] hover:bg-[#20241e] hover:text-[#e8ecdf]'}`} onClick={() => setActiveSessionTab('summary')}><Activity size={14} /> Résumé</button>
              <button id="session-tab-video" role="tab" aria-selected={activeSessionTab === 'video'} aria-controls="session-panel-video" className={`flex min-h-[35px] flex-1 items-center justify-center gap-2 rounded-md border px-3 py-2 text-[11px] font-semibold transition-colors ${activeSessionTab === 'video' ? 'border-[#3e4930] bg-[#252b1f] text-[#c8f05a]' : 'border-transparent text-[#9da297] hover:bg-[#20241e] hover:text-[#e8ecdf]'}`} onClick={() => setActiveSessionTab('video')}><Film size={14} /> Médias</button>
            </div>
            {activeSessionTab === 'summary' ? <div id="session-panel-summary" role="tabpanel" aria-labelledby="session-tab-summary" className="grid min-w-0 gap-3">
              <RunDetails key={selected.id} session={selected} onSaved={updated => { setSessions(rows => rows.map(row => row.id === updated.id ? updated : row)); setToast('Date, heure et circuit enregistrés'); }} onError={message => setToast(message)} />
              <SessionSummary session={selected} telemetryPoints={telemetryPoints} connected={connected} />
            </div> : <div id="session-panel-video" role="tabpanel" aria-labelledby="session-tab-video" className="grid min-w-0 gap-3">
            <MediaWorkflow connected={connected} onConnect={connectYoutube} onToast={setToast}>{mediaYoutubeUrl => {
            const stepYoutubeUrl = mediaYoutubeUrl || youtubeSourceUrl.trim();
            const effectiveVideoSource = selected.main_video_source || globalOverlayLayout.main_video_source;
            const hasRenderVideo = effectiveVideoSource === 'session' ? Boolean(selected.video_path) : effectiveVideoSource === 'youtube' ? Boolean(stepYoutubeUrl) : Boolean(selected.video_path || stepYoutubeUrl);
            const canRender = Boolean(selected.csv_path && selected.osv_paths.length && hasRenderVideo);
            const overlayUsesLocalVideo = mainVideoSource === 'session' || (mainVideoSource === 'auto' && Boolean(selected.video_url));
            const overlayUsesYoutubeVideo = mainVideoSource === 'youtube' || (mainVideoSource === 'auto' && !selected.video_url && Boolean(stepYoutubeUrl));
            return <>
            <div className="grid min-w-0 gap-3">
            <div className="video-panel panel">
              <div className="video-toolbar"><div className="video-title"><span className="record-dot" /> <b>{selected.title.replaceAll('_', ' ')}</b><span className="chip">CALAGE VIDÉO</span></div><button className="icon-button" onClick={() => setToast('La vidéo de calage reste en lecture seule')} title="Informations fichier"><Settings2 size={16} /></button></div>
              <div className="overlay-workspace-grid"><div className="overlay-workspace-video">
              {stepYoutubeUrl
                ? <YoutubeOverlayPreview key={`calibration-${stepYoutubeUrl}`} url={stepYoutubeUrl} points={telemetryPoints} offsetSeconds={Number(overlayOffset) || 0} layout={overlayLayout} showOverlay={false} onTelemetryValues={handlePreviewTelemetry} />
                : <div className="video-empty"><Play size={28} /><b>Aucune vidéo YouTube disponible</b><span>Publie une vidéo depuis l’étape 1 pour préparer la session.</span></div>}
              <div className="video-meta"><span><Film size={13} /> Source YouTube · aperçu vidéo</span><span><Activity size={13} /> {telemetryPoints.length ? `${telemetryPoints.length} points MyChron` : 'Sync OSV + MyChron'}</span></div>
              </div><div className="overlay-workspace-controls">
              {stepYoutubeUrl && <div className="overlay-live-readouts" aria-label="Télémétrie synchronisée">
                {['speed', 'rpm', 'gear', 'lap', 'lap_time', 'engine_temp'].map(metric => <div className="overlay-live-readout" key={metric}><span>{OVERLAY_METRICS.find(item => item.id === metric)?.label}</span><b>{displayTelemetryValue(previewValues, metric)}</b></div>)}
              </div>}
              <div className="overlay-config">
                <label><span>URL DE LA VIDÉO YOUTUBE · {mediaYoutubeUrl ? 'CHOISIE AUTOMATIQUEMENT' : 'SOURCE MANUELLE'}</span><input value={mediaYoutubeUrl || youtubeSourceUrl} onChange={event => setYoutubeSourceUrl(event.target.value)} readOnly={Boolean(mediaYoutubeUrl)} placeholder="https://www.youtube.com/watch?v=…" /></label>
                <label><span>DÉCALAGE DE SYNCHRO (S)</span><input type="number" step="0.1" value={overlayOffset} onChange={event => setOverlayOffset(event.target.value)} /></label>
                <button className="secondary small" onClick={() => saveVideoOverlay(stepYoutubeUrl)} disabled={savingOverlay}>{savingOverlay ? 'Enregistrement…' : 'Enregistrer la configuration'}</button>
                <div className="youtube-cookie-config"><span>VIDÉO PRIVÉE / NON RÉPERTORIÉE</span><button className="secondary small" onClick={() => cookieInput.current?.click()}><Upload size={13} /> Importer les cookies YouTube</button><input ref={cookieInput} type="file" accept=".txt,text/plain" hidden onChange={uploadCookies} /></div>
              </div>
              </div></div>
            </div>
            <div className={`video-panel panel${layoutEditorOpen ? ' layout-editor-fullscreen' : ''}`}>
              <div className="video-toolbar"><div className="video-title"><span className="record-dot" /> <b>{selected.title.replaceAll('_', ' ')}</b><span className="chip">ÉTAPE 3 · OVERLAY DYNAMIQUE</span></div>{layoutEditorOpen && <button className="secondary small" onClick={() => setLayoutEditorOpen(false)}><X size={14} /> Fermer l’éditeur</button>}</div>
              <div className="overlay-workspace-grid"><div className="overlay-workspace-video">
                {overlayUsesLocalVideo && selected.video_url
                  ? <YoutubeOverlayPreview key={`overlay-${selected.id}-${selected.video_url}`} videoSrc={selected.video_url} points={telemetryPoints} offsetSeconds={Number(overlayOffset) || 0} layout={overlayLayout} editable={layoutEditorOpen} showOverlay onLayoutChange={setOverlayLayout} onTelemetryValues={handlePreviewTelemetry} />
                  : overlayUsesYoutubeVideo && stepYoutubeUrl
                    ? <YoutubeOverlayPreview key={`overlay-${selected.id}-${stepYoutubeUrl}`} url={stepYoutubeUrl} points={telemetryPoints} offsetSeconds={Number(overlayOffset) || 0} layout={overlayLayout} editable={layoutEditorOpen} showOverlay onLayoutChange={setOverlayLayout} onTelemetryValues={handlePreviewTelemetry} />
                    : <div className="video-empty"><Play size={28} /><b>Aucune vidéo disponible pour l’overlay</b><span>Associe une vidéo de session pour prévisualiser l’incrustation.</span></div>}
                <div className="video-meta"><span><Gauge size={13} /> {overlayUsesLocalVideo ? 'Vidéo embarquée du run' : 'Source YouTube'} · aperçu de l’incrustation</span><span><Activity size={13} /> Overlay dynamique MyChron</span></div>
              </div><div className="overlay-workspace-controls"><div className="overlay-live-readouts" aria-label="Télémétrie de l’overlay">
                {['speed', 'rpm', 'gear', 'lap', 'lap_time', 'engine_temp'].map(metric => <div className="overlay-live-readout" key={metric}><span>{OVERLAY_METRICS.find(item => item.id === metric)?.label}</span><b>{displayTelemetryValue(previewValues, metric)}</b></div>)}
              </div>{telemetryLoading && <p className="m-0 px-3 pb-3 text-[10px] text-[#92988c]">Chargement des données MyChron…</p>}{telemetryError && <p className="m-0 px-3 pb-3 text-[10px] text-[#f2b84b]">{telemetryError}</p>}</div></div>
              <div className="overlay-layout-editor rounded-b-xl border-t border-[#292d27] bg-[#141612]">
                <div className="overlay-layout-heading">
                  <div><b>CONFIGURATION DE L’INCRUSTATION</b><span>Place les données MyChron sur la vidéo choisie dans le layout.</span><span>La prévisualisation et la vidéo exportée utilisent les mêmes mesures et positions.</span></div>
                  <button className="secondary small" onClick={() => setLayoutEditorOpen(value => !value)}>{layoutEditorOpen ? 'Fermer l’éditeur' : 'Configurer l’overlay'}</button>
                </div>
                {layoutEditorOpen && <>
                <div className="overlay-layout-heading"><label><span>PORTÉE DU LAYOUT</span><select value={layoutScope} onChange={event => {
                  const scope = event.target.value as 'global' | 'session';
                  setLayoutScope(scope);
                  if (scope === 'global') {
                    setLayoutId(globalOverlayLayout.layout_id);
                    setOverlayLayout(globalOverlayLayout.overlay_layout);
                    setMainVideoSource(globalOverlayLayout.main_video_source);
                  } else {
                    setLayoutId(selected.overlay_layout?.length ? selected.layout_id : globalOverlayLayout.layout_id);
                    setOverlayLayout(selected.overlay_layout?.length ? selected.overlay_layout : globalOverlayLayout.overlay_layout.map(widget => ({ ...widget })));
                    setMainVideoSource(selected.main_video_source || globalOverlayLayout.main_video_source);
                  }
                }}><option value="global">Layout global · défaut des sessions</option><option value="session">Surcharge pour cette session</option></select></label><span className="text-[10px] text-[#92988c]">{layoutScope === 'global' ? 'Utilisé par tous les runs sans surcharge.' : 'Remplace le layout global pour ce run.'}</span></div>
                <div className="overlay-layout-heading"><label><span>VIDÉO PRINCIPALE DE CE LAYOUT</span><select value={mainVideoSource} onChange={event => setMainVideoSource(event.target.value as NonNullable<KartingSession['main_video_source']>)}><option value="auto">Automatique (locale puis YouTube)</option><option value="session">Vidéo embarquée de la session</option><option value="youtube">Source YouTube</option></select></label><button className="secondary small" onClick={() => saveLayoutConfiguration(stepYoutubeUrl)} disabled={savingOverlay}>{savingOverlay ? 'Enregistrement…' : layoutScope === 'global' ? 'Enregistrer le layout global' : 'Enregistrer pour cette session'}</button></div>
                <div className="overlay-layout-heading">
                  <select aria-label="Ajouter une mesure" value="" onChange={event => {
                    const metric = event.target.value;
                    if (!metric) return;
                    const definition = OVERLAY_METRICS.find(item => item.id === metric);
                    if (!definition || overlayLayout.some(widget => widget.metric === metric)) return;
                    setOverlayLayout(current => [...current, { id: `${metric}-${Date.now()}`, metric, x: 120, y: 120 + current.length * 80, width: 280, height: 110, size: 40, color: '#ffffff', visible: true, show_label: true, show_unit: true, background: true, variant: metric === 'speed' ? 'speedometer' : metric === 'rpm' ? 'bar' : 'value' }]);
                    event.target.value = '';
                  }}><option value="">Ajouter une mesure…</option>{OVERLAY_METRICS.filter(metric => !overlayLayout.some(widget => widget.metric === metric.id)).map(metric => <option key={metric.id} value={metric.id}>{metric.label}</option>)}</select>
                </div>
                <div className="overlay-widget-list">{overlayLayout.map(widget => <div className={`overlay-widget-row ${selectedWidgetId === widget.id ? 'active' : ''}`} key={widget.id} onClick={() => setSelectedWidgetId(widget.id)}>
                  <label><span>MESURE</span><select value={widget.metric} onChange={event => setOverlayLayout(current => current.map(item => item.id === widget.id ? { ...item, metric: event.target.value } : item))}>{OVERLAY_METRICS.map(metric => <option key={metric.id} value={metric.id}>{metric.label}</option>)}</select></label>
                  <label><span>X</span><input type="number" min="0" max="1920" value={widget.x} onChange={event => setOverlayLayout(current => current.map(item => item.id === widget.id ? { ...item, x: Number(event.target.value) } : item))} /></label>
                  <label><span>Y</span><input type="number" min="0" max="1080" value={widget.y} onChange={event => setOverlayLayout(current => current.map(item => item.id === widget.id ? { ...item, y: Number(event.target.value) } : item))} /></label>
                  <label><span>LARGEUR</span><input type="number" min="80" max="900" value={widget.width ?? 280} onChange={event => setOverlayLayout(current => current.map(item => item.id === widget.id ? { ...item, width: Number(event.target.value) } : item))} /></label>
                  <label><span>HAUTEUR</span><input type="number" min="40" max="360" value={widget.height ?? 110} onChange={event => setOverlayLayout(current => current.map(item => item.id === widget.id ? { ...item, height: Number(event.target.value) } : item))} /></label>
                  <label><span>TAILLE TEXTE</span><input type="number" min="8" max="128" value={widget.size} onChange={event => setOverlayLayout(current => current.map(item => item.id === widget.id ? { ...item, size: Number(event.target.value) } : item))} /></label>
                  <label><span>COULEUR</span><input type="color" value={widget.color} onChange={event => setOverlayLayout(current => current.map(item => item.id === widget.id ? { ...item, color: event.target.value } : item))} /></label>
                  <label><span>STYLE</span><select value={widget.variant ?? 'value'} onChange={event => setOverlayLayout(current => current.map(item => item.id === widget.id ? { ...item, variant: event.target.value as OverlayWidget['variant'] } : item))}><option value="value">Valeur</option><option value="speedometer">Compteur</option><option value="arc">Arc</option><option value="radial">Radial</option><option value="digital">Numérique</option><option value="compass">Boussole</option><option value="bar">Barre</option><option value="chart">Graphique</option><option value="asi">Jauge segmentée</option></select></label>
                  <label className="overlay-widget-visible"><input type="checkbox" checked={widget.visible} disabled={widget.visible && overlayLayout.filter(item => item.visible).length <= 1} onChange={event => setOverlayLayout(current => current.map(item => item.id === widget.id ? { ...item, visible: event.target.checked } : item))} /><span>Visible</span></label>
                  <label className="overlay-widget-visible"><input type="checkbox" checked={widget.show_label !== false} onChange={event => setOverlayLayout(current => current.map(item => item.id === widget.id ? { ...item, show_label: event.target.checked } : item))} /><span>Libellé</span></label>
                  <label className="overlay-widget-visible"><input type="checkbox" checked={widget.show_unit !== false} onChange={event => setOverlayLayout(current => current.map(item => item.id === widget.id ? { ...item, show_unit: event.target.checked } : item))} /><span>Unité</span></label>
                  <label className="overlay-widget-visible"><input type="checkbox" checked={widget.background !== false} onChange={event => setOverlayLayout(current => current.map(item => item.id === widget.id ? { ...item, background: event.target.checked } : item))} /><span>Fond</span></label>
                  <button className="text-button danger" disabled={overlayLayout.length <= 1} onClick={() => setOverlayLayout(current => current.filter(item => item.id !== widget.id))}>Supprimer</button>
                </div>)}</div>
                <button className="text-button" onClick={() => setOverlayLayout(DEFAULT_OVERLAY_LAYOUT.map(widget => ({ ...widget })))}>Réinitialiser le layout</button>
                </>}
              </div>
            </div>

            <div className="action-grid">
              <div className="panel render-card"><div className="action-icon lime"><Gauge size={18} /></div><div className="action-copy"><div className="eyebrow">INCRUSTATION KARTING</div><h3>Créer la vidéo embarquée</h3><p>Vitesse, tours, régime moteur et données disponibles du MyChron.</p></div>
                {['queued', 'processing'].includes(selected.render_status) ? <div className="job-state"><div className="job-line"><span>{selected.render_message || 'Rendu en cours'}</span><strong>{selected.render_progress}%</strong></div><div className="progress"><i style={{ width: `${Math.max(4, selected.render_progress)}%` }} /></div><button className="text-button danger" onClick={() => api.cancelRender(selected.id).then(load)}>Annuler le rendu</button></div>
                  : selected.render_status === 'completed' && selected.output_url ? <div className="render-ready"><span className="status-ok"><Check size={13} /> PRÊT</span><a className="secondary small" href={selected.output_url} download><ArrowDownToLine size={14} /> Télécharger</a><button className="primary small" onClick={() => { setUploadSourceUrl(null); setUploadOpen(true); }} disabled={!connected}><SquarePlay size={14} /> Envoyer sur YouTube</button></div>
                    : <button className="primary action-button" onClick={stepYoutubeUrl && connected ? () => { setUploadSourceUrl(stepYoutubeUrl); setUploadOpen(true); } : () => render(stepYoutubeUrl)} disabled={!canRender || ['queued', 'processing'].includes(selected.render_status)}><Clapperboard size={16} /> {selected.render_status === 'failed' ? 'Relancer l’export' : stepYoutubeUrl && connected ? 'Exporter et publier sur YouTube' : 'Générer le rendu'} <ArrowRightIcon /></button>}
                {selected.render_status === 'failed' && <div className="inline-error">{selected.render_message}</div>}
              </div>
              <div className="panel youtube-card"><div className="action-icon red"><SquarePlay size={18} /></div><div className="action-copy"><div className="eyebrow">PUBLICATION</div><h3>Chaîne YouTube</h3><p>{connected ? 'La même chaîne que le dashboard parapente.' : 'Autorise ta chaîne pour envoyer les rendus.'}</p></div>
                {selected.youtube_status === 'uploading' || selected.youtube_status === 'queued' ? <div className="job-state"><div className="job-line"><span>{selected.youtube_status === 'queued' && selected.youtube_source_url && ['queued', 'processing'].includes(selected.render_status) ? 'Export vidéo avant publication' : selected.youtube_status === 'queued' ? 'En attente d’envoi' : 'Envoi en cours'}</span><strong>{selected.youtube_progress}%</strong></div><div className="progress red-progress"><i style={{ width: `${Math.max(4, selected.youtube_progress)}%` }} /></div><button className="text-button danger" onClick={() => api.cancelUpload(selected.id).then(load)}>Annuler l’envoi</button></div>
                  : selected.youtube_status === 'uploaded' && selected.youtube_video_id ? <div className="render-ready"><span className="status-ok"><Check size={13} /> EN LIGNE</span><a className="secondary small" href={`https://www.youtube.com/watch?v=${selected.youtube_video_id}`} target="_blank" rel="noreferrer">Voir la vidéo ↗</a><a className="secondary small" href={`https://studio.youtube.com/video/${selected.youtube_video_id}/edit`} target="_blank" rel="noreferrer">Modifier dans Studio ↗</a></div>
                    : <button className="secondary action-button" onClick={connected ? () => { setUploadSourceUrl(null); setUploadOpen(true); } : connectYoutube} disabled={connected && selected.render_status !== 'completed'}><SquarePlay size={16} /> {connected ? 'Préparer la publication' : 'Connecter YouTube'} <ArrowRightIcon /></button>}
                {selected.youtube_status === 'failed' && <div className="inline-error">{selected.youtube_error}</div>}
              </div>
            </div>
            </div>
            </>;
            }}</MediaWorkflow>
            </div>}
          </div> : <div className="panel detail-empty"><div className="empty-graphic"><Film size={28} /></div><h2>Ta prochaine session commence ici.</h2><p>Importe le CSV MyChron du run pour commencer.</p><button className="primary" onClick={() => csvInput.current?.click()}><Upload size={15} /> Importer un CSV</button></div>}
        </section>
        <footer className="page-footer"><span>GRIDLINE <i>·</i> SESSION CONTROL</span><span>VIDEO PIPELINE <b className="footer-on">● ONLINE</b></span></footer>
      </div> : activeView === 'settings' ? <div className="content-wrap">
        <section className="page-heading"><div><div className="eyebrow">PRÉFÉRENCES · KARTING</div><h1>Paramètres</h1><p>Configure les réglages partagés par tes sessions.</p></div></section>
        <section className="panel grid gap-4 p-5 sm:grid-cols-[auto_1fr_auto] sm:items-center">
          <div className="grid h-11 w-11 place-items-center rounded-xl bg-[#20261a] text-[#c2ed48]"><Gauge size={20} /></div>
          <div><div className="eyebrow">TÉLÉMÉTRIE · CONFIGURATION GLOBALE</div><h2 className="m-0 mt-1 text-base font-bold text-[#e8ecdf]">Overlay dynamique</h2><p className="m-0 mt-1 text-xs text-[#92988c]">Choisis la vidéo de référence et règle les mesures, leur position et leur apparence. Ce layout s’applique par défaut à tous les runs.</p></div>
          <button className="secondary" onClick={() => void openGlobalLayoutPage()}>Configurer le layout global <ArrowRightIcon /></button>
        </section>
      </div> : <div className="content-wrap">
        <button className="text-button mb-4" onClick={() => setActiveView('settings')}>← Retour aux paramètres</button>
        <GlobalOverlayLayoutEditor layout={overlayLayout} onLayoutChange={setOverlayLayout} mainVideoSource={mainVideoSource} onMainVideoSourceChange={setMainVideoSource} selected={selected} youtubeUrl={youtubeSourceUrl} telemetryPoints={telemetryPoints} offsetSeconds={Number(overlayOffset) || 0} onTelemetryValues={handlePreviewTelemetry} saving={savingOverlay} onSave={() => void saveGlobalLayoutOnly()} />
      </div>}
    </main>
    {uploadOpen && selected && <div className="modal-backdrop" onClick={() => setUploadOpen(false)}><div className="upload-modal" onClick={e => e.stopPropagation()}><button className="modal-close icon-button" onClick={() => setUploadOpen(false)}>×</button><div className="action-icon red"><SquarePlay size={19} /></div><div className="eyebrow">YOUTUBE · PUBLICATION</div><h2>{uploadSourceUrl ? 'Exporter et publier' : 'Préparer l’envoi'}</h2><p className="modal-sub">{uploadSourceUrl ? 'La vidéo YouTube source sera téléchargée, incrustée selon le layout et la synchronisation choisis, puis publiée sur la chaîne autorisée.' : 'La vidéo incrustée sera envoyée sur la chaîne autorisée.'}</p><label>Titre<input value={youtubeTitle} onChange={e => setYoutubeTitle(e.target.value)} maxLength={100} /></label><label>Description<textarea value={youtubeDescription} onChange={e => setYoutubeDescription(e.target.value)} rows={4} maxLength={5000} placeholder="Ajoute un contexte à ce run…" /></label><label>Visibilité<select value={youtubePrivacy} onChange={e => setYoutubePrivacy(e.target.value)}><option value="private">Privée</option><option value="unlisted">Non répertoriée</option><option value="public">Publique</option></select></label><div className="modal-actions"><button className="secondary" onClick={() => setUploadOpen(false)}>Annuler</button><button className="primary" onClick={() => upload(uploadSourceUrl)}><Upload size={15} /> {uploadSourceUrl ? 'Lancer l’export et l’envoi' : 'Mettre en file d’envoi'}</button></div></div></div>}
    {appVersion && <VersionBadge appVersion={appVersion} />}
    {toast && <button className="toast" onClick={() => setToast('')}>{toast}<span>×</span></button>}
  </div>;
}

export default App;
