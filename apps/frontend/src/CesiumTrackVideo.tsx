import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BoundingSphere,
  Cartesian2,
  Cartesian3,
  Color,
  ConstantPositionProperty,
  Entity,
  ImageryLayer,
  Ion,
  Matrix4,
  Math as CesiumMath,
  PolylineGlowMaterialProperty,
  Terrain,
  UrlTemplateImageryProvider,
  Viewer,
} from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import type { TelemetryPoint } from './api';

type GpsPoint = TelemetryPoint & { latitude: number; longitude: number };

export function CesiumTrackVideo({ points, defaultDuration, error, loading }: { points: TelemetryPoint[]; defaultDuration: number | null; error?: string; loading?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const kartRef = useRef<Entity | null>(null);
  const kartPositionRef = useRef<ConstantPositionProperty | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const rafRef = useRef<number | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const [duration, setDuration] = useState(String(Math.min(180, Math.max(15, defaultDuration || 60))));
  const [recording, setRecording] = useState(false);
  const [message, setMessage] = useState('');
  const [viewerError, setViewerError] = useState('');
  const [videoUrl, setVideoUrl] = useState<string | null>(null);

  const gps = useMemo(() => points.filter((point): point is GpsPoint =>
    Number.isFinite(point.latitude) && Number.isFinite(point.longitude)
      && Math.abs(point.latitude!) <= 90 && Math.abs(point.longitude!) <= 180,
  ), [points]);

  useEffect(() => {
    if (!host.current || !gps.length) return;
    const ionToken = import.meta.env.VITE_CESIUM_ION_TOKEN?.trim();
    if (!ionToken) {
      setViewerError('Le jeton Cesium Ion est manquant pour charger le fond cartographique.');
      return;
    }

    Ion.defaultAccessToken = ionToken;
    let viewer: Viewer;
    try {
      viewer = new Viewer(host.current, {
        animation: false,
        baseLayerPicker: false,
        baseLayer: new ImageryLayer(new UrlTemplateImageryProvider({
          url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
          credit: 'Esri, Maxar, Earthstar Geographics, and the GIS User Community',
        })),
        fullscreenButton: false,
        geocoder: false,
        homeButton: false,
        infoBox: false,
        navigationHelpButton: false,
        sceneModePicker: false,
        selectionIndicator: false,
        timeline: false,
        vrButton: false,
        shouldAnimate: false,
        terrain: Terrain.fromWorldTerrain(),
      });
      setViewerError('');
    } catch (error) {
      setViewerError(error instanceof Error ? error.message : String(error));
      return;
    }
    viewer.scene.globe.baseColor = Color.fromCssColorString('#1b211a');
    viewer.scene.globe.depthTestAgainstTerrain = false;
    viewer.scene.backgroundColor = Color.fromCssColorString('#10140f');
    viewer.scene.screenSpaceCameraController.enableRotate = false;
    viewer.scene.screenSpaceCameraController.enableTranslate = false;
    viewer.scene.screenSpaceCameraController.enableZoom = false;
    viewer.scene.screenSpaceCameraController.enableTilt = false;
    viewer.scene.screenSpaceCameraController.enableLook = false;

    const positions = gps.map(point => Cartesian3.fromDegrees(point.longitude, point.latitude, (point.elevation ?? 0) + 2));
    viewer.entities.add({
      polyline: {
        positions,
        width: 7,
        clampToGround: true,
        material: new PolylineGlowMaterialProperty({ glowPower: 0.18, color: Color.fromCssColorString('#c8f05a') }),
      },
    });
    const kartPosition = new ConstantPositionProperty(positions[0]);
    const kart = viewer.entities.add({
      position: kartPosition,
      point: { pixelSize: 13, color: Color.fromCssColorString('#f7f8ec'), outlineColor: Color.fromCssColorString('#c8f05a'), outlineWidth: 4, disableDepthTestDistance: Number.POSITIVE_INFINITY },
    });
    kartRef.current = kart;
    kartPositionRef.current = kartPosition;

    const center = Cartesian3.fromDegrees(
      (Math.min(...gps.map(point => point.longitude)) + Math.max(...gps.map(point => point.longitude))) / 2,
      (Math.min(...gps.map(point => point.latitude)) + Math.max(...gps.map(point => point.latitude))) / 2,
      0,
    );
    viewer.entities.add({
      position: center,
      label: {
        text: '© Esri, Maxar, Earthstar Geographics',
        font: '12px sans-serif',
        fillColor: Color.WHITE,
        showBackground: true,
        backgroundColor: Color.fromCssColorString('#11140fee'),
        pixelOffset: new Cartesian2(0, 170),
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
    const bounds = Cartesian3.fromDegreesArray(gps.flatMap(point => [point.longitude, point.latitude]));
    // Frame the actual track with a compact margin so the circuit fills the export.
    const trackBounds = BoundingSphere.fromPoints(bounds);
    viewer.camera.viewBoundingSphere(trackBounds, {
      heading: 0,
      pitch: CesiumMath.toRadians(-58),
      range: Math.max(260, trackBounds.radius * 1.9),
    });
    viewer.camera.lookAtTransform(Matrix4.IDENTITY);
    viewerRef.current = viewer;
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      recorderRef.current?.state !== 'inactive' && recorderRef.current?.stop();
      viewer.destroy();
      viewerRef.current = null;
      kartRef.current = null;
      kartPositionRef.current = null;
    };
  }, [gps]);

  useEffect(() => () => { if (videoUrl) URL.revokeObjectURL(videoUrl); }, [videoUrl]);

  function startExport() {
    const viewer = viewerRef.current;
    const kart = kartRef.current;
    const kartPosition = kartPositionRef.current;
    const canvas = viewer?.canvas;
    const seconds = Number(duration);
    if (!viewer || !kart || !kartPosition || !canvas || gps.length < 2) return;
    if (!Number.isFinite(seconds) || seconds < 5 || seconds > 600) {
      setMessage('Choisis une durée entre 5 secondes et 10 minutes.');
      return;
    }
    if (!canvas.captureStream || typeof MediaRecorder === 'undefined') {
      setMessage('L’enregistrement vidéo n’est pas pris en charge par ce navigateur.');
      return;
    }
    const stream = canvas.captureStream(30);
    const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find(type => MediaRecorder.isTypeSupported(type));
    if (!mimeType) {
      setMessage('Aucun format vidéo WebM compatible n’est disponible.');
      return;
    }
    setVideoUrl(current => { if (current) URL.revokeObjectURL(current); return null; });
    setMessage('');
    chunksRef.current = [];
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8_000_000 });
    recorderRef.current = recorder;
    recorder.ondataavailable = event => { if (event.data.size) chunksRef.current.push(event.data); };
    recorder.onstop = () => {
      stream.getTracks().forEach(track => track.stop());
      const blob = new Blob(chunksRef.current, { type: mimeType });
      setVideoUrl(URL.createObjectURL(blob));
      setRecording(false);
    };
    recorder.start(250);
    setRecording(true);
    const parsedTimes = gps.map(point => point.timestamp ? Date.parse(point.timestamp) : Number.NaN);
    const hasValidTimeline = parsedTimes.every(Number.isFinite)
      && parsedTimes.every((time, index) => index === 0 || time >= parsedTimes[index - 1]);
    const times = hasValidTimeline ? parsedTimes : gps.map((_, index) => index);
    const first = times[0];
    const span = Math.max(1, times[times.length - 1] - first);
    const startedAt = performance.now();
    const animate = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / (seconds * 1000));
      const target = first + span * progress;
      let nextIndex = 0;
      while (nextIndex < times.length - 2 && times[nextIndex + 1] < target) nextIndex++;
      const denominator = Math.max(1, times[nextIndex + 1] - times[nextIndex]);
      const portion = CesiumMath.clamp((target - times[nextIndex]) / denominator, 0, 1);
      const a = gps[nextIndex];
      const b = gps[nextIndex + 1];
      const elevationA = a.elevation ?? 0;
      const elevationB = b.elevation ?? elevationA;
      kartPosition.setValue(Cartesian3.fromDegrees(
        a.longitude + (b.longitude - a.longitude) * portion,
        a.latitude + (b.latitude - a.latitude) * portion,
        elevationA + (elevationB - elevationA) * portion + 2,
      ));
      viewer.scene.requestRender();
      if (progress >= 1) {
        recorder.stop();
        return;
      }
      rafRef.current = requestAnimationFrame(animate);
    };
    rafRef.current = requestAnimationFrame(animate);
  }

  return <section className="overflow-hidden rounded-xl border border-[#2a2e29] bg-[#141612]" aria-label="Générer une vidéo du circuit avec Cesium">
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#292d27] px-4 py-3">
      <div><p className="m-0 text-[9px] font-medium tracking-[.14em] text-[#c8f05a]">CESIUM · TRACÉ GPS MYCHRON</p><p className="mb-0 mt-1 text-[11px] text-[#9da297]">Vue rapprochée du circuit, animée selon le temps du run.</p></div>
      <span className="rounded-full border border-[#3e4930] bg-[#252b1f] px-2.5 py-1 text-[9px] text-[#c8f05a]">{gps.length} points GPS</span>
    </div>
    {gps.length >= 2 ? <>
      <div className="relative h-[min(56vw,440px)] min-h-[260px] w-full bg-[#10140f]">
        <div ref={host} className="h-full w-full" />
        {viewerError && <div className="absolute inset-0 grid place-items-center bg-[#10140f] px-6 text-center text-[11px] text-[#e79b8f]">{viewerError}</div>}
      </div>
      <div className="flex flex-wrap items-end gap-3 border-t border-[#292d27] p-3">
        <label className="flex flex-col gap-1 text-[8px] tracking-[.08em] text-[#92998b]">DURÉE DE LA VIDÉO (S)
          <input className="w-28 rounded-md border border-[#343a32] bg-[#111310] px-2 py-2 text-[11px] text-[#e8ecdf] outline-none focus:border-[#8ea849]" type="number" min="5" max="600" value={duration} disabled={recording} onChange={event => setDuration(event.target.value)} />
        </label>
        <button className="rounded-md border border-[#4c5d31] bg-[#c8f05a] px-3 py-2 text-[10px] font-semibold text-[#14180e] transition hover:bg-[#d9ff74] disabled:cursor-not-allowed disabled:opacity-50" onClick={startExport} disabled={recording}>
          {recording ? 'Génération en cours…' : 'Générer la vidéo Cesium'}
        </button>
        {recording && <span className="text-[10px] text-[#b8c2ad]">Lecture du tracé MyChron…</span>}
        {videoUrl && <a className="rounded-md border border-[#343a32] px-3 py-2 text-[10px] text-[#e8ecdf] hover:border-[#8ea849]" href={videoUrl} download="karting-cesium.webm">Télécharger la vidéo WebM</a>}
        {message && <span className="basis-full text-[10px] text-[#e79b8f]" role="status">{message}</span>}
      </div>
    </> : <div className="grid min-h-48 place-items-center px-6 py-10 text-center text-[11px] text-[#9da297]">{loading ? 'Lecture des points GPS MyChron…' : error || (gps.length ? 'Le CSV MyChron ne contient pas assez de coordonnées GPS valides.' : 'Associe un CSV MyChron contenant des coordonnées GPS pour afficher le circuit.')}</div>}
    <p className="m-0 border-t border-[#292d27] px-3 py-2 text-[9px] text-[#788071]">Imagerie © Esri, Maxar, Earthstar Geographics · terrain Cesium Ion</p>
  </section>;
}
