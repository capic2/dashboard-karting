import { useEffect, useMemo, useRef, useState } from 'react';
import type { TelemetryPoint } from './api';

type Player = { destroy: () => void; getCurrentTime: () => number; getPlayerState: () => number };
type YoutubeApi = { Player: new (element: HTMLElement, options: Record<string, unknown>) => Player };
let apiPromise: Promise<YoutubeApi> | null = null;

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

function valueFor(values: Record<string, number | string>, aliases: string[], label: string, factor = 1, unit = ''): string | null {
  const entry = Object.entries(values).find(([key, value]) => aliases.includes(key) && value !== '');
  if (!entry) return null;
  const raw = typeof entry[1] === 'number' ? entry[1] * factor : entry[1];
  const value = typeof raw === 'number' ? Math.round(raw).toLocaleString('fr-FR') : raw;
  return `${label}: ${value}${unit ? ` ${unit}` : ''}`;
}

export function YoutubeOverlayPreview({ url, points, offsetSeconds, layoutName }: { url: string; points: TelemetryPoint[]; offsetSeconds: number; layoutName: string }) {
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<Player | null>(null);
  const [videoSeconds, setVideoSeconds] = useState(0);
  const id = videoId(url);
  useEffect(() => {
    let active = true;
    if (!host.current || !id) return;
    void youtubeApi().then(YT => {
      if (!active || !host.current) return;
      player.current = new YT.Player(host.current, { videoId: id, width: '100%', height: '100%', playerVars: { rel: 0, modestbranding: 1 }, events: { onReady: () => { /* first frame is ready */ } } });
    }).catch(() => undefined);
    const timer = window.setInterval(() => { if (player.current) setVideoSeconds(player.current.getCurrentTime()); }, 250);
    return () => { active = false; window.clearInterval(timer); player.current?.destroy(); player.current = null; };
  }, [id]);

  const values = useMemo(() => {
    if (!points.length) return {};
    const first = points.find(point => point.timestamp)?.timestamp;
    const firstMs = first ? Date.parse(first) : NaN;
    if (!Number.isFinite(firstMs)) return points[0].values;
    const target = firstMs + (videoSeconds - offsetSeconds) * 1000;
    const last = [...points].reverse().find(point => point.timestamp)?.timestamp;
    const lastMs = last ? Date.parse(last) : firstMs;
    if (target < firstMs || target > lastMs) return {};
    let closest = points[0]; let distance = Number.POSITIVE_INFINITY;
    for (const point of points) {
      if (!point.timestamp) continue;
      const delta = Math.abs(Date.parse(point.timestamp) - target);
      if (delta < distance) { distance = delta; closest = point; }
      if (Date.parse(point.timestamp) > target) break;
    }
    return closest.values;
  }, [points, videoSeconds, offsetSeconds]);

  if (!id) return <div className="video-empty"><b>URL YouTube invalide</b><span>Colle le lien complet d’une vidéo publique ou non répertoriée.</span></div>;
  const metrics = [
    valueFor(values, ['speed'], 'Vitesse', 3.6, 'km/h'),
    valueFor(values, ['cad'], 'RPM'),
    valueFor(values, ['calculated gear'], 'Rapport'),
    valueFor(values, ['lap'], 'Tour'),
    valueFor(values, ['laptime str'], 'Tour en cours'),
  ].filter((value): value is string => Boolean(value));
  return <div className="youtube-overlay-preview">
    <div ref={host} className="youtube-iframe-host" />
    <div className={`dynamic-karting-overlay ${layoutName.includes('compact') ? 'compact' : ''}`} aria-live="off">
      <div className="dynamic-overlay-label">MYCHRON · {layoutName.replaceAll('_', ' ')}</div>
      {metrics.length ? metrics.map(metric => <strong key={metric}>{metric}</strong>) : <span>En attente des données télémétriques</span>}
    </div>
  </div>;
}
