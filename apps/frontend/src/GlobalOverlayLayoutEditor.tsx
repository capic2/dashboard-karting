import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, Copy, Download, Expand, Eye, EyeOff, FileUp, Gauge,
  Minus, Plus, RotateCcw, Save, Trash2, Undo2, X,
} from 'lucide-react';
import type { KartingSession, OverlayWidget, TelemetryPoint } from './api';
import { DEFAULT_OVERLAY_LAYOUT, OVERLAY_METRICS, YoutubeOverlayPreview } from './YoutubeOverlayPreview';

type Props = {
  layout: OverlayWidget[];
  onLayoutChange: (layout: OverlayWidget[]) => void;
  mainVideoSource: NonNullable<KartingSession['main_video_source']>;
  onMainVideoSourceChange: (source: NonNullable<KartingSession['main_video_source']>) => void;
  selected: KartingSession | null;
  youtubeUrl: string;
  telemetryPoints: TelemetryPoint[];
  offsetSeconds: number;
  onTelemetryValues: (values: Record<string, number | string>) => void;
  saving: boolean;
  onSave: () => void;
  onBack: () => void;
};

const variants: NonNullable<OverlayWidget['variant']>[] = ['value', 'speedometer', 'arc', 'radial', 'digital', 'compass', 'bar', 'chart', 'asi'];

export function GlobalOverlayLayoutEditor({ layout, onLayoutChange, mainVideoSource, onMainVideoSourceChange, selected, youtubeUrl, telemetryPoints, offsetSeconds, onTelemetryValues, saving, onSave, onBack }: Props) {
  const [selectedId, setSelectedId] = useState(layout[0]?.id ?? '');
  const [zoom, setZoom] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  const [newMetric, setNewMetric] = useState('');
  const [copied, setCopied] = useState<OverlayWidget | null>(null);
  const [notice, setNotice] = useState('');
  const history = useRef<OverlayWidget[][]>([]);
  const importRef = useRef<HTMLInputElement>(null);
  const selectedWidget = layout.find(widget => widget.id === selectedId) ?? layout[0];
  const localVideo = Boolean(selected?.video_url);
  const useLocal = mainVideoSource === 'session' || (mainVideoSource === 'auto' && localVideo);
  const useYoutube = mainVideoSource === 'youtube' || (mainVideoSource === 'auto' && !localVideo);
  const videoSrc = useLocal ? selected?.video_url ?? undefined : undefined;
  const videoUrl = useYoutube && !useLocal ? youtubeUrl : undefined;

  useEffect(() => {
    if (!layout.some(widget => widget.id === selectedId)) setSelectedId(layout[0]?.id ?? '');
  }, [layout, selectedId]);
  useEffect(() => {
    if (!fullscreen) return;
    const handleKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setFullscreen(false); };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [fullscreen]);

  const changeLayout = (next: OverlayWidget[]) => {
    if (next === layout) return;
    history.current.push(layout.map(widget => ({ ...widget })));
    onLayoutChange(next);
  };
  const updateWidget = (id: string, updates: Partial<OverlayWidget>) => changeLayout(layout.map(widget => widget.id === id ? { ...widget, ...updates } : widget));
  const undo = () => {
    const previous = history.current.pop();
    if (previous) onLayoutChange(previous);
  };
  const addMetric = (metric: string) => {
    const definition = OVERLAY_METRICS.find(item => item.id === metric);
    if (!definition || layout.some(widget => widget.metric === metric)) return;
    const next = [...layout, { id: `${metric}-${Date.now()}`, metric, x: 120, y: 120 + layout.length * 72, width: 280, height: 110, size: 40, color: '#ffffff', visible: true, show_label: true, show_unit: true, background: true, variant: metric === 'speed' ? 'speedometer' : metric === 'rpm' ? 'bar' : 'value' } satisfies OverlayWidget];
    changeLayout(next);
    setSelectedId(next[next.length - 1]?.id ?? '');
    setNewMetric('');
  };
  const duplicateSelected = () => {
    if (!selectedWidget) return;
    const copy = { ...selectedWidget, id: `${selectedWidget.metric}-${Date.now()}`, x: Math.min(1920 - (selectedWidget.width ?? 280), selectedWidget.x + 32), y: Math.min(1080 - (selectedWidget.height ?? 110), selectedWidget.y + 32) };
    changeLayout([...layout, copy]);
    setSelectedId(copy.id);
  };
  const pasteCopied = () => {
    if (!copied) return;
    const copy = { ...copied, id: `${copied.metric}-${Date.now()}`, x: Math.min(1920 - (copied.width ?? 280), copied.x + 32), y: Math.min(1080 - (copied.height ?? 110), copied.y + 32) };
    changeLayout([...layout, copy]);
    setSelectedId(copy.id);
  };
  const exportLayout = () => {
    const escapeXml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const widgets = layout.map(widget => `  <widget id="${escapeXml(widget.id)}" metric="${escapeXml(widget.metric)}" x="${widget.x}" y="${widget.y}" width="${widget.width ?? 280}" height="${widget.height ?? 110}" size="${widget.size}" color="${escapeXml(widget.color)}" visible="${widget.visible}" show_label="${widget.show_label !== false}" show_unit="${widget.show_unit !== false}" background="${widget.background !== false}" variant="${widget.variant ?? 'value'}" />`).join('\n');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<karting-overlay-layout version="1" main_video_source="${mainVideoSource}">\n${widgets}\n</karting-overlay-layout>`;
    const blob = new Blob([xml], { type: 'application/xml' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a'); link.href = url; link.download = 'telemetry-layout-default.xml'; link.click(); URL.revokeObjectURL(url);
  };
  const importLayout = async (file?: File) => {
    if (!file) return;
    try {
      const content = await file.text();
      let parsed: { overlay_layout?: OverlayWidget[]; layout?: OverlayWidget[]; main_video_source?: KartingSession['main_video_source'] };
      if (file.name.toLowerCase().endsWith('.json')) {
        parsed = JSON.parse(content) as typeof parsed;
      } else {
        const document = new DOMParser().parseFromString(content, 'application/xml');
        if (document.querySelector('parsererror') || document.documentElement.tagName !== 'karting-overlay-layout') throw new Error('Fichier XML de layout invalide');
        parsed = {
          main_video_source: document.documentElement.getAttribute('main_video_source') as KartingSession['main_video_source'],
          overlay_layout: Array.from(document.querySelectorAll('widget')).map(node => ({
            id: node.getAttribute('id') ?? '', metric: node.getAttribute('metric') ?? '',
            x: Number(node.getAttribute('x')), y: Number(node.getAttribute('y')),
            width: Number(node.getAttribute('width')), height: Number(node.getAttribute('height')),
            size: Number(node.getAttribute('size')), color: node.getAttribute('color') ?? '#ffffff',
            visible: node.getAttribute('visible') !== 'false', show_label: node.getAttribute('show_label') !== 'false',
            show_unit: node.getAttribute('show_unit') !== 'false', background: node.getAttribute('background') !== 'false',
            variant: node.getAttribute('variant') as OverlayWidget['variant'],
          })),
        };
      }
      const imported = parsed.overlay_layout ?? parsed.layout;
      if (!Array.isArray(imported) || !imported.length || imported.some(item => !item.id || !item.metric || !Number.isFinite(item.x) || !Number.isFinite(item.y))) throw new Error('Fichier de layout invalide');
      changeLayout(imported);
      if (parsed.main_video_source) onMainVideoSourceChange(parsed.main_video_source);
      setSelectedId(imported[0].id);
      setNotice('Layout importé');
    } catch (error) { setNotice((error as Error).message); }
  };
  const reset = () => { changeLayout(DEFAULT_OVERLAY_LAYOUT.map(widget => ({ ...widget }))); setSelectedId(DEFAULT_OVERLAY_LAYOUT[0]?.id ?? ''); };

  return <section className={`${fullscreen ? 'fixed inset-0 z-[100] overflow-y-auto bg-[#090a09] p-4 sm:p-6' : 'grid gap-5'}`}>
    <header className={`flex flex-wrap items-start justify-between gap-4 ${fullscreen ? 'sticky top-0 z-10 rounded-xl bg-[#090a09]/95 py-3 backdrop-blur' : ''}`}>
      <div>
        <button className="text-button mb-3" onClick={fullscreen ? () => setFullscreen(false) : onBack}><ArrowLeft size={14} /> Retour aux paramètres</button>
        <div className="flex items-start gap-3"><span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[#20261a] text-[#c2ed48]"><Gauge size={20} /></span><div><div className="eyebrow">CONFIGURATION · TÉLÉMÉTRIE</div><h1 className="m-0 mt-1 text-2xl font-bold text-[#e8ecdf]">Overlay dynamique</h1><p className="m-0 mt-1 max-w-2xl text-xs text-[#92988c]">Place et règle les instruments MyChron sur l’aperçu vidéo. Ce layout devient le défaut des sessions.</p></div></div>
      </div>
      <button className="primary" onClick={onSave} disabled={saving}>{saving ? 'Enregistrement…' : <><Save size={15} /> Enregistrer le layout global</>}</button>
    </header>

    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#343a32] bg-[#141612] p-3">
      <div className="flex flex-wrap items-center gap-2">
        <button className="secondary small" onClick={undo} disabled={!history.current.length}><Undo2 size={14} /> Annuler</button>
        <div className="flex items-center gap-1 rounded-lg border border-[#343a32] px-1"><button className="icon-button" aria-label="Réduire le zoom" onClick={() => setZoom(value => Math.max(.5, value - .25))} disabled={zoom <= .5}><Minus size={14} /></button><button className="text-button px-2" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button><button className="icon-button" aria-label="Augmenter le zoom" onClick={() => setZoom(value => Math.min(2, value + .25))} disabled={zoom >= 2}><Plus size={14} /></button></div>
        <button className="secondary small" onClick={() => selectedWidget && setCopied({ ...selectedWidget })} disabled={!selectedWidget}><Copy size={14} /> Copier</button>
        <button className="secondary small" onClick={pasteCopied} disabled={!copied}>Coller</button>
        <button className="secondary small" onClick={() => setFullscreen(value => !value)}>{fullscreen ? <X size={14} /> : <Expand size={14} />}{fullscreen ? 'Quitter le plein écran' : 'Plein écran'}</button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="secondary small cursor-pointer"><FileUp size={14} /> Importer<input ref={importRef} className="sr-only" type="file" accept=".xml,.json,application/xml,application/json" onChange={event => { void importLayout(event.target.files?.[0]); event.currentTarget.value = ''; }} /></label>
        <button className="secondary small" onClick={exportLayout}><Download size={14} /> Exporter</button>
        <button className="secondary small" onClick={reset}><RotateCcw size={14} /> Réinitialiser</button>
      </div>
    </div>
    {notice && <p role="status" className="m-0 text-xs text-[#b9da61]">{notice}</p>}

    <label className="grid max-w-md gap-1 text-xs text-[#92988c]"><span className="font-mono text-[9px] tracking-[.1em]">VIDÉO PRINCIPALE DU LAYOUT</span><select className="rounded-lg border border-[#343a32] bg-[#111310] px-3 py-2 text-[#e8ecdf]" value={mainVideoSource} onChange={event => onMainVideoSourceChange(event.target.value as NonNullable<KartingSession['main_video_source']>)}><option value="auto">Automatique · vidéo locale puis YouTube</option><option value="session">Vidéo embarquée du run</option><option value="youtube">Source YouTube du run</option></select></label>

    <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1fr)_19rem]">
      <section className="min-w-0 rounded-2xl border border-[#343a32] bg-[#090a09] p-3 shadow-xl">
        <div className="max-w-full overflow-auto"><div className="mx-auto min-w-0" style={{ width: `${zoom * 100}%` }}>
          {selected && (useLocal && videoSrc || useYoutube && videoUrl)
            ? <YoutubeOverlayPreview key={`global-${selected.id}-${mainVideoSource}-${videoSrc ?? videoUrl}`} videoSrc={videoSrc} url={videoUrl} points={telemetryPoints} offsetSeconds={offsetSeconds} layout={layout} editable showOverlay selectedWidgetId={selectedWidget?.id} onWidgetSelect={setSelectedId} onLayoutChange={onLayoutChange} onTelemetryValues={onTelemetryValues} />
            : <div className="grid aspect-video place-content-center gap-2 text-center text-[#92988c]"><Gauge className="mx-auto text-[#c2ed48]" size={32} /><b className="text-sm text-[#e8ecdf]">Aucune vidéo pour l’aperçu</b><span className="text-xs">Associe une vidéo à un run pour prévisualiser et déplacer les instruments.</span></div>}
        </div></div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#292d27] pt-3 font-mono text-[9px] text-[#92988c]"><span>{useLocal ? 'Vidéo embarquée du run' : 'Source YouTube'} · aperçu live</span><span>{telemetryPoints.length ? `${telemetryPoints.length.toLocaleString('fr-FR')} points MyChron` : 'Télémétrie indisponible'}</span></div>
      </section>

      <aside className="grid content-start gap-3 rounded-2xl border border-[#343a32] bg-[#141612] p-4">
        <details open className="group rounded-xl border border-[#343a32] p-3">
          <summary className="mb-2 flex cursor-pointer list-none items-center justify-between text-xs font-semibold text-[#e8ecdf]">Calques <span className="text-[#92988c]">{layout.length}</span></summary>
          <div className="grid max-h-64 gap-1 overflow-y-auto">{layout.map(widget => { const name = OVERLAY_METRICS.find(item => item.id === widget.metric)?.label ?? widget.metric; return <div key={widget.id} className={`flex items-center gap-1 rounded-lg border px-1 ${selectedWidget?.id === widget.id ? 'border-[#b9da61] bg-[#20261a]' : 'border-transparent'}`}>
            <button type="button" className="min-w-0 flex-1 truncate px-2 py-2 text-left text-xs text-[#e8ecdf]" aria-pressed={selectedWidget?.id === widget.id} onClick={() => setSelectedId(widget.id)}>{name}</button><button type="button" className="icon-button" title={widget.visible ? 'Masquer' : 'Afficher'} onClick={() => updateWidget(widget.id, { visible: !widget.visible })}>{widget.visible ? <Eye size={14} /> : <EyeOff size={14} />}</button>
          </div>; })}</div>
        </details>
        <div className="grid gap-2 rounded-xl border border-[#343a32] p-3"><label className="grid gap-1 text-[9px] font-mono tracking-wider text-[#92988c]"><span>AJOUTER UNE MESURE</span><select className="rounded-md border border-[#343a32] bg-[#111310] p-2 text-xs font-sans tracking-normal text-[#e8ecdf]" value={newMetric} onChange={event => addMetric(event.target.value)}><option value="">Sélectionner…</option>{OVERLAY_METRICS.filter(metric => !layout.some(widget => widget.metric === metric.id)).map(metric => <option key={metric.id} value={metric.id}>{metric.label}</option>)}</select></label></div>
        {selectedWidget && <div className="grid gap-3 rounded-xl border border-[#343a32] p-3">
          <div className="flex items-center justify-between"><b className="text-xs text-[#e8ecdf]">Propriétés</b><button className="secondary small" onClick={duplicateSelected}><Copy size={13} /> Dupliquer</button></div>
          <label className="grid gap-1 text-[9px] font-mono tracking-wider text-[#92988c]"><span>MESURE</span><select className="rounded-md border border-[#343a32] bg-[#111310] p-2 text-xs font-sans tracking-normal text-[#e8ecdf]" value={selectedWidget.metric} onChange={event => updateWidget(selectedWidget.id, { metric: event.target.value })}>{OVERLAY_METRICS.map(metric => <option key={metric.id} value={metric.id}>{metric.label}</option>)}</select></label>
          <label className="grid gap-1 text-[9px] font-mono tracking-wider text-[#92988c]"><span>STYLE</span><select className="rounded-md border border-[#343a32] bg-[#111310] p-2 text-xs font-sans tracking-normal text-[#e8ecdf]" value={selectedWidget.variant ?? 'value'} onChange={event => updateWidget(selectedWidget.id, { variant: event.target.value as OverlayWidget['variant'] })}>{variants.map(variant => <option key={variant} value={variant}>{({ value: 'Valeur', gauge: 'Jauge', speedometer: 'Compteur', arc: 'Arc', radial: 'Radial', digital: 'Numérique', compass: 'Boussole', bar: 'Barre', chart: 'Graphique', asi: 'Jauge segmentée' } as Record<string, string>)[variant]}</option>)}</select></label>
          <div className="grid grid-cols-2 gap-2">{(['x', 'y', 'width', 'height', 'size'] as const).map(key => <label key={key} className="grid gap-1 text-[9px] font-mono text-[#92988c]"><span>{{ x: 'X', y: 'Y', width: 'LARGEUR', height: 'HAUTEUR', size: 'TAILLE' }[key]}</span><input className="min-w-0 rounded-md border border-[#343a32] bg-[#111310] p-2 text-xs font-sans text-[#e8ecdf]" type="number" min={key === 'size' ? 8 : 0} max={{ x: 1920, y: 1080, width: 900, height: 360, size: 128 }[key]} value={selectedWidget[key] ?? (({ width: 280, height: 110, size: 40 } as Record<string, number>)[key] ?? 0)} onChange={event => updateWidget(selectedWidget.id, { [key]: Number(event.target.value) })} /></label>)}</div>
          <label className="grid gap-1 text-[9px] font-mono text-[#92988c]"><span>COULEUR</span><input className="h-9 w-full rounded-md border border-[#343a32] bg-[#111310] p-1" type="color" value={selectedWidget.color} onChange={event => updateWidget(selectedWidget.id, { color: event.target.value })} /></label>
          <div className="grid grid-cols-2 gap-2">{(['visible', 'show_label', 'show_unit', 'background'] as const).map(key => <label key={key} className="flex items-center gap-2 text-[10px] text-[#c9d0c3]"><input type="checkbox" checked={selectedWidget[key] !== false} disabled={key === 'visible' && selectedWidget.visible && layout.filter(item => item.visible).length <= 1} onChange={event => updateWidget(selectedWidget.id, { [key]: event.target.checked })} />{{ visible: 'Visible', show_label: 'Libellé', show_unit: 'Unité', background: 'Fond' }[key]}</label>)}</div>
          <button className="text-button danger justify-self-start" disabled={layout.length <= 1} onClick={() => { const next = layout.filter(widget => widget.id !== selectedWidget.id); changeLayout(next); setSelectedId(next[0]?.id ?? ''); }}><Trash2 size={13} /> Supprimer la mesure</button>
        </div>}
      </aside>
    </div>
  </section>;
}
