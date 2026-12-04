import React, { useRef } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Camera,
  Captions,
  Eye,
  EyeOff,
  Film,
  Image as ImageIcon,
  Lock,
  Music,
  Plus,
  Trash2,
  Type,
  Unlock,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { EditorLayer, LayerKind } from '../types/editor';

interface LayerTimelineProps {
  layers: EditorLayer[];
  selectedLayerId: string | null;
  currentTime: number;
  totalDuration: number;
  keepTextOnTop: boolean;
  subscribePlaybackTick: (fn: (t: number) => void) => () => void;
  onToggleKeepTextOnTop: () => void;
  onSelectLayer: (id: string) => void;
  onMoveLayer: (id: string, direction: 'up' | 'down') => void;
  onUpdateLayer: (id: string, patch: Partial<EditorLayer>) => void;
  onDeleteLayer: (id: string) => void;
  onSeek: (time: number) => void;
  onQuickAddLayer: (kind: LayerKind) => void;
  onClearLayers: () => void;
}

const KIND_META: Record<
  LayerKind,
  { label: string; color: string; bgBar: string; icon: React.FC<{ className?: string }> }
> = {
  subtitle: {
    label: 'Subtítulos',
    color: 'text-amber-400',
    bgBar: 'bg-amber-500/25 border-amber-500/50',
    icon: Captions,
  },
  text: {
    label: 'Texto',
    color: 'text-sky-400',
    bgBar: 'bg-sky-500/25 border-sky-500/50',
    icon: Type,
  },
  camera: {
    label: 'Cámara',
    color: 'text-rose-400',
    bgBar: 'bg-rose-500/25 border-rose-500/50',
    icon: Camera,
  },
  image: {
    label: 'Imagen',
    color: 'text-emerald-400',
    bgBar: 'bg-emerald-500/25 border-emerald-500/50',
    icon: ImageIcon,
  },
  video: {
    label: 'Video',
    color: 'text-indigo-400',
    bgBar: 'bg-indigo-500/25 border-indigo-500/50',
    icon: Film,
  },
  audio: {
    label: 'Audio',
    color: 'text-teal-400',
    bgBar: 'bg-teal-500/25 border-teal-500/50',
    icon: Music,
  },
};

export const LayerTimeline: React.FC<LayerTimelineProps> = React.memo(({
  layers,
  selectedLayerId,
  currentTime,
  totalDuration,
  keepTextOnTop,
  subscribePlaybackTick,
  onToggleKeepTextOnTop,
  onSelectLayer,
  onMoveLayer,
  onUpdateLayer,
  onDeleteLayer,
  onSeek,
  onQuickAddLayer,
  onClearLayers,
}) => {
  const safeTotal = Math.max(2, totalDuration);
  const rulerNeedleRef = useRef<HTMLDivElement | null>(null);
  const laneNeedleRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const timeTextRef = useRef<HTMLSpanElement | null>(null);
  const rulerScrubbingRef = useRef(false);
  const barDragRef = useRef<{
    layerId: string;
    mode: 'move' | 'trim-end';
    startX: number;
    trackWidth: number;
    originStart: number;
    originDur: number;
  } | null>(null);

  React.useEffect(() => {
    let lastUiMs = 0;
    const applyTime = (t: number, force = false) => {
      const now = performance.now();
      if (!force && now - lastUiMs < 32) return;
      lastUiMs = now;
      const pct = `${Math.min(100, Math.max(0, (t / safeTotal) * 100))}%`;
      if (rulerNeedleRef.current) {
        rulerNeedleRef.current.style.left = pct;
      }
      laneNeedleRefs.current.forEach((el) => {
        el.style.left = pct;
      });
      if (timeTextRef.current) {
        timeTextRef.current.textContent = `${t.toFixed(1)}s`;
      }
    };
    applyTime(currentTime, true);
    return subscribePlaybackTick((t) => applyTime(t, false));
  }, [safeTotal, currentTime, subscribePlaybackTick]);

  const seekFromClientX = (el: HTMLElement, clientX: number) => {
    const rect = el.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    onSeek(Number((pct * safeTotal).toFixed(2)));
  };

  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    rulerScrubbingRef.current = true;
    seekFromClientX(e.currentTarget, e.clientX);
  };

  const handleRulerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!rulerScrubbingRef.current) return;
    seekFromClientX(e.currentTarget, e.clientX);
  };

  const handleRulerPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (rulerScrubbingRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    rulerScrubbingRef.current = false;
  };

  const handleBarPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    layer: EditorLayer,
    mode: 'move' | 'trim-end'
  ) => {
    e.stopPropagation();
    onSelectLayer(layer.id);
    const trackEl = e.currentTarget.closest('[data-track-lane]') as HTMLElement | null;
    if (!trackEl) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    barDragRef.current = {
      layerId: layer.id,
      mode,
      startX: e.clientX,
      trackWidth: Math.max(40, trackEl.getBoundingClientRect().width),
      originStart: layer.startTime,
      originDur: layer.duration,
    };
  };

  const handleBarPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = barDragRef.current;
    if (!drag) return;
    e.stopPropagation();
    const dx = e.clientX - drag.startX;
    const dt = (dx / drag.trackWidth) * safeTotal;

    if (drag.mode === 'move') {
      const nextStart = Math.max(0, Number((drag.originStart + dt).toFixed(2)));
      onUpdateLayer(drag.layerId, { startTime: nextStart });
    } else {
      const nextDur = Math.max(0.5, Number((drag.originDur + dt).toFixed(2)));
      onUpdateLayer(drag.layerId, { duration: nextDur });
    }
  };

  const handleBarPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (barDragRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    barDragRef.current = null;
  };

  const playheadPct = Math.min(100, Math.max(0, (currentTime / safeTotal) * 100));
  const tickStep = safeTotal <= 10 ? 1 : safeTotal <= 30 ? 2 : 5;
  const ticks: number[] = [];
  for (let s = 0; s <= safeTotal; s += tickStep) {
    ticks.push(Number(s.toFixed(1)));
  }

  return (
    <div className="flex flex-col h-full bg-[#10141C] border-t border-[#1E2430] select-none">
      {/* Timeline Toolbar */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[#1E2430] bg-[#121721] overflow-x-auto">
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="text-xs font-semibold text-slate-200 whitespace-nowrap mr-1">
            Capas ({layers.length})
          </span>
          <button
            type="button"
            onClick={() => onQuickAddLayer('video')}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#1B2230] hover:bg-[#252E40] text-xs font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5 text-indigo-400" />
            <span>Video</span>
          </button>
          <button
            type="button"
            onClick={() => onQuickAddLayer('camera')}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#1B2230] hover:bg-[#252E40] text-xs font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5 text-rose-400" />
            <span>Cámara</span>
          </button>
          <button
            type="button"
            onClick={() => onQuickAddLayer('image')}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#1B2230] hover:bg-[#252E40] text-xs font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5 text-emerald-400" />
            <span>Imagen</span>
          </button>
          <button
            type="button"
            onClick={() => onQuickAddLayer('text')}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#1B2230] hover:bg-[#252E40] text-xs font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5 text-sky-400" />
            <span>Texto</span>
          </button>
          <button
            type="button"
            onClick={() => onQuickAddLayer('subtitle')}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#1B2230] hover:bg-[#252E40] text-xs font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5 text-amber-400" />
            <span>Subtítulos</span>
          </button>
          <button
            type="button"
            onClick={() => onQuickAddLayer('audio')}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#1B2230] hover:bg-[#252E40] text-xs font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5 text-teal-400" />
            <span>Audio</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {layers.length > 0 && (
            <button
              type="button"
              onClick={onClearLayers}
              className="px-2.5 py-1.5 rounded-md text-xs font-medium bg-[#171C26] border border-[#252C3B] text-slate-400 hover:text-rose-300 hover:border-rose-500/40 transition-colors whitespace-nowrap shrink-0"
              title="Vaciar las capas del proyecto actual"
            >
              Limpiar
            </button>
          )}
          <button
            type="button"
            onClick={onToggleKeepTextOnTop}
            className={`px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
              keepTextOnTop
                ? 'bg-[#E11D48]/15 border-[#E11D48]/40 text-rose-200'
                : 'bg-[#171C26] border-[#252C3B] text-slate-400 hover:text-slate-200'
            }`}
            title="Mantiene los textos y subtítulos siempre en las capas superiores"
          >
            {keepTextOnTop ? 'Texto siempre arriba: Activado' : 'Orden libre total'}
          </button>
        </div>
      </div>

      {/* Interactive Time Ruler Row */}
      <div className="shrink-0 flex items-center gap-2 px-2 sm:px-3 h-7 border-b border-[#1A202B] bg-[#0D1017]">
        <div className="w-[195px] sm:w-[250px] shrink-0 pr-2 border-r border-[#1E2430] flex items-center justify-between text-[11px] text-slate-400 font-mono-tabular">
          <span>Tiempo</span>
          <span ref={timeTextRef} className="text-rose-300">
            {currentTime.toFixed(1)}s
          </span>
        </div>
        <div
          onPointerDown={handleRulerPointerDown}
          onPointerMove={handleRulerPointerMove}
          onPointerUp={handleRulerPointerUp}
          onPointerCancel={handleRulerPointerUp}
          className="relative flex-1 h-full cursor-ew-resize touch-none flex items-center"
          title="Toca o arrastra para moverte por la línea de tiempo"
        >
          {ticks.map((t) => (
            <div
              key={t}
              style={{ left: `${(t / safeTotal) * 100}%` }}
              className="absolute top-0 bottom-0 flex flex-col justify-end pointer-events-none"
            >
              <span className="text-[10px] font-mono-tabular text-slate-500 -translate-x-1/2 pl-2">
                {t}s
              </span>
              <div className="w-px h-1.5 bg-slate-600/60" />
            </div>
          ))}
          {/* Draggable Playhead Thumb on Ruler */}
          <div
            ref={rulerNeedleRef}
            style={{ left: `${playheadPct}%` }}
            className="pointer-events-none absolute top-0 bottom-0 -translate-x-1/2 flex flex-col items-center"
          >
            <div className="w-3 h-3 rounded-sm bg-[#F43F5E] shadow" />
            <div className="w-0.5 flex-1 bg-[#F43F5E]" />
          </div>
        </div>
      </div>

      {/* Layers List + Track Bars */}
      <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-[#1A202B]">
        {layers.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full py-6 px-4 text-center">
            <p className="text-sm font-medium text-slate-300">
              No hay capas montadas todavía
            </p>
            <p className="text-xs text-slate-500 mt-1 max-w-md">
              Agrega un video de juego, una cámara, imágenes, texto o audio desde los botones de arriba o desde la biblioteca temporal.
            </p>
          </div>
        ) : (
          layers.map((layer, index) => {
            const meta = KIND_META[layer.kind];
            const Icon = meta.icon;
            const isSelected = layer.id === selectedLayerId;
            const leftPct = Math.min(98, (layer.startTime / safeTotal) * 100);
            const widthPct = Math.max(4, Math.min(100 - leftPct, (layer.duration / safeTotal) * 100));

            return (
              <div
                key={layer.id}
                onClick={() => onSelectLayer(layer.id)}
                className={`flex items-center gap-2 px-2 sm:px-3 py-1.5 cursor-pointer transition-colors ${
                  isSelected ? 'bg-[#1A2130]' : 'hover:bg-[#141923]'
                }`}
              >
                {/* Left: Layer Info & Order Controls */}
                <div className="w-[195px] sm:w-[250px] shrink-0 flex items-center justify-between gap-1.5 pr-2 border-r border-[#1E2430]">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="w-7 h-7 rounded-md bg-[#1A202C] flex items-center justify-center shrink-0">
                      <Icon className={`w-3.5 h-3.5 ${meta.color}`} />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-100 truncate">
                        {layer.name}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        Capa {layers.length - index} · {meta.label}
                      </div>
                    </div>
                  </div>

                  {/* Up / Down / Visibility / Delete */}
                  <div
                    className="flex items-center gap-0.5 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => onMoveLayer(layer.id, 'up')}
                      disabled={index === 0}
                      className="min-h-[34px] min-w-[28px] flex items-center justify-center rounded text-slate-400 hover:text-white hover:bg-[#252C3B] disabled:opacity-25 disabled:pointer-events-none"
                      title="Subir capa (más arriba)"
                      aria-label="Subir capa"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onMoveLayer(layer.id, 'down')}
                      disabled={index === layers.length - 1}
                      className="min-h-[34px] min-w-[28px] flex items-center justify-center rounded text-slate-400 hover:text-white hover:bg-[#252C3B] disabled:opacity-25 disabled:pointer-events-none"
                      title="Bajar capa (más abajo)"
                      aria-label="Bajar capa"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onUpdateLayer(layer.id, { visible: !layer.visible })}
                      className="hidden sm:flex min-h-[34px] min-w-[28px] items-center justify-center rounded text-slate-400 hover:text-white hover:bg-[#252C3B]"
                      title={layer.visible ? 'Ocultar capa' : 'Mostrar capa'}
                      aria-label={layer.visible ? 'Ocultar capa' : 'Mostrar capa'}
                    >
                      {layer.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 text-slate-600" />}
                    </button>
                    {(layer.kind === 'video' || layer.kind === 'camera' || layer.kind === 'audio') && (
                      <button
                        type="button"
                        onClick={() => onUpdateLayer(layer.id, { muted: !layer.muted })}
                        className="hidden md:flex min-h-[34px] min-w-[28px] items-center justify-center rounded text-slate-400 hover:text-white hover:bg-[#252C3B]"
                        title={layer.muted ? 'Activar audio' : 'Silenciar'}
                        aria-label={layer.muted ? 'Activar audio' : 'Silenciar'}
                      >
                        {layer.muted ? (
                          <VolumeX className="w-3.5 h-3.5 text-rose-400" />
                        ) : (
                          <Volume2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onUpdateLayer(layer.id, { locked: !layer.locked })}
                      className="hidden lg:flex min-h-[34px] min-w-[26px] items-center justify-center rounded text-slate-400 hover:text-white hover:bg-[#252C3B]"
                      title={layer.locked ? 'Desbloquear posición' : 'Bloquear posición'}
                      aria-label={layer.locked ? 'Desbloquear' : 'Bloquear'}
                    >
                      {layer.locked ? <Lock className="w-3.5 h-3.5 text-amber-400" /> : <Unlock className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteLayer(layer.id)}
                      className="min-h-[34px] min-w-[28px] flex items-center justify-center rounded text-slate-400 hover:text-rose-400 hover:bg-rose-500/10"
                      title="Eliminar capa"
                      aria-label="Eliminar capa"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Right: Interactive Track Lane (drag empty space to scrub, drag bar to move, drag right edge to trim) */}
                <div
                  data-track-lane
                  onPointerDown={handleRulerPointerDown}
                  onPointerMove={handleRulerPointerMove}
                  onPointerUp={handleRulerPointerUp}
                  onPointerCancel={handleRulerPointerUp}
                  className="relative flex-1 h-9 bg-[#0B0E14] rounded-md overflow-hidden border border-[#1B212C] cursor-ew-resize touch-none"
                >
                  <div
                    style={{
                      left: `${leftPct}%`,
                      width: `${widthPct}%`,
                    }}
                    onPointerDown={(e) => handleBarPointerDown(e, layer, 'move')}
                    onPointerMove={handleBarPointerMove}
                    onPointerUp={handleBarPointerUp}
                    onPointerCancel={handleBarPointerUp}
                    className={`absolute top-1 bottom-1 rounded border flex items-center justify-between pl-2 pr-1 overflow-hidden transition-colors cursor-grab active:cursor-grabbing touch-none ${
                      meta.bgBar
                    } ${isSelected ? 'ring-1 ring-[#F43F5E]' : ''} ${
                      !layer.visible ? 'opacity-40' : ''
                    }`}
                  >
                    <span className="text-[11px] font-mono-tabular text-slate-100 truncate pointer-events-none">
                      {layer.startTime.toFixed(1)}s – {(layer.startTime + layer.duration).toFixed(1)}s
                    </span>

                    {/* Right-edge duration resize handle */}
                    <div
                      onPointerDown={(e) => handleBarPointerDown(e, layer, 'trim-end')}
                      onPointerMove={handleBarPointerMove}
                      onPointerUp={handleBarPointerUp}
                      onPointerCancel={handleBarPointerUp}
                      className="w-2.5 h-full flex items-center justify-center cursor-ew-resize shrink-0 hover:bg-white/20 rounded-r"
                      title="Arrastra para ajustar duración"
                    >
                      <div className="w-0.5 h-3.5 bg-white/60 rounded-full" />
                    </div>
                  </div>

                  {/* Playhead needle */}
                  <div
                    ref={(el) => {
                      if (el) laneNeedleRefs.current.set(layer.id, el);
                      else laneNeedleRefs.current.delete(layer.id);
                    }}
                    style={{ left: `${playheadPct}%` }}
                    className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-[#F43F5E]"
                  />
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
});
