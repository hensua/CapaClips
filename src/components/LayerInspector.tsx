import React from 'react';
import {
  ArrowDown,
  ArrowUp,
  Camera,
  Captions,
  Crop,
  Loader2,
  Mic,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  AspectOrientation,
  CameraPresetId,
  CamQuadrant,
  EditorLayer,
  SubtitleCue,
  SubtitleStylePreset,
  TempMediaItem,
} from '../types/editor';
import { CAMERA_PRESET_LABELS } from '../utils/cameraPresets';

interface LayerInspectorProps {
  layer: EditorLayer | null;
  layerIndex: number;
  totalLayers: number;
  orientation: AspectOrientation;
  mediaItems: TempMediaItem[];
  isTranscribing: boolean;
  transcribeError: string | null;
  onUpdateLayer: (id: string, patch: Partial<EditorLayer>) => void;
  onMoveLayer: (id: string, direction: 'up' | 'down') => void;
  onApplyCameraPreset: (layerId: string, preset: CameraPresetId) => void;
  onOpenCropLayer: (layerId: string) => void;
  onQuickQuadrant?: (mediaId: string, quadrant: CamQuadrant) => void;
  onAutoFrameMedia?: (mediaId: string) => void;
  onGenerateSubtitlesFromMedia: (mediaId: string, targetLayerId?: string) => void;
  onSeek: (time: number) => void;
}

const SUBTITLE_STYLES: { id: SubtitleStylePreset; label: string }[] = [
  { id: 'tiktok-bold', label: 'Clip Bold (Contorno)' },
  { id: 'dark-box', label: 'Caja Oscura' },
  { id: 'accent-pill', label: 'Resaltado Carmesí' },
  { id: 'clean-shadow', label: 'Clásico Limpio' },
];

export const LayerInspector: React.FC<LayerInspectorProps> = React.memo(({
  layer,
  layerIndex,
  totalLayers,
  mediaItems,
  isTranscribing,
  transcribeError,
  onUpdateLayer,
  onMoveLayer,
  onApplyCameraPreset,
  onOpenCropLayer,
  onQuickQuadrant,
  onAutoFrameMedia,
  onGenerateSubtitlesFromMedia,
  onSeek,
}) => {
  const audioSources = mediaItems.filter(
    (m) => m.kind === 'video' || m.kind === 'audio'
  );

  if (!layer) {
    return (
      <div className="flex flex-col h-full bg-[#10141C] p-4 space-y-4 overflow-y-auto">
        <div>
          <h2 className="text-sm font-semibold text-white">Ajustes de Capa</h2>
          <p className="text-xs text-slate-400 mt-1">
            Toca una capa en la vista previa o en la línea de tiempo de abajo para ajustar posición, cámara, orden o subtítulos.
          </p>
        </div>

        {/* Direct Voice-to-Subtitle Launcher even with no layer selected */}
        <div className="p-3 rounded-lg bg-[#151B26] border border-[#222A3A] space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
            <Mic className="w-4 h-4" />
            <span>Crear subtítulos con voz</span>
          </div>
          <p className="text-[11px] text-slate-400">
            Selecciona un video o audio de tu biblioteca para transcribir lo que habla la persona en subtítulos sincronizados.
          </p>
          {audioSources.length === 0 ? (
            <p className="text-[11px] text-slate-500">
              Sube primero un video con voz o audio en la Biblioteca Temporal.
            </p>
          ) : (
            <div className="space-y-1.5">
              {audioSources.map((src) => (
                <button
                  key={src.id}
                  type="button"
                  disabled={isTranscribing}
                  onClick={() => onGenerateSubtitlesFromMedia(src.id)}
                  className="w-full min-h-[38px] flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-[#1C2434] hover:bg-[#253045] text-xs text-slate-100 transition-colors disabled:opacity-50"
                >
                  <span className="truncate">{src.name}</span>
                  {isTranscribing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-amber-400" />
                  ) : (
                    <Captions className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                  )}
                </button>
              ))}
            </div>
          )}
          {transcribeError && (
            <div className="p-2 rounded bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-300">
              {transcribeError}
            </div>
          )}
        </div>
      </div>
    );
  }

  const updateCue = (cueId: string, patch: Partial<SubtitleCue>) => {
    const cues = (layer.subtitleCues || []).map((c) =>
      c.id === cueId ? { ...c, ...patch } : c
    );
    onUpdateLayer(layer.id, { subtitleCues: cues });
  };

  const addCue = () => {
    const existing = layer.subtitleCues || [];
    const lastEnd = existing.length > 0 ? existing[existing.length - 1].end : 0;
    const newCue: SubtitleCue = {
      id: `cue-${Date.now()}`,
      start: Number(lastEnd.toFixed(1)),
      end: Number((lastEnd + 2.0).toFixed(1)),
      text: 'Nuevo subtítulo',
    };
    onUpdateLayer(layer.id, { subtitleCues: [...existing, newCue] });
  };

  const deleteCue = (cueId: string) => {
    const cues = (layer.subtitleCues || []).filter((c) => c.id !== cueId);
    onUpdateLayer(layer.id, { subtitleCues: cues });
  };

  return (
    <div className="flex flex-col h-full bg-[#10141C] overflow-y-auto p-3 sm:p-4 space-y-4">
      {/* Header & Layer Order */}
      <div className="space-y-2 pb-3 border-b border-[#1E2430]">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <input
              type="text"
              value={layer.name}
              onChange={(e) => onUpdateLayer(layer.id, { name: e.target.value })}
              className="w-full bg-transparent text-sm font-semibold text-white border-b border-transparent focus:border-[#E11D48] focus:outline-none truncate"
            />
            <p className="text-[11px] text-slate-400">
              Nivel {totalLayers - layerIndex} de {totalLayers}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={layerIndex === 0}
            onClick={() => onMoveLayer(layer.id, 'up')}
            className="min-h-[38px] flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#242D42] text-xs font-medium text-slate-100 disabled:opacity-30 transition-colors"
          >
            <ArrowUp className="w-3.5 h-3.5" />
            <span>Subir capa</span>
          </button>
          <button
            type="button"
            disabled={layerIndex === totalLayers - 1}
            onClick={() => onMoveLayer(layer.id, 'down')}
            className="min-h-[38px] flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#242D42] text-xs font-medium text-slate-100 disabled:opacity-30 transition-colors"
          >
            <ArrowDown className="w-3.5 h-3.5" />
            <span>Bajar capa</span>
          </button>
        </div>
      </div>

      {/* Camera Position Presets & Re-Crop */}
      {(layer.kind === 'camera' || layer.kind === 'video') && (
        <div className="space-y-2 pb-3 border-b border-[#1E2430]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
              <Camera className="w-3.5 h-3.5 text-rose-400" />
              <span>Posición de Cámara / Clip</span>
            </div>
            {layer.mediaId && (
              <button
                type="button"
                onClick={() => onOpenCropLayer(layer.id)}
                className="flex items-center gap-1 px-2 py-1 rounded bg-[#E11D48]/15 hover:bg-[#E11D48]/25 border border-[#E11D48]/40 text-[11px] font-medium text-rose-200 whitespace-nowrap"
              >
                <Crop className="w-3 h-3" />
                <span>Recortar</span>
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {(Object.keys(CAMERA_PRESET_LABELS) as CameraPresetId[]).map((presetKey) => (
              <button
                key={presetKey}
                type="button"
                onClick={() => onApplyCameraPreset(layer.id, presetKey)}
                className={`min-h-[36px] px-2 py-1.5 rounded-md text-[11px] font-medium text-left truncate transition-colors border ${
                  layer.cameraPreset === presetKey
                    ? 'bg-[#E11D48]/15 border-[#E11D48]/50 text-rose-200'
                    : 'bg-[#151B26] border-[#222A3A] text-slate-300 hover:bg-[#1C2433]'
                }`}
              >
                {CAMERA_PRESET_LABELS[presetKey]}
              </button>
            ))}
          </div>

          {/* Direct Live Camera Zoom & Pan Framing */}
          <div className="pt-2 space-y-2 border-t border-[#1A202C]">
            {layer.mediaId && (onAutoFrameMedia || onQuickQuadrant) && (
              <div className="space-y-1.5 pb-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-slate-300">
                    ¿Dónde está la cámara en el video?
                  </span>
                  {onAutoFrameMedia && (
                    <button
                      type="button"
                      onClick={() => onAutoFrameMedia(layer.mediaId!)}
                      className="px-2 py-0.5 rounded bg-[#E11D48]/15 hover:bg-[#E11D48]/25 text-[10px] font-semibold text-rose-200"
                    >
                      Auto-detectar
                    </button>
                  )}
                </div>
                {onQuickQuadrant && (
                  <div className="grid grid-cols-4 gap-1">
                    {(
                      [
                        ['top-left', 'Sup. Izq'],
                        ['top-right', 'Sup. Der'],
                        ['bottom-left', 'Inf. Izq'],
                        ['bottom-right', 'Inf. Der'],
                      ] as Array<[CamQuadrant, string]>
                    ).map(([q, label]) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => onQuickQuadrant(layer.mediaId!, q)}
                        className="min-h-[30px] px-1.5 py-1 rounded bg-[#151B26] hover:bg-[#20293A] border border-[#242D3F] text-[10px] font-medium text-slate-200 truncate"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <label className="block space-y-1">
              <div className="flex justify-between text-[11px] text-slate-300">
                <span>Zoom de encuadre</span>
                <span className="font-mono-tabular text-rose-300">
                  {(layer.cropZoom ?? 1).toFixed(2)}x
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={8}
                step={0.05}
                value={Math.min(8, layer.cropZoom ?? 1)}
                onChange={(e) =>
                  onUpdateLayer(layer.id, { cropZoom: Number(e.target.value) })
                }
                className="studio-range w-full"
              />
            </label>

            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <div className="flex justify-between text-[11px] text-slate-400">
                  <span>Mover X</span>
                  <span className="font-mono-tabular">{Math.round(layer.cropX ?? 0)}</span>
                </div>
                <input
                  type="range"
                  min={-50}
                  max={50}
                  step={1}
                  value={layer.cropX ?? 0}
                  onChange={(e) =>
                    onUpdateLayer(layer.id, { cropX: Number(e.target.value) })
                  }
                  className="studio-range w-full"
                />
              </label>
              <label className="space-y-1">
                <div className="flex justify-between text-[11px] text-slate-400">
                  <span>Mover Y</span>
                  <span className="font-mono-tabular">{Math.round(layer.cropY ?? 0)}</span>
                </div>
                <input
                  type="range"
                  min={-50}
                  max={50}
                  step={1}
                  value={layer.cropY ?? 0}
                  onChange={(e) =>
                    onUpdateLayer(layer.id, { cropY: Number(e.target.value) })
                  }
                  className="studio-range w-full"
                />
              </label>
            </div>
          </div>
        </div>
      )}

      {/* Text Layer Content & Styling */}
      {layer.kind === 'text' && (
        <div className="space-y-3 pb-3 border-b border-[#1E2430]">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-300">Texto en pantalla</span>
            <textarea
              rows={2}
              value={layer.textContent || ''}
              onChange={(e) => onUpdateLayer(layer.id, { textContent: e.target.value })}
              className="w-full rounded-lg bg-[#151B26] border border-[#252E40] px-2.5 py-2 text-xs text-white focus:outline-none focus:border-[#E11D48]"
            />
          </label>

          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="text-[11px] text-slate-400">Color texto</span>
              <input
                type="color"
                value={layer.textColor || '#FFFFFF'}
                onChange={(e) => onUpdateLayer(layer.id, { textColor: e.target.value })}
                className="w-full h-9 rounded bg-[#151B26] border border-[#252E40] cursor-pointer p-0.5"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-400">Fondo texto</span>
              <div className="flex items-center gap-1">
                <input
                  type="color"
                  value={
                    layer.bgColor && layer.bgColor !== 'transparent'
                      ? layer.bgColor
                      : '#000000'
                  }
                  onChange={(e) => onUpdateLayer(layer.id, { bgColor: e.target.value })}
                  className="w-full h-9 rounded bg-[#151B26] border border-[#252E40] cursor-pointer p-0.5"
                />
                <button
                  type="button"
                  onClick={() => onUpdateLayer(layer.id, { bgColor: 'transparent' })}
                  className="px-2 h-9 rounded bg-[#1A2130] text-[10px] text-slate-300 hover:text-white"
                >
                  Sin
                </button>
              </div>
            </label>
          </div>

          <label className="block space-y-1">
            <div className="flex justify-between text-[11px]">
              <span className="text-slate-400">Tamaño de fuente</span>
              <span className="font-mono-tabular text-slate-200">{layer.fontSize || 64}px</span>
            </div>
            <input
              type="range"
              min={24}
              max={150}
              value={layer.fontSize || 64}
              onChange={(e) => onUpdateLayer(layer.id, { fontSize: Number(e.target.value) })}
              className="studio-range w-full"
            />
          </label>
        </div>
      )}

      {/* Subtitle Voice Generation & Cues */}
      {layer.kind === 'subtitle' && (
        <div className="space-y-3 pb-3 border-b border-[#1E2430]">
          <div className="space-y-1.5">
            <span className="text-xs font-semibold text-amber-300 flex items-center gap-1.5">
              <Mic className="w-3.5 h-3.5" />
              <span>Generar subtítulos desde voz</span>
            </span>
            {audioSources.length > 0 ? (
              <div className="space-y-1.5">
                {audioSources.map((src) => (
                  <button
                    key={src.id}
                    type="button"
                    disabled={isTranscribing}
                    onClick={() => onGenerateSubtitlesFromMedia(src.id, layer.id)}
                    className="w-full min-h-[36px] flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-xs text-amber-100 disabled:opacity-50"
                  >
                    <span className="truncate">Transcribir: {src.name}</span>
                    {isTranscribing ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    ) : (
                      <Captions className="w-3.5 h-3.5 shrink-0" />
                    )}
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-[11px] text-slate-500">
                Agrega un video o audio en la Biblioteca para extraer su voz automáticamente.
              </p>
            )}
            {transcribeError && (
              <div className="p-2 rounded bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-300">
                {transcribeError}
              </div>
            )}
          </div>

          <label className="block space-y-1">
            <span className="text-[11px] text-slate-400">Estilo visual</span>
            <select
              value={layer.subtitleStyle || 'tiktok-bold'}
              onChange={(e) =>
                onUpdateLayer(layer.id, {
                  subtitleStyle: e.target.value as SubtitleStylePreset,
                })
              }
              className="w-full bg-[#151B26] border border-[#252E40] rounded-lg px-2.5 py-2 text-xs text-slate-100 focus:outline-none focus:border-[#E11D48]"
            >
              {SUBTITLE_STYLES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>

          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="text-[11px] text-slate-400">Color texto</span>
              <input
                type="color"
                value={layer.textColor || '#FACC15'}
                onChange={(e) => onUpdateLayer(layer.id, { textColor: e.target.value })}
                className="w-full h-9 rounded bg-[#151B26] border border-[#252E40] cursor-pointer p-0.5"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-400">Tamaño</span>
              <input
                type="number"
                min={24}
                max={120}
                value={layer.fontSize || 58}
                onChange={(e) =>
                  onUpdateLayer(layer.id, { fontSize: Math.max(20, Number(e.target.value)) })
                }
                className="w-full h-9 rounded bg-[#151B26] border border-[#252E40] px-2 text-xs font-mono-tabular text-white"
              />
            </label>
          </div>

          {/* Cue Editor List */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-300">
                Frases ({(layer.subtitleCues || []).length})
              </span>
              <button
                type="button"
                onClick={addCue}
                className="flex items-center gap-1 px-2 py-1 rounded bg-[#1A2130] hover:bg-[#242E42] text-[11px] text-slate-200"
              >
                <Plus className="w-3 h-3" />
                <span>Frase</span>
              </button>
            </div>
            <div className="max-h-52 overflow-y-auto space-y-1.5 pr-1">
              {(layer.subtitleCues || []).map((cue) => (
                <div
                  key={cue.id}
                  className="p-2 rounded-md bg-[#151B26] border border-[#222A3A] space-y-1.5"
                >
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      value={cue.start}
                      onChange={(e) =>
                        updateCue(cue.id, { start: Math.max(0, Number(e.target.value)) })
                      }
                      onFocus={() => onSeek(cue.start)}
                      className="w-16 bg-[#0B0E14] border border-[#263044] rounded px-1.5 py-1 text-[11px] font-mono-tabular text-slate-200"
                    />
                    <span className="text-slate-500 text-xs">–</span>
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      value={cue.end}
                      onChange={(e) =>
                        updateCue(cue.id, { end: Math.max(cue.start + 0.2, Number(e.target.value)) })
                      }
                      className="w-16 bg-[#0B0E14] border border-[#263044] rounded px-1.5 py-1 text-[11px] font-mono-tabular text-slate-200"
                    />
                    <button
                      type="button"
                      onClick={() => deleteCue(cue.id)}
                      className="ml-auto p-1 text-slate-500 hover:text-rose-400"
                      aria-label="Borrar frase"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <input
                    type="text"
                    value={cue.text}
                    onChange={(e) => updateCue(cue.id, { text: e.target.value })}
                    className="w-full bg-[#0B0E14] border border-[#263044] rounded px-2 py-1 text-xs text-white focus:outline-none focus:border-amber-400"
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Geometry & Appearance (for all visual layers) */}
      {layer.kind !== 'audio' && (
        <div className="space-y-3 pb-3 border-b border-[#1E2430]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-200">Posición y Estilo</span>
            {((layer.cropLeft ?? 0) > 0 ||
              (layer.cropRight ?? 0) > 0 ||
              (layer.cropTop ?? 0) > 0 ||
              (layer.cropBottom ?? 0) > 0) && (
              <button
                type="button"
                onClick={() => {
                  const visX = Math.max(
                    0.05,
                    (100 - (layer.cropLeft ?? 0) - (layer.cropRight ?? 0)) / 100
                  );
                  const visY = Math.max(
                    0.05,
                    (100 - (layer.cropTop ?? 0) - (layer.cropBottom ?? 0)) / 100
                  );
                  const fullW = layer.width / visX;
                  const fullH = layer.height / visY;
                  const uncroppedLeft = layer.x - layer.width / 2 - ((layer.cropLeft ?? 0) / 100) * fullW;
                  const uncroppedTop = layer.y - layer.height / 2 - ((layer.cropTop ?? 0) / 100) * fullH;
                  onUpdateLayer(layer.id, {
                    x: Math.round((uncroppedLeft + fullW / 2) * 100) / 100,
                    y: Math.round((uncroppedTop + fullH / 2) * 100) / 100,
                    width: Math.round(fullW * 100) / 100,
                    height: Math.round(fullH * 100) / 100,
                    cropLeft: 0,
                    cropRight: 0,
                    cropTop: 0,
                    cropBottom: 0,
                  });
                }}
                className="px-2 py-0.5 rounded bg-[#1A2130] hover:bg-[#242D42] text-[11px] text-rose-300"
              >
                Restablecer recorte
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <div className="flex justify-between text-[11px] text-slate-400">
                <span>Ancho</span>
                <span className="font-mono-tabular">{Math.round(layer.width)}%</span>
              </div>
              <input
                type="range"
                min={8}
                max={300}
                value={Math.min(300, layer.width)}
                onChange={(e) => onUpdateLayer(layer.id, { width: Number(e.target.value) })}
                className="studio-range w-full"
              />
            </label>
            <label className="space-y-1">
              <div className="flex justify-between text-[11px] text-slate-400">
                <span>Alto</span>
                <span className="font-mono-tabular">{Math.round(layer.height)}%</span>
              </div>
              <input
                type="range"
                min={8}
                max={300}
                value={Math.min(300, layer.height)}
                onChange={(e) => onUpdateLayer(layer.id, { height: Number(e.target.value) })}
                className="studio-range w-full"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <div className="flex justify-between text-[11px] text-slate-400">
                <span>Borde Redondo</span>
                <span className="font-mono-tabular">{layer.borderRadius}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={50}
                value={layer.borderRadius}
                onChange={(e) =>
                  onUpdateLayer(layer.id, { borderRadius: Number(e.target.value) })
                }
                className="studio-range w-full"
              />
            </label>
            <label className="space-y-1">
              <div className="flex justify-between text-[11px] text-slate-400">
                <span>Opacidad</span>
                <span className="font-mono-tabular">{Math.round(layer.opacity * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.05}
                max={1}
                step={0.05}
                value={layer.opacity}
                onChange={(e) => onUpdateLayer(layer.id, { opacity: Number(e.target.value) })}
                className="studio-range w-full"
              />
            </label>
          </div>

          {(layer.kind === 'video' || layer.kind === 'camera' || layer.kind === 'image') && (
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">Ajuste de imagen</span>
                <select
                  value={layer.objectFit}
                  onChange={(e) =>
                    onUpdateLayer(layer.id, {
                      objectFit: e.target.value as 'cover' | 'contain',
                    })
                  }
                  className="w-full bg-[#151B26] border border-[#252E40] rounded-md px-2 py-1.5 text-xs text-slate-100"
                >
                  <option value="cover">Recortar (Cover)</option>
                  <option value="contain">Completo (Contain)</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">Marco (px)</span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={0}
                    max={24}
                    value={layer.borderWidth}
                    onChange={(e) =>
                      onUpdateLayer(layer.id, { borderWidth: Math.max(0, Number(e.target.value)) })
                    }
                    className="w-full bg-[#151B26] border border-[#252E40] rounded-md px-2 py-1.5 text-xs font-mono-tabular text-white"
                  />
                  <input
                    type="color"
                    value={layer.borderColor}
                    onChange={(e) => onUpdateLayer(layer.id, { borderColor: e.target.value })}
                    className="w-9 h-8 rounded bg-[#151B26] border border-[#252E40] p-0.5 shrink-0"
                  />
                </div>
              </label>
            </div>
          )}
        </div>
      )}

      {/* Timing & Audio Controls */}
      <div className="space-y-3">
        <span className="text-xs font-semibold text-slate-200">Tiempo y Audio</span>
        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1">
            <span className="text-[11px] text-slate-400">Inicio (seg)</span>
            <input
              type="number"
              min={0}
              step={0.1}
              value={layer.startTime}
              onChange={(e) =>
                onUpdateLayer(layer.id, { startTime: Math.max(0, Number(e.target.value)) })
              }
              className="w-full bg-[#151B26] border border-[#252E40] rounded-md px-2 py-1.5 text-xs font-mono-tabular text-white"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-slate-400">Duración (seg)</span>
            <input
              type="number"
              min={0.5}
              step={0.1}
              value={layer.duration}
              onChange={(e) =>
                onUpdateLayer(layer.id, { duration: Math.max(0.5, Number(e.target.value)) })
              }
              className="w-full bg-[#151B26] border border-[#252E40] rounded-md px-2 py-1.5 text-xs font-mono-tabular text-white"
            />
          </label>
        </div>

        {(layer.kind === 'video' || layer.kind === 'camera' || layer.kind === 'audio') && (
          <>
            <label className="block space-y-1">
              <div className="flex justify-between text-[11px] text-slate-400">
                <span>Volumen</span>
                <span className="font-mono-tabular">
                  {layer.muted ? 'Silenciado' : `${Math.round(layer.volume * 100)}%`}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={layer.muted ? 0 : layer.volume}
                onChange={(e) =>
                  onUpdateLayer(layer.id, {
                    volume: Number(e.target.value),
                    muted: Number(e.target.value) === 0,
                  })
                }
                className="studio-range w-full"
              />
            </label>

            <label className="block space-y-1">
              <div className="flex justify-between text-[11px] text-slate-400">
                <span>Recorte inicial (Trim)</span>
                <span className="font-mono-tabular">{layer.trimStart.toFixed(1)}s</span>
              </div>
              <input
                type="range"
                min={0}
                max={Math.max(0, (layer.sourceDuration || 30) - 0.5)}
                step={0.1}
                value={layer.trimStart}
                onChange={(e) =>
                  onUpdateLayer(layer.id, { trimStart: Number(e.target.value) })
                }
                className="studio-range w-full"
              />
            </label>
          </>
        )}
      </div>
    </div>
  );
});
