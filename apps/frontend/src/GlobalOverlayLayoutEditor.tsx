import { useEffect, useRef, useState } from 'react';
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical,
  AlignHorizontalJustifyCenter, AlignHorizontalJustifyStart, AlignStartHorizontal,
  AlignStartVertical, ArrowLeft, Copy, Download, Expand, Eye, EyeOff, FileUp, Gauge,
  Minus, Plus, RotateCcw, Save, SlidersHorizontal, Trash2, Undo2, X,
} from 'lucide-react';
import type { KartingSession, OverlayWidget, TelemetryPoint } from './api';
import { DEFAULT_OVERLAY_LAYOUT, OVERLAY_METRICS, TelemetryInstrument } from './YoutubeOverlayPreview';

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
const variantLabels: Record<string, string> = { value: 'Valeur', gauge: 'Jauge', speedometer: 'Compteur', arc: 'Arc', radial: 'Radial', digital: 'Numérique', compass: 'Boussole', bar: 'Barre', chart: 'Graphique', asi: 'Jauge segmentée' };
const label = (widget: OverlayWidget) => widget.name || OVERLAY_METRICS.find(metric => metric.id === widget.metric)?.label || widget.metric;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function GlobalOverlayLayoutEditor({ layout, onLayoutChange, mainVideoSource, onMainVideoSourceChange, telemetryPoints, saving, onSave, onBack }: Props) {
  const [selectedIds, setSelectedIds] = useState<string[]>(layout[0] ? [layout[0].id] : []);
  const [zoom, setZoom] = useState(0.6);
  const [fullscreen, setFullscreen] = useState(false);
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [copied, setCopied] = useState<OverlayWidget[]>([]);
  const [notice, setNotice] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const history = useRef<OverlayWidget[][]>([]);
  const canvasRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ ids: string[]; startX: number; startY: number; positions: Map<string, { x: number; y: number }>; resize?: string; moved?: boolean } | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const selectedWidget = layout.find(widget => widget.id === selectedIds[0]);
  const groups = [...new Set(layout.map(widget => widget.group_name).filter((name): name is string => Boolean(name)))];
  const groupFrames = groups.map(name => {
    const members = layout.filter(widget => widget.group_name === name);
    const left = Math.min(...members.map(widget => widget.x));
    const top = Math.min(...members.map(widget => widget.y));
    const right = Math.max(...members.map(widget => widget.x + (widget.width ?? 280)));
    const bottom = Math.max(...members.map(widget => widget.y + (widget.height ?? 110)));
    return { name, left, top, width: right - left, height: bottom - top, selected: selectedIds.length === members.length && members.every(widget => selectedIds.includes(widget.id)) };
  });
  const selectedGroupName = groups.find(name => {
    const members = layout.filter(widget => widget.group_name === name).map(widget => widget.id);
    return members.length === selectedIds.length && members.every(id => selectedIds.includes(id));
  });
  const telemetryValues = telemetryPoints[previewIndex]?.values ?? {};
  const getValue = (widget: OverlayWidget) => {
    const metric = OVERLAY_METRICS.find(item => item.id === widget.metric);
    if (!metric) return '—';
    const key = Object.keys(telemetryValues).find(name => metric.keys.some(candidate => candidate.toLowerCase().replaceAll('_', ' ') === name.toLowerCase().replaceAll('_', ' ')));
    if (!key) return '—';
    const raw = telemetryValues[key];
    const value = typeof raw === 'number' ? (widget.metric === 'speed' && !key.toLowerCase().includes('km') ? raw * 3.6 : raw).toLocaleString('fr-FR', { maximumFractionDigits: 0 }) : String(raw);
    return widget.show_unit !== false && metric.unit ? `${value} ${metric.unit}` : value;
  };

  useEffect(() => { if (!layout.some(widget => selectedIds.includes(widget.id))) setSelectedIds(layout[0] ? [layout[0].id] : []); }, [layout, selectedIds]);
  useEffect(() => {
    const move = (event: PointerEvent) => {
      const active = drag.current;
      const canvas = canvasRef.current;
      if (!active || !canvas) return;
      const rect = canvas.getBoundingClientRect();
      const dx = (event.clientX - active.startX) * 1920 / rect.width;
      const dy = (event.clientY - active.startY) * 1080 / rect.height;
      if (!active.moved && (Math.abs(dx) > 1 || Math.abs(dy) > 1)) {
        history.current.push(layout.map(widget => ({ ...widget })));
        active.moved = true;
      }
      onLayoutChange(layout.map(widget => {
        if (!active.ids.includes(widget.id)) return widget;
        if (active.resize === widget.id) return { ...widget, width: clamp((active.positions.get(widget.id)?.x ?? 0) + dx, 48, 900), height: clamp((active.positions.get(widget.id)?.y ?? 0) + dy, 24, 360) };
        const start = active.positions.get(widget.id);
        return start ? { ...widget, x: clamp(start.x + dx, 0, 1920 - (widget.width ?? 280)), y: clamp(start.y + dy, 0, 1080 - (widget.height ?? 110)) } : widget;
      }));
    };
    const up = () => { drag.current = null; };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  }, [layout, onLayoutChange]);

  const changeLayout = (next: OverlayWidget[]) => { history.current.push(layout.map(widget => ({ ...widget }))); onLayoutChange(next); };
  const updateWidget = (id: string, updates: Partial<OverlayWidget>) => changeLayout(layout.map(widget => widget.id === id ? { ...widget, ...updates } : widget));
  const select = (id: string, event?: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }) => {
    if (event?.ctrlKey || event?.metaKey || event?.shiftKey) setSelectedIds(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);
    else setSelectedIds([id]);
  };
  const undo = () => { const previous = history.current.pop(); if (previous) { onLayoutChange(previous); setSelectedIds(previous[0] ? [previous[0].id] : []); } };
  const addMetric = (metric: string) => {
    if (!metric) return;
    const widget: OverlayWidget = { id: `${metric}-${Date.now()}`, metric, x: 120, y: 120 + layout.length * 72, width: 280, height: 110, size: 40, color: '#ffffff', visible: true, show_label: true, show_unit: true, background: true, variant: metric === 'speed' ? 'speedometer' : metric === 'rpm' ? 'bar' : 'value', text_align: 'left' };
    changeLayout([...layout, widget]); setSelectedIds([widget.id]);
  };
  const groupSelected = () => {
    if (selectedIds.length < 2) return;
    const groupName = `Groupe ${groups.length + 1}`;
    changeLayout(layout.map(widget => selectedIds.includes(widget.id) ? { ...widget, group_name: groupName } : widget));
    setCollapsedGroups(current => new Set(current).add(groupName));
  };
  const ungroupSelected = () => changeLayout(layout.map(widget => selectedIds.includes(widget.id) ? { ...widget, group_name: undefined } : widget));
  const align = (mode: 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom' | 'row' | 'column') => {
    const targets = layout.filter(widget => selectedIds.includes(widget.id)); if (targets.length < 2) return;
    const xs = targets.map(widget => widget.x); const ys = targets.map(widget => widget.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs.map((x, i) => x + (targets[i].width ?? 280)));
    const minY = Math.min(...ys), maxY = Math.max(...ys.map((y, i) => y + (targets[i].height ?? 110)));
    const next = layout.map(widget => {
      if (!selectedIds.includes(widget.id)) return widget;
      const w = widget.width ?? 280, h = widget.height ?? 110;
      if (mode === 'left') return { ...widget, x: minX };
      if (mode === 'centerX') return { ...widget, x: (minX + maxX - w) / 2 };
      if (mode === 'right') return { ...widget, x: maxX - w };
      if (mode === 'top') return { ...widget, y: minY };
      if (mode === 'centerY') return { ...widget, y: (minY + maxY - h) / 2 };
      if (mode === 'row') return { ...widget, y: minY };
      if (mode === 'column') return { ...widget, x: minX };
      return { ...widget, y: maxY - h };
    }); changeLayout(next);
  };
  const exportLayout = () => {
    const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const widgets = layout.map(widget => `  <widget id="${escape(widget.id)}" metric="${escape(widget.metric)}" name="${escape(widget.name ?? '')}" x="${widget.x}" y="${widget.y}" width="${widget.width ?? 280}" height="${widget.height ?? 110}" size="${widget.size}" color="${escape(widget.color)}" visible="${widget.visible}" show_label="${widget.show_label !== false}" show_unit="${widget.show_unit !== false}" background="${widget.background !== false}" variant="${widget.variant ?? 'value'}" text_align="${widget.text_align ?? 'left'}" group_name="${escape(widget.group_name ?? '')}" />`).join('\n');
    const blob = new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n<karting-overlay-layout version="1" main_video_source="${mainVideoSource}">\n${widgets}\n</karting-overlay-layout>`], { type: 'application/xml' });
    const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = 'telemetry-layout-default.xml'; link.click(); URL.revokeObjectURL(url);
  };
  const importLayout = async (file?: File) => {
    if (!file) return;
    try {
      const content = await file.text(); let imported: OverlayWidget[]; let source = mainVideoSource;
      if (file.name.toLowerCase().endsWith('.json')) { const parsed = JSON.parse(content) as { overlay_layout?: OverlayWidget[]; layout?: OverlayWidget[]; main_video_source?: typeof mainVideoSource }; imported = parsed.overlay_layout ?? parsed.layout ?? []; source = parsed.main_video_source ?? source; }
      else {
        const doc = new DOMParser().parseFromString(content, 'application/xml'); if (doc.querySelector('parsererror') || doc.documentElement.tagName !== 'karting-overlay-layout') throw new Error('Fichier XML invalide');
        source = (doc.documentElement.getAttribute('main_video_source') as typeof mainVideoSource) || source;
        imported = Array.from(doc.querySelectorAll('widget')).map(node => ({ id: node.getAttribute('id') ?? '', metric: node.getAttribute('metric') ?? '', name: node.getAttribute('name') || undefined, x: Number(node.getAttribute('x')), y: Number(node.getAttribute('y')), width: Number(node.getAttribute('width')), height: Number(node.getAttribute('height')), size: Number(node.getAttribute('size')), color: node.getAttribute('color') ?? '#ffffff', visible: node.getAttribute('visible') !== 'false', show_label: node.getAttribute('show_label') !== 'false', show_unit: node.getAttribute('show_unit') !== 'false', background: node.getAttribute('background') !== 'false', variant: node.getAttribute('variant') as OverlayWidget['variant'], text_align: (node.getAttribute('text_align') as OverlayWidget['text_align']) ?? 'left', group_name: node.getAttribute('group_name') || undefined }));
      }
      if (!imported.length || imported.some(item => !item.id || !item.metric || !Number.isFinite(item.x) || !Number.isFinite(item.y))) throw new Error('Fichier de layout invalide');
      changeLayout(imported); onMainVideoSourceChange(source); setSelectedIds([imported[0].id]); setNotice('Layout importé');
    } catch (error) { setNotice((error as Error).message); }
  };
  const reset = () => { changeLayout(DEFAULT_OVERLAY_LAYOUT.map(widget => ({ ...widget }))); setSelectedIds([DEFAULT_OVERLAY_LAYOUT[0].id]); };
  const startDrag = (event: React.PointerEvent, widget: OverlayWidget, resize = false) => {
    event.preventDefault(); event.stopPropagation(); select(widget.id, event);
    const selected = selectedIds.includes(widget.id) && selectedIds.length > 1 ? selectedIds : [widget.id];
    drag.current = { ids: resize ? [widget.id] : selected, startX: event.clientX, startY: event.clientY, positions: new Map(layout.filter(item => (resize ? [widget.id] : selected).includes(item.id)).map(item => [item.id, resize ? { x: item.width ?? 280, y: item.height ?? 110 } : { x: item.x, y: item.y }])), resize: resize ? widget.id : undefined, moved: false };
  };

  return <section className={`${fullscreen ? 'fixed inset-0 z-[100] overflow-auto bg-[#0e121b] p-4 sm:p-6' : 'grid gap-4'}`}>
    <header className={`flex flex-wrap items-start justify-between gap-4 ${fullscreen ? 'sticky top-0 z-10 rounded-xl bg-[#0e121b]/95 py-3 backdrop-blur' : ''}`}>
      <div><button className="text-button mb-3" onClick={fullscreen ? () => setFullscreen(false) : onBack}><ArrowLeft size={14} /> Retour aux paramètres</button><div className="flex items-start gap-3"><span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[#20261a] text-[#c2ed48]"><Gauge size={20} /></span><div><div className="eyebrow">CONFIGURATION · TÉLÉMÉTRIE</div><h1 className="m-0 mt-1 text-2xl font-bold text-[#e8ecdf]">Overlay dynamique</h1><p className="m-0 mt-1 max-w-2xl text-xs text-[#92988c]">Configure le layout global des données MyChron, comme dans l’éditeur parapente.</p></div></div></div>
      <button className="primary" onClick={onSave} disabled={saving}>{saving ? 'Enregistrement…' : <><Save size={15} /> Enregistrer le layout global</>}</button>
    </header>
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#343a32] bg-[#141612] p-3"><div className="flex flex-wrap items-center gap-2">
      <button className="secondary small" onClick={undo} disabled={!history.current.length}><Undo2 size={14} /> Annuler</button><div className="flex items-center gap-1 rounded-lg border border-[#343a32] px-1"><button className="icon-button" aria-label="Réduire le zoom" onClick={() => setZoom(value => Math.max(.5, value - .1))} disabled={zoom <= .5}><Minus size={14} /></button><button className="text-button px-2" onClick={() => setZoom(.6)}>{Math.round(zoom * 100)}%</button><button className="icon-button" aria-label="Augmenter le zoom" onClick={() => setZoom(value => Math.min(1.5, value + .1))} disabled={zoom >= 1.5}><Plus size={14} /></button></div><button className="secondary small" onClick={() => setCopied(layout.filter(widget => selectedIds.includes(widget.id)).map(widget => ({ ...widget })))} disabled={!selectedIds.length}><Copy size={14} /> Copier</button><button className="secondary small" onClick={() => { if (!copied.length) return; const pasted = copied.map((widget, index) => ({ ...widget, id: `${widget.metric}-${Date.now()}-${index}`, x: clamp(widget.x + 32, 0, 1920 - (widget.width ?? 280)), y: clamp(widget.y + 32, 0, 1080 - (widget.height ?? 110)) })); changeLayout([...layout, ...pasted]); setSelectedIds(pasted.map(widget => widget.id)); }} disabled={!copied.length}>Coller</button><button className="secondary small" onClick={() => setFullscreen(value => !value)}>{fullscreen ? <X size={14} /> : <Expand size={14} />}{fullscreen ? 'Quitter' : 'Plein écran'}</button>
    </div><div className="flex flex-wrap items-center gap-2"><div className="relative"><button className="secondary small" aria-expanded={showAddMenu} onClick={() => setShowAddMenu(value => !value)}><Plus size={14} /> Ajouter un élément</button>{showAddMenu && <div className="absolute right-0 top-full z-30 mt-2 max-h-80 w-64 overflow-auto rounded-xl border border-[#35465d] bg-[#202c3d] p-2 shadow-xl"><p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-[#91a4be]">Données télémétriques</p>{OVERLAY_METRICS.map(metric => <button key={metric.id} className="block w-full rounded-md px-2 py-2 text-left text-sm hover:bg-[#143047]" onClick={() => { addMetric(metric.id); setShowAddMenu(false); }}>{metric.label}</button>)}</div>}</div><label className="secondary small cursor-pointer"><FileUp size={14} /> Importer<input ref={importRef} className="sr-only" type="file" accept=".xml,.json,application/xml,application/json" onChange={event => { void importLayout(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} /></label><button className="secondary small" onClick={exportLayout}><Download size={14} /> Exporter</button><button className="secondary small" onClick={reset}><RotateCcw size={14} /> Réinitialiser</button></div></div>
    {telemetryPoints.length > 1 && <div className="flex items-center gap-3 rounded-xl border border-[#34445c] bg-[#141c29] px-3 py-2 text-xs text-[#91a4be]"><span className="shrink-0">Aperçu télémétrie</span><input className="min-w-0 flex-1 accent-cyan-400" type="range" min="0" max={telemetryPoints.length - 1} value={previewIndex} onChange={event => setPreviewIndex(Number(event.target.value))} aria-label="Point de télémétrie de l’aperçu" /><span className="shrink-0 tabular-nums">{previewIndex + 1}/{telemetryPoints.length}</span></div>}
    {notice && <p role="status" className="m-0 text-xs text-[#b9da61]">{notice}</p>}
    <label className="grid max-w-xl gap-1 text-sm font-semibold text-[#dce7fa]"><span>Vidéo principale</span><select className="rounded-lg border border-[#34445c] bg-[#111a2a] px-3 py-3 text-[#edf4ff]" value={mainVideoSource} onChange={event => onMainVideoSourceChange(event.target.value as NonNullable<KartingSession['main_video_source']>)}><option value="auto">Automatique · vidéo locale puis YouTube</option><option value="session">Vidéo embarquée du run</option><option value="youtube">Source YouTube du run</option></select></label>
    <div className="grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_22.5rem]">
      <section className="min-w-0 overflow-auto rounded-2xl border border-[#34445c] bg-[#070d19] p-3 shadow-xl"><div className="relative mx-auto shrink-0 transition-[width,height]" style={{ width: `${1920 * zoom}px`, height: `${1080 * zoom}px` }}><div ref={canvasRef} className="absolute left-0 top-0 origin-top-left overflow-hidden rounded-lg border border-[#26364d] bg-[#0c1525] select-none" style={{ width: 1920, height: 1080, transform: `scale(${zoom})`, backgroundImage: 'linear-gradient(to right, #ffffff18 1px, transparent 1px), linear-gradient(to bottom, #ffffff18 1px, transparent 1px), linear-gradient(110deg, #0a101d 0%, #14253c 100%)', backgroundSize: '10% 10%, 10% 10%, 100% 100%' }}>
        <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-slate-400/20" /><div className="pointer-events-none absolute inset-y-0 left-1/2 border-l border-dashed border-slate-400/20" /><div className="absolute left-7 top-6 font-mono text-xs font-bold text-[#e4efff]">DATE</div>
        {groupFrames.map(group => <div key={group.name} className={`pointer-events-none absolute rounded-xl border border-dashed ${group.selected ? 'border-sky-300 bg-sky-400/10' : 'border-violet-400/60 bg-violet-400/5'}`} style={{ left: group.left - 10, top: group.top - 10, width: group.width + 20, height: group.height + 20 }}><span className="absolute -top-5 left-2 rounded-t bg-violet-600/80 px-2 py-0.5 text-[10px] font-semibold text-white">{group.name}</span></div>)}
        {layout.filter(widget => widget.visible).map(widget => <div key={widget.id} role="button" tabIndex={0} aria-label={`${label(widget)}. Déplacer dans le canevas`} onPointerDown={event => startDrag(event, widget)} onKeyDown={event => { const step = event.ctrlKey || event.metaKey ? 10 : 1; const offset = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key]; if (!offset) return; event.preventDefault(); updateWidget(widget.id, { x: clamp(widget.x + offset[0], 0, 1920 - (widget.width ?? 280)), y: clamp(widget.y + offset[1], 0, 1080 - (widget.height ?? 110)) }); }} className={`absolute flex cursor-move touch-none select-none flex-col justify-center overflow-visible rounded-lg border px-3 py-2 font-mono text-sm shadow-lg ${selectedIds.includes(widget.id) ? 'border-[#29b8ff] bg-[#0c1a2ed9] ring-2 ring-[#29b8ff55]' : 'border-[#62748b] bg-[#101725dc]'} ${widget.background === false ? 'backdrop-blur-sm' : ''}`} style={{ left: widget.x, top: widget.y, width: widget.width ?? 280, height: widget.height ?? 110, color: widget.color, textAlign: widget.text_align ?? 'left' }}><span className="truncate text-xs font-semibold uppercase text-slate-300">{widget.show_label === false ? '' : label(widget)}</span>{widget.variant && widget.variant !== 'value' ? <TelemetryInstrument metricId={widget.metric} variant={widget.variant} value={getValue(widget)} color={widget.color} /> : <strong className="mt-1 truncate text-3xl">{getValue(widget)}</strong>}{selectedIds.includes(widget.id) && <span onPointerDown={event => startDrag(event, widget, true)} className="absolute -bottom-1.5 -right-1.5 h-3 w-3 cursor-se-resize rounded-sm border border-white bg-[#168fe0]" />}</div>)}
      </div></div><div className="mt-3 flex items-center justify-between border-t border-[#26364d] pt-3 font-mono text-[10px] text-[#91a4be]"><span className="flex items-center gap-2"><Gauge size={15} /> Vidéo principale définie dans le layout</span><span>{telemetryPoints.length ? `${telemetryPoints.length.toLocaleString('fr-FR')} points MyChron` : 'Données MyChron'}</span></div></section>
      <aside className="grid content-start gap-5 rounded-2xl border border-[#34445c] bg-[#1d293a] p-4 text-[#edf4ff]">
        <section className="overflow-hidden rounded-xl border border-[#35465d] bg-[#202c3d]"><h2 className="m-0 flex items-center justify-between px-4 py-4 text-base font-semibold">Hiérarchie du layout <span className="text-[#8ea3bd]">⌃</span></h2><div className="max-h-[28rem] overflow-auto px-3 pb-3"><div className="grid gap-1"><div className="flex items-center gap-2 px-2 py-1 text-sm font-semibold"><button aria-label="Déplier ou replier les données" onClick={() => setCollapsedGroups(current => { const next = new Set(current); next.has('Données') ? next.delete('Données') : next.add('Données'); return next; })} className="text-[#b886ff]">{collapsedGroups.has('Données') ? '›' : '⌄'}</button>Données</div>{!collapsedGroups.has('Données') && layout.filter(widget => !widget.group_name).map(widget => <TreeItem key={widget.id} widget={widget} selected={selectedIds.includes(widget.id)} onSelect={event => select(widget.id, event)} onToggle={() => updateWidget(widget.id, { visible: !widget.visible })} />)}{groups.map(group => <div key={group}><div className="flex items-center gap-1 px-2 py-1 text-sm font-semibold"><button aria-label={`Déplier ${group}`} className="text-[#b886ff]" onClick={() => setCollapsedGroups(current => { const next = new Set(current); next.has(group) ? next.delete(group) : next.add(group); return next; })}>{collapsedGroups.has(group) ? '›' : '⌄'}</button><button className="text-left" aria-pressed={selectedGroupName === group} onClick={() => setSelectedIds(layout.filter(widget => widget.group_name === group).map(widget => widget.id))}>{group}</button></div>{!collapsedGroups.has(group) && <div className="ml-4 border-l border-[#9d43ff] pl-2">{layout.filter(widget => widget.group_name === group).map(widget => <TreeItem key={widget.id} widget={widget} selected={selectedIds.includes(widget.id)} onSelect={event => select(widget.id, event)} onToggle={() => updateWidget(widget.id, { visible: !widget.visible })} />)}</div>}</div>)}</div></div></section>
        <section className="grid gap-3"><h2 className="m-0 flex items-center gap-3 text-base font-semibold"><SlidersHorizontal size={18} className="text-cyan-400" /> Propriétés de l’élément</h2><div className="flex gap-2"><button className="secondary small" onClick={groupSelected} disabled={selectedIds.length < 2}>Grouper</button><button className="text-button" onClick={ungroupSelected} disabled={!layout.some(widget => selectedIds.includes(widget.id) && widget.group_name)}>Dégrouper</button></div><div className="grid grid-cols-5 gap-1 rounded-xl border border-[#35465d] bg-[#202c3d] p-2"><span className="col-span-5 px-1 py-1 text-xs text-[#91b3e2]">Aligner les composants</span><AlignButton title="Aligner à gauche" icon={<AlignStartVertical size={17} />} onClick={() => align('left')} disabled={selectedIds.length < 2} /><AlignButton title="Centrer horizontalement" icon={<AlignCenterVertical size={17} />} onClick={() => align('centerX')} disabled={selectedIds.length < 2} /><AlignButton title="Aligner à droite" icon={<AlignEndVertical size={17} />} onClick={() => align('right')} disabled={selectedIds.length < 2} /><AlignButton title="Aligner en haut" icon={<AlignStartHorizontal size={17} />} onClick={() => align('top')} disabled={selectedIds.length < 2} /><AlignButton title="Centrer verticalement" icon={<AlignCenterHorizontal size={17} />} onClick={() => align('centerY')} disabled={selectedIds.length < 2} /><AlignButton title="Aligner en bas" icon={<AlignEndHorizontal size={17} />} onClick={() => align('bottom')} disabled={selectedIds.length < 2} /><AlignButton title="Mettre sur la même ligne" icon={<AlignHorizontalJustifyCenter size={17} />} onClick={() => align('row')} disabled={selectedIds.length < 2} /><AlignButton title="Mettre sur la même colonne" icon={<AlignHorizontalJustifyStart size={17} />} onClick={() => align('column')} disabled={selectedIds.length < 2} /></div>
          {selectedGroupName && <div className="grid gap-3 rounded-xl border border-[#35465d] bg-[#202c3d] p-3"><b className="text-sm">Groupe sélectionné</b><label className="grid gap-1 text-xs">Nom du groupe<input className="rounded-md border border-[#34445c] bg-[#111a2a] p-2" value={selectedGroupName} maxLength={64} onChange={event => changeLayout(layout.map(widget => widget.group_name === selectedGroupName ? { ...widget, group_name: event.target.value } : widget))} /></label><p className="m-0 text-xs text-[#91a4be]">Le groupe contient {selectedIds.length} composants.</p></div>}
          {selectedWidget && !selectedGroupName && <div className="grid gap-3 rounded-xl border border-[#35465d] bg-[#202c3d] p-3"><div className="flex items-center justify-between"><b className="text-sm">{label(selectedWidget)}</b><button className="icon-button" title="Supprimer" disabled={layout.length <= 1} onClick={() => { const next = layout.filter(widget => !selectedIds.includes(widget.id)); changeLayout(next); setSelectedIds(next[0] ? [next[0].id] : []); }}><Trash2 size={15} /></button></div><label className="grid gap-1 text-xs">Nom de l’élément<input className="rounded-md border border-[#34445c] bg-[#111a2a] p-2" value={selectedWidget.name ?? ''} maxLength={100} onChange={event => updateWidget(selectedWidget.id, { name: event.target.value || undefined })} /></label><label className="grid gap-1 text-xs">Mesure<select className="rounded-md border border-[#34445c] bg-[#111a2a] p-2" value={selectedWidget.metric} onChange={event => updateWidget(selectedWidget.id, { metric: event.target.value })}>{OVERLAY_METRICS.map(metric => <option key={metric.id} value={metric.id}>{metric.label}</option>)}</select></label><label className="grid gap-1 text-xs">Style<select className="rounded-md border border-[#34445c] bg-[#111a2a] p-2" value={selectedWidget.variant ?? 'value'} onChange={event => updateWidget(selectedWidget.id, { variant: event.target.value as OverlayWidget['variant'] })}>{variants.map(variant => <option key={variant} value={variant}>{variantLabels[variant]}</option>)}</select></label><label className="grid gap-1 text-xs">Alignement du texte<select className="rounded-md border border-[#34445c] bg-[#111a2a] p-2" value={selectedWidget.text_align ?? 'left'} onChange={event => updateWidget(selectedWidget.id, { text_align: event.target.value as OverlayWidget['text_align'] })}><option value="left">Gauche</option><option value="center">Centré</option><option value="right">Droite</option></select></label><div className="grid grid-cols-2 gap-2">{(['x', 'y', 'width', 'height', 'size'] as const).map(key => <label key={key} className="grid gap-1 text-[10px]">{{ x: 'X', y: 'Y', width: 'LARGEUR', height: 'HAUTEUR', size: 'TAILLE' }[key]}<input className="min-w-0 rounded-md border border-[#34445c] bg-[#111a2a] p-2 text-sm" type="number" value={selectedWidget[key] ?? ({ width: 280, height: 110, size: 40 } as Record<string, number>)[key] ?? 0} onChange={event => updateWidget(selectedWidget.id, { [key]: Number(event.target.value) })} /></label>)}</div><label className="flex items-center gap-2 text-xs">Couleur<input className="h-8 flex-1 rounded border border-[#34445c] bg-[#111a2a] p-1" type="color" value={selectedWidget.color} onChange={event => updateWidget(selectedWidget.id, { color: event.target.value })} /></label><div className="grid grid-cols-2 gap-2">{(['visible', 'show_label', 'show_unit', 'background'] as const).map(key => <label key={key} className="flex items-center gap-2 text-xs"><input type="checkbox" checked={selectedWidget[key] !== false} onChange={event => updateWidget(selectedWidget.id, { [key]: event.target.checked })} />{{ visible: 'Visible', show_label: 'Libellé', show_unit: 'Unité', background: 'Fond' }[key]}</label>)}</div></div>}
        </section>
      </aside>
    </div>
  </section>;
}

function TreeItem({ widget, selected, onSelect, onToggle }: { widget: OverlayWidget; selected: boolean; onSelect: (event: React.MouseEvent) => void; onToggle: () => void }) {
  return <div className={`flex items-center gap-1 rounded-md border-l-2 px-2 ${selected ? 'border-[#20b9ff] bg-[#143047]' : 'border-transparent'}`}><button type="button" className="min-w-0 flex-1 truncate py-2 text-left text-sm" onClick={onSelect}><span className="mr-2 text-[#91b8d4]">◈</span>{label(widget)}</button><button type="button" className="icon-button" aria-label={widget.visible ? 'Masquer' : 'Afficher'} onClick={onToggle}>{widget.visible ? <Eye size={14} /> : <EyeOff size={14} />}</button></div>;
}

function AlignButton({ title, icon, onClick, disabled }: { title: string; icon: React.ReactNode; onClick: () => void; disabled: boolean }) {
  return <button className="grid h-9 place-items-center rounded text-[#93a0b0] hover:bg-[#132338] hover:text-white disabled:opacity-40" title={title} aria-label={title} onClick={onClick} disabled={disabled}>{icon}</button>;
}
