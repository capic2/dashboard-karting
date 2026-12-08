import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type { OverlayWidget, TelemetryPoint } from './api';

type Player = { destroy: () => void; getCurrentTime: () => number; getPlayerState: () => number };
type YoutubeApi = { Player: new (element: HTMLElement, options: Record<string, unknown>) => Player };
let apiPromise: Promise<YoutubeApi> | null = null;

export const DEFAULT_OVERLAY_LAYOUT: OverlayWidget[] = [
  { id: 'speed', metric: 'speed', x: 90, y: 845, size: 60, color: '#ffffff', visible: true },
  { id: 'rpm', metric: 'rpm', x: 350, y: 865, size: 42, color: '#d8ff69', visible: true },
  { id: 'gear', metric: 'gear', x: 520, y: 865, size: 42, color: '#ffffff', visible: true },
  { id: 'lap', metric: 'lap', x: 1510, y: 80, size: 36, color: '#ffffff', visible: true },
  { id: 'lap-time', metric: 'lap_time', x: 1510, y: 130, size: 34, color: '#d8ff69', visible: true },
];

export const OVERLAY_METRICS = [
  { id: 'speed', label: 'Vitesse', keys: ['speed', 'gps speed'], factor: 3.6, unit: 'km/h' },
  { id: 'rpm', label: 'Régime moteur', keys: ['cad', 'cadence', 'rpm', 'engine rpm', 'engine speed'], factor: 1, unit: 'tr/min' },
  { id: 'gear', label: 'Rapport', keys: ['calculated gear', 'gear'], factor: 1, unit: '' },
  { id: 'lap', label: 'Tour', keys: ['lap', 'lap number', 'lap_num'], factor: 1, unit: '' },
  { id: 'lap_time', label: 'Temps au tour', keys: ['laptime str', 'lap time', 'laptime'], factor: 1, unit: '' },
  { id: 'engine_temp', label: 'Température moteur', keys: ['atemp', 'temp', 'engine temp', 'temperature'], factor: 1, unit: '°C' },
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

function metricValue(values: Record<string, number | string>, metricId: string): string {
  const metric = OVERLAY_METRICS.find(item => item.id === metricId);
  if (!metric) return '—';
  const metricKeys = new Set<string>(metric.keys);
  const key = Object.keys(values).find(name => metricKeys.has(name.toLowerCase().replaceAll('_', ' ')) && values[name] !== '');
  if (!key) return '—';
  const raw = values[key];
  const value = typeof raw === 'number' ? (raw * metric.factor).toLocaleString('fr-FR', { maximumFractionDigits: 0 }) : String(raw);
  return metric.unit ? `${value} ${metric.unit}` : value;
}

interface DragState { id: string; pointerId: number; startX: number; startY: number; x: number; y: number; width: number; height: number }

export function YoutubeOverlayPreview({ url, points, offsetSeconds, layout, editable = false, onLayoutChange }: {
  url: string;
  points: TelemetryPoint[];
  offsetSeconds: number;
  layout: OverlayWidget[];
  editable?: boolean;
  onLayoutChange?: (layout: OverlayWidget[]) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<Player | null>(null);
  const drag = useRef<DragState | null>(null);
  const [videoSeconds, setVideoSeconds] = useState(0);
  const id = videoId(url);
  useEffect(() => {
    let active = true;
    if (!host.current || !id) return;
    void youtubeApi().then(YT => {
      if (!active || !host.current) return;
      player.current = new YT.Player(host.current, { videoId: id, width: '100%', height: '100%', playerVars: { rel: 0, modestbranding: 1 }, events: { onReady: () => { if (player.current) setVideoSeconds(player.current.getCurrentTime()); } } });
    }).catch(() => undefined);
    const timer = window.setInterval(() => { if (player.current) setVideoSeconds(player.current.getCurrentTime()); }, 100);
    return () => { active = false; window.clearInterval(timer); player.current?.destroy(); player.current = null; };
  }, [id]);

  const values = useMemo(() => interpolateValues(points, videoSeconds, offsetSeconds), [points, videoSeconds, offsetSeconds]);
  const updatePosition = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const x = Math.max(0, Math.min(1840, active.x + ((event.clientX - active.startX) / active.width) * 1920));
    const y = Math.max(0, Math.min(1010, active.y + ((event.clientY - active.startY) / active.height) * 1080));
    onLayoutChange?.(layout.map(widget => widget.id === active.id ? { ...widget, x: Math.round(x), y: Math.round(y) } : widget));
  };
  const stopDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (drag.current?.pointerId === event.pointerId) drag.current = null;
  };
  if (!id) return <div className="video-empty"><b>URL YouTube invalide</b><span>Colle le lien complet d’une vidéo publique, non répertoriée ou accessible avec tes cookies.</span></div>;
  return <div className={`youtube-overlay-preview ${editable ? 'layout-editing' : ''}`}>
    <div ref={host} className="youtube-iframe-host" />
    {layout.filter(widget => widget.visible).map(widget => <div key={widget.id} className="dynamic-karting-widget" style={{ left: `${widget.x / 19.2}%`, top: `${widget.y / 10.8}%`, fontSize: `clamp(12px, ${widget.size / 19.2}cqw, ${widget.size}px)`, color: widget.color }}>
      <span>{OVERLAY_METRICS.find(metric => metric.id === widget.metric)?.label ?? widget.metric}</span>
      <strong>{metricValue(values, widget.metric)}</strong>
      {editable && <button type="button" className="widget-drag-handle" aria-label={`Déplacer ${widget.metric}`} onPointerDown={event => {
        const bounds = event.currentTarget.closest('.youtube-overlay-preview')?.getBoundingClientRect();
        if (!bounds) return;
        drag.current = { id: widget.id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, x: widget.x, y: widget.y, width: bounds.width, height: bounds.height };
        event.currentTarget.setPointerCapture(event.pointerId);
      }} onPointerMove={updatePosition} onPointerUp={stopDrag} onPointerCancel={stopDrag}>⠿</button>}
    </div>)}
  </div>;
}
