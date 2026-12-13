import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type { OverlayWidget, TelemetryPoint } from './api';

type Player = { destroy: () => void; getCurrentTime: () => number; getDuration: () => number; getPlayerState: () => number; playVideo: () => void; pauseVideo: () => void; seekTo: (seconds: number, allowSeekAhead: boolean) => void };
type YoutubeApi = { Player: new (element: HTMLElement, options: Record<string, unknown>) => Player };
let apiPromise: Promise<YoutubeApi> | null = null;

export const DEFAULT_OVERLAY_LAYOUT: OverlayWidget[] = [
  { id: 'speed', metric: 'speed', x: 42, y: 840, width: 310, height: 190, size: 70, color: '#ffffff', visible: true, show_label: true, show_unit: true, background: true, variant: 'speedometer' },
  { id: 'rpm', metric: 'rpm', x: 370, y: 870, width: 330, height: 150, size: 52, color: '#d8ff69', visible: true, show_label: true, show_unit: true, background: true, variant: 'bar' },
  { id: 'gear', metric: 'gear', x: 700, y: 890, width: 150, height: 110, size: 56, color: '#ffffff', visible: true, show_label: true, show_unit: false, background: true, variant: 'value' },
  { id: 'lap', metric: 'lap', x: 1510, y: 60, width: 220, height: 100, size: 42, color: '#ffffff', visible: true, show_label: true, show_unit: false, background: true, variant: 'value' },
  { id: 'lap_time', metric: 'lap_time', x: 1510, y: 175, width: 300, height: 105, size: 40, color: '#d8ff69', visible: true, show_label: true, show_unit: true, background: true, variant: 'value' },
];

export const OVERLAY_METRICS = [
  { id: 'speed', label: 'Vitesse', keys: ['speed', 'gps speed', 'speed_kmh', 'speed_kph', 'speed kmh', 'speed kph'], factor: 3.6, unit: 'km/h', max: 240 },
  { id: 'rpm', label: 'Régime moteur', keys: ['cad', 'cadence', 'rpm', 'engine rpm', 'engine speed'], factor: 1, unit: 'tr/min', max: 16000 },
  { id: 'gear', label: 'Rapport', keys: ['calculated gear', 'gear'], factor: 1, unit: '' },
  { id: 'lap', label: 'Tour', keys: ['lap', 'lap number', 'lap_num'], factor: 1, unit: '' },
  { id: 'lap_time', label: 'Temps au tour', keys: ['laptime str', 'lap time', 'laptime'], factor: 1, unit: '' },
  { id: 'engine_temp', label: 'Température moteur', keys: ['atemp', 'temp', 'engine temp', 'temperature'], factor: 1, unit: '°C', max: 150 },
  { id: 'exhaust_temp', label: 'Température échappement', keys: ['exhaust temp', 'exhaust temperature'], factor: 1, unit: '°C' },
  { id: 'heart_rate', label: 'Fréquence cardiaque', keys: ['hr', 'heart rate'], factor: 1, unit: 'bpm' },
] as const;

function youtubeApi(): Promise<YoutubeApi> {
  const win = window as Window & { YT?: YoutubeApi; onYouTubeIframeAPIReady?: () => void };
  if (win.YT) return Promise.resolve(win.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    const previous = win.onYouTubeIframeAPIReady;
    win.onYouTubeIframeAPIReady = () => { previous?.(); if (win.YT) resolve(win.YT); else reject(new Error('API YouTube indisponible')); };
    if (!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
      const script = document.createElement('script'); script.src = 'https://www.youtube.com/iframe_api'; script.async = true;
      script.onerror = () => reject(new Error('Chargement du lecteur YouTube impossible'));
      document.head.appendChild(script);
    }
  });
  return apiPromise;
}

function videoId(url: string): string | null {
  try {
    const parsed = new URL(url);
    const pathParts = parsed.pathname.split('/').filter(Boolean);
    const id = parsed.hostname.includes('youtu.be') ? pathParts[0] : parsed.searchParams.get('v') ?? pathParts[pathParts.length - 1];
    return id && /^[\w-]{11}$/.test(id) ? id : null;
  } catch { return null; }
}

function interpolateValues(points: TelemetryPoint[], videoSeconds: number, offsetSeconds: number) {
  const samples = points.flatMap(point => {
    const time = point.timestamp ? Date.parse(point.timestamp) : NaN;
    return Number.isFinite(time) ? [{ time, values: point.values }] : [];
  });
  if (!samples.length) return {} as Record<string, number | string>;
  const target = samples[0].time + (videoSeconds - offsetSeconds) * 1000;
  if (target < samples[0].time || target > samples[samples.length - 1].time) return {};
  let low = 0;
  let high = samples.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (samples[middle].time < target) low = middle + 1;
    else high = middle;
  }
  const after = samples[low];
  const before = samples[Math.max(0, low - 1)];
  if (before === after || after.time === before.time) return after.values;
  const ratio = Math.max(0, Math.min(1, (target - before.time) / (after.time - before.time)));
  const values: Record<string, number | string> = {};
  const keys = new Set([...Object.keys(before.values), ...Object.keys(after.values)]);
  for (const key of keys) {
    const first = before.values[key];
    const second = after.values[key];
    if (typeof first === 'number' && typeof second === 'number' && Number.isFinite(first) && Number.isFinite(second)) {
      values[key] = first + (second - first) * ratio;
    } else {
      values[key] = ratio < 0.5 ? first ?? second ?? '' : second ?? first ?? '';
    }
  }
  return values;
}

function metricValue(values: Record<string, number | string>, metricId: string, showUnit = true): string {
  const metric = OVERLAY_METRICS.find(item => item.id === metricId);
  if (!metric) return '—';
  const normalize = (name: string) => name.toLowerCase().replaceAll('_', ' ').replaceAll('-', ' ').replace(/\s+/g, ' ').trim();
  const metricKeys = new Set<string>(metric.keys.map(normalize));
  const key = Object.keys(values).find(name => metricKeys.has(normalize(name)) && values[name] !== '');
  if (!key) return '—';
  const raw = values[key];
  const isKartingSpeed = metricId === 'speed' && ['speed_kmh', 'speed_kph', 'speed kmh', 'speed kph'].includes(normalize(key));
  const factor = metricId === 'speed' && !isKartingSpeed ? 3.6 : 1;
  const value = typeof raw === 'number' ? (raw * factor).toLocaleString('fr-FR', { maximumFractionDigits: 0 }) : String(raw);
  return showUnit && metric.unit ? `${value} ${metric.unit}` : value;
}

function gaugePoint(angle: number, radius: number) {
  const radians = (angle * Math.PI) / 180;
  return { x: 50 + Math.cos(radians) * radius, y: 50 + Math.sin(radians) * radius };
}

export function TelemetryInstrument({ metricId, variant = 'value', value, color }: { metricId: string; variant?: OverlayWidget['variant']; value: string; color: string }) {
  const legacyGauge = variant === 'gauge';
  const model = legacyGauge ? (metricId === 'speed' ? 'speedometer' : 'bar') : (variant ?? 'value');
  const number = Number(value.replace(/[^\d,.-]/g, '').replace(',', '.')) || 0;
  const maximum = metricId === 'speed' ? 240 : metricId === 'rpm' ? 16000 : metricId.includes('temp') ? 150 : metricId === 'heart_rate' ? 220 : metricId === 'gear' ? 8 : metricId === 'lap' ? 60 : 100;
  const ratio = Math.max(0, Math.min(1, number / maximum));
  const point = gaugePoint(-225 + ratio * 270, 33);
  const arc = (start: number, end: number, radius: number) => {
    const first = gaugePoint(start, radius);
    const last = gaugePoint(end, radius);
    return `M ${first.x} ${first.y} A ${radius} ${radius} 0 ${Math.abs(end - start) > 180 ? 1 : 0} 1 ${last.x} ${last.y}`;
  };
  const dial = model === 'speedometer' || model === 'asi';
  if (model === 'value') return <strong>{value}</strong>;
  if (model === 'digital') return <div className="flex min-h-0 flex-1 flex-col justify-center gap-[8%] rounded-lg border border-cyan-300/50 bg-slate-950/75 px-[8%] text-white"><strong className="font-mono" style={{ color }}>{value}</strong><div className="h-[8%] min-h-[3px] overflow-hidden rounded-full bg-white/15"><i className="block h-full rounded-full bg-cyan-300 transition-[width] duration-150" style={{ width: `${ratio * 100}%` }} /></div></div>;
  if (model === 'bar') return <div className="flex min-h-0 flex-1 flex-col justify-center gap-[7%]"><strong>{value}</strong>{metricId === 'rpm' ? <div className="flex h-[.38em] min-h-[4px] gap-[.12em]" aria-hidden="true">{Array.from({ length: 16 }, (_, index) => <i key={index} className="flex-1 rounded-sm transition-colors duration-100" style={{ background: ratio >= (index + 1) / 16 ? index >= 13 ? '#ff5a47' : color : `${color}28` }} />)}</div> : <div className="relative h-[18%] min-h-[4px] overflow-hidden rounded-full border border-white/30 bg-slate-950/70"><i className="block h-full rounded-full bg-gradient-to-r from-cyan-400 via-emerald-300 to-amber-300 transition-[width] duration-150" style={{ width: `${ratio * 100}%` }} /></div>}</div>;
  if (model === 'chart') return <div className="relative min-h-0 flex-1 text-white"><svg viewBox="0 0 100 100" className="absolute inset-0 h-full w-full" preserveAspectRatio="none" aria-hidden="true"><rect x="2" y="8" width="96" height="84" rx="6" fill="rgba(2,6,23,.78)" stroke="rgba(255,255,255,.22)"/><path d="M4 76H96M4 54H96M4 32H96" stroke="rgba(255,255,255,.15)" strokeDasharray="2 3"/><path d={`M4 76 L15 70 L26 72 L37 51 L48 57 L59 36 L70 42 L81 ${30 + (1 - ratio) * 32} L96 ${92 - ratio * 70}`} fill="none" stroke={color} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/><circle cx="96" cy={92 - ratio * 70} r="3" fill="white"/></svg><strong className="absolute inset-x-0 bottom-[8%] text-center">{value}</strong></div>;
  if (model === 'compass') return <div className="relative min-h-0 flex-1 text-white"><svg viewBox="0 0 100 100" className="absolute inset-0 h-full w-full" aria-hidden="true"><circle cx="50" cy="50" r="44" fill="rgba(2,6,23,.82)" stroke="rgba(255,255,255,.28)"/>{Array.from({ length: 24 }, (_, i) => { const outer = gaugePoint(i * 15 - 90, 39); const inner = gaugePoint(i * 15 - 90, i % 3 ? 35 : 32); return <line key={i} x1={inner.x} y1={inner.y} x2={outer.x} y2={outer.y} stroke="white" strokeOpacity=".7" />; })}<g transform={`rotate(${number % 360} 50 50)`}><path d="M50 14L46.5 50 50 46 53.5 50Z" fill="#f43f5e"/><path d="M50 86L46.5 50 50 54 53.5 50Z" fill="#f8fafc"/></g><circle cx="50" cy="50" r="3" fill="white"/><text x="50" y="25" textAnchor="middle" fill="white" fontSize="9">N</text></svg><strong className="absolute inset-x-0 bottom-[5%] text-center">{value}°</strong></div>;
  const circumference = 2 * Math.PI * 38;
  if (model === 'radial') return <div className="relative min-h-0 flex-1 text-white"><svg viewBox="0 0 100 100" className="absolute inset-0 h-full w-full" aria-hidden="true"><circle cx="50" cy="50" r="43" fill="rgba(2,6,23,.8)"/><circle cx="50" cy="50" r="38" fill="none" stroke="rgba(255,255,255,.18)" strokeWidth="6"/><circle cx="50" cy="50" r="38" fill="none" stroke={color} strokeWidth="6" strokeLinecap="round" strokeDasharray={circumference} strokeDashoffset={circumference * (1 - ratio)} transform="rotate(-90 50 50)" className="transition-[stroke-dashoffset] duration-150"/></svg><strong className="absolute inset-x-0 top-[39%] text-center">{value}</strong></div>;
  if (model === 'arc') return <div className="relative min-h-0 flex-1 text-white"><svg viewBox="0 0 100 100" className="absolute inset-0 h-full w-full" aria-hidden="true"><path d={arc(-225, 45, 38)} fill="none" stroke="rgba(255,255,255,.18)" strokeWidth="8" strokeLinecap="round"/><path d={arc(-225, -225 + ratio * 270, 38)} fill="none" stroke={color} strokeWidth="8" strokeLinecap="round" className="transition-all duration-150"/></svg><strong className="absolute inset-x-0 top-[55%] text-center">{value}</strong></div>;
  if (dial) return <div className="relative min-h-0 flex-1 text-white"><svg viewBox="0 0 100 100" className="absolute inset-0 h-full w-full" aria-hidden="true"><circle cx="50" cy="50" r="44" fill="rgba(2,6,23,.82)" stroke="rgba(255,255,255,.25)"/>{model === 'asi' && <><path d={arc(-225, -130.5, 38)} fill="none" stroke="#22c55e" strokeWidth="7"/><path d={arc(-130.5, -36, 38)} fill="none" stroke="#facc15" strokeWidth="7"/><path d={arc(-36, 45, 38)} fill="none" stroke="#ef4444" strokeWidth="7"/></>}{Array.from({ length: 11 }, (_, i) => { const a = -225 + i * 27; const outer = gaugePoint(a, 40); const inner = gaugePoint(a, i % 2 ? 37 : 34); const label = gaugePoint(a, 27); return <g key={i}><line x1={inner.x} y1={inner.y} x2={outer.x} y2={outer.y} stroke="white" strokeOpacity=".75"/><text x={label.x} y={label.y + 1.6} textAnchor="middle" fill="rgba(255,255,255,.8)" fontSize="5">{Math.round(maximum * i / 10)}</text></g>; })}<line x1="50" y1="50" x2={point.x} y2={point.y} stroke="white" strokeWidth="2.5" strokeLinecap="round" className="transition-all duration-150"/><circle cx="50" cy="50" r="3" fill="white"/></svg><strong className="absolute inset-x-0 bottom-[12%] text-center">{value}</strong></div>;
  return <strong>{value}</strong>;
}

interface DragState { id: string; pointerId: number; mode: 'move' | 'resize'; startX: number; startY: number; x: number; y: number; width: number; height: number; canvasWidth: number; canvasHeight: number }

export function YoutubeOverlayPreview({ url, videoSrc, points, offsetSeconds, layout, editable = false, showOverlay = true, selectedWidgetId, onWidgetSelect, onLayoutChange, onTelemetryValues }: {
  url?: string;
  videoSrc?: string;
  points: TelemetryPoint[];
  offsetSeconds: number;
  layout: OverlayWidget[];
  editable?: boolean;
  showOverlay?: boolean;
  selectedWidgetId?: string;
  onWidgetSelect?: (widgetId: string) => void;
  onLayoutChange?: (layout: OverlayWidget[]) => void;
  onTelemetryValues?: (values: Record<string, number | string>, videoSeconds: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const localVideo = useRef<HTMLVideoElement>(null);
  const player = useRef<Player | null>(null);
  const drag = useRef<DragState | null>(null);
  const [videoSeconds, setVideoSeconds] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const id = url ? videoId(url) : null;
  useEffect(() => {
    let active = true;
    if (!host.current || !id) return;
    void youtubeApi().then(YT => {
      if (!active || !host.current) return;
      player.current = new YT.Player(host.current, { videoId: id, width: '100%', height: '100%', playerVars: { rel: 0, modestbranding: 1, controls: 0, fs: 0, disablekb: 1 }, events: { onReady: () => { if (player.current) { setVideoSeconds(player.current.getCurrentTime()); setVideoDuration(player.current.getDuration()); } } } });
    }).catch(() => undefined);
    const timer = window.setInterval(() => {
      if (!player.current) return;
      setVideoSeconds(player.current.getCurrentTime());
      setVideoDuration(player.current.getDuration());
      setIsPlaying(player.current.getPlayerState() === 1);
    }, 250);
    return () => { active = false; window.clearInterval(timer); player.current?.destroy(); player.current = null; };
  }, [id]);

  const values = useMemo(() => interpolateValues(points, videoSeconds, offsetSeconds), [points, videoSeconds, offsetSeconds]);
  useEffect(() => onTelemetryValues?.(values, videoSeconds), [onTelemetryValues, values, videoSeconds]);
  useEffect(() => {
    const handleFullscreenChange = () => setIsFullscreen(document.fullscreenElement === preview.current);
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);
  const toggleFullscreen = () => {
    if (document.fullscreenElement === preview.current) void document.exitFullscreen();
    else if (preview.current?.requestFullscreen) void preview.current.requestFullscreen();
  };
  const togglePlayback = () => {
    if (player.current?.getPlayerState() === 1) player.current.pauseVideo();
    else player.current?.playVideo();
  };
  const seekTo = (seconds: number) => {
    const clamped = Math.max(0, Math.min(videoDuration, seconds));
    setVideoSeconds(clamped);
    player.current?.seekTo(clamped, true);
  };
  const updatePosition = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const dx = ((event.clientX - active.startX) / active.canvasWidth) * 1920;
    const dy = ((event.clientY - active.startY) / active.canvasHeight) * 1080;
    onLayoutChange?.(layout.map(widget => {
      if (widget.id !== active.id) return widget;
      if (active.mode === 'resize') return { ...widget, width: Math.round(Math.max(80, Math.min(900, active.width + dx))), height: Math.round(Math.max(40, Math.min(360, active.height + dy))) };
      return { ...widget, x: Math.round(Math.max(0, Math.min(1920 - (widget.width ?? active.width), active.x + dx))), y: Math.round(Math.max(0, Math.min(1080 - (widget.height ?? active.height), active.y + dy))) };
    }));
  };
  const stopDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (drag.current?.pointerId === event.pointerId) drag.current = null;
  };
  if (!id && !videoSrc) return <div className="video-empty"><b>URL YouTube invalide</b><span>Colle le lien complet d’une vidéo publique, non répertoriée ou accessible avec tes cookies.</span></div>;
  return <div ref={preview} className={`youtube-overlay-preview ${editable ? 'layout-editing' : ''}`} style={isFullscreen ? { position: 'fixed', zIndex: 10000, inset: 0, width: '100vw', height: '100dvh', maxWidth: 'none', maxHeight: 'none', aspectRatio: 'auto', display: 'grid', placeItems: 'center', overflow: 'visible', background: '#050606' } : { maxWidth: 'min(100%, 764.44px)', maxHeight: 'none', marginInline: 'auto' }}>
    <div className="youtube-overlay-stage absolute inset-0" style={{ ...(isFullscreen ? { position: 'relative', inset: 'auto', width: 'min(100vw, 177.7778dvh)', height: 'min(100dvh, 56.25vw)' } : {}), containerType: 'inline-size' }}>
    {id ? <div ref={host} className="youtube-iframe-host pointer-events-none" /> : <video ref={localVideo} className="youtube-local-video absolute inset-0 h-full w-full object-contain" controls controlsList="nofullscreen" preload="metadata" src={videoSrc} onTimeUpdate={event => setVideoSeconds(event.currentTarget.currentTime)} onSeeked={event => setVideoSeconds(event.currentTarget.currentTime)} />}
    {(showOverlay || editable) && layout.filter(widget => widget.visible).map(widget => {
      const metric = OVERLAY_METRICS.find(item => item.id === widget.metric);
      const rawValue = metricValue(values, widget.metric, widget.show_unit !== false);
      const boxWidth = widget.width ?? Math.max(180, widget.size * 3.2);
      const boxHeight = widget.height ?? widget.size + 42;
      const x = Math.max(0, Math.min(1920 - boxWidth, widget.x));
      const y = Math.max(0, Math.min(1080 - boxHeight, widget.y));
      return <div key={widget.id} className={`dynamic-karting-widget ${widget.background === false ? 'transparent-widget' : ''}`} onClick={editable ? () => onWidgetSelect?.(widget.id) : undefined} style={{ left: `${x / 19.2}%`, top: `${y / 10.8}%`, width: `${boxWidth / 19.2}%`, height: `${boxHeight / 10.8}%`, fontSize: `clamp(11px, ${widget.size / 19.2}cqw, ${widget.size}px)`, color: widget.color, textAlign: widget.text_align ?? 'left', borderColor: widget.background === false ? 'transparent' : `${widget.color}66`, pointerEvents: editable ? 'auto' : 'none', outline: editable ? selectedWidgetId === widget.id ? '2px solid #38bdf8' : '1px dashed #d8ff69a8' : undefined }}>
        {widget.show_label !== false && <span>{widget.name || metric?.label || widget.metric}</span>}
        <TelemetryInstrument metricId={widget.metric} variant={widget.variant} value={rawValue} color={widget.color} />
        {editable && <>
          <button type="button" className="widget-drag-handle" aria-label={`Déplacer ${metric?.label ?? widget.metric}`} onPointerDown={event => {
            const bounds = event.currentTarget.closest('.youtube-overlay-stage')?.getBoundingClientRect();
            if (!bounds) return;
            drag.current = { id: widget.id, mode: 'move', pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, x: widget.x, y: widget.y, width: boxWidth, height: boxHeight, canvasWidth: bounds.width, canvasHeight: bounds.height };
            event.currentTarget.setPointerCapture(event.pointerId);
          }} onPointerMove={updatePosition} onPointerUp={stopDrag} onPointerCancel={stopDrag}>⠿</button>
          <button type="button" className="widget-resize-handle" aria-label={`Redimensionner ${metric?.label ?? widget.metric}`} onPointerDown={event => {
            const bounds = event.currentTarget.closest('.youtube-overlay-stage')?.getBoundingClientRect();
            if (!bounds) return;
            drag.current = { id: widget.id, mode: 'resize', pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, x: widget.x, y: widget.y, width: boxWidth, height: boxHeight, canvasWidth: bounds.width, canvasHeight: bounds.height };
            event.currentTarget.setPointerCapture(event.pointerId);
          }} onPointerMove={updatePosition} onPointerUp={stopDrag} onPointerCancel={stopDrag}>↘</button>
        </>}
      </div>;
    })}
    </div>
    {id && <div className="absolute bottom-3 left-3 z-10 flex max-w-[calc(100%-5rem)] items-center gap-3 rounded-lg border border-white/20 bg-black/75 px-3 py-2 text-xs text-white shadow-lg" onPointerDown={event => event.stopPropagation()}>
      <button type="button" className="min-w-12 rounded px-1 py-1 font-semibold hover:bg-white/15" onClick={togglePlayback} aria-label={isPlaying ? 'Mettre en pause' : 'Lire la vidéo'}>{isPlaying ? 'Ⅱ Pause' : '▶ Lecture'}</button>
      <input className="w-[min(34vw,420px)] accent-[#c8f05a]" type="range" min="0" max="1000" value={videoDuration ? Math.round(videoSeconds / videoDuration * 1000) : 0} onChange={event => seekTo(videoDuration * Number(event.target.value) / 1000)} aria-label="Position de la vidéo" />
      <span className="whitespace-nowrap font-mono tabular-nums">{Math.floor(videoSeconds / 60)}:{String(Math.floor(videoSeconds % 60)).padStart(2, '0')} / {Math.floor(videoDuration / 60)}:{String(Math.floor(videoDuration % 60)).padStart(2, '0')}</span>
    </div>}
    <button type="button" className="absolute bottom-3 right-3 z-10 grid h-9 w-9 place-items-center rounded-md bg-black/70 text-lg text-white shadow hover:bg-black/90" onClick={toggleFullscreen} aria-label={isFullscreen ? 'Quitter le plein écran' : 'Plein écran'} title={isFullscreen ? 'Quitter le plein écran' : 'Plein écran'}>{isFullscreen ? '⤢' : '⛶'}</button>
  </div>;
}
