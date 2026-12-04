import React, { useEffect, useRef, useState } from 'react';
import { Camera, Check, Crop, RotateCcw, Scissors, X } from 'lucide-react';
import {
  AspectOrientation,
  CameraPresetId,
  TempMediaItem,
} from '../types/editor';
import { CAMERA_PRESET_LABELS } from '../utils/cameraPresets';
import { drawMediaFitted } from '../utils/canvasRenderer';

export interface CameraCropResult {
  preset: CameraPresetId;
  cropZoom: number;
  cropX: number;
  cropY: number;
  borderRadius: number;
  trimStart: number;
  duration: number;
}

interface CameraCropModalProps {
  open: boolean;
  item: TempMediaItem | null;
  orientation: AspectOrientation;
  initialValues?: Partial<CameraCropResult>;
  onClose: () => void;
  onConfirm: (result: CameraCropResult) => void;
  onVideoError?: (item: TempMediaItem) => void;
}

export const CameraCropModal: React.FC<CameraCropModalProps> = ({
  open,
  item,
  orientation,
  initialValues,
  onClose,
  onConfirm,
  onVideoError,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cropParamsRef = useRef({ cropZoom: 1.2, cropX: 0, cropY: 0 });
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragRef = useRef<
    | {
        mode: 'pan';
        startX: number;
        startY: number;
        originCropX: number;
        originCropY: number;
      }
    | {
        mode: 'pinch';
        startDist: number;
        startMidX: number;
        startMidY: number;
        originZoom: number;
        originCropX: number;
        originCropY: number;
      }
    | null
  >(null);

  const defaultPreset: CameraPresetId =
    initialValues?.preset || (orientation === 'vertical' ? 'top-split' : 'top-right');

  const [preset, setPreset] = useState<CameraPresetId>(defaultPreset);
  const [cropZoom, setCropZoom] = useState<number>(initialValues?.cropZoom ?? 1.2);
  const [cropX, setCropX] = useState<number>(initialValues?.cropX ?? 0);
  const [cropY, setCropY] = useState<number>(initialValues?.cropY ?? 0);
  const [borderRadius, setBorderRadius] = useState<number>(
    initialValues?.borderRadius ?? (defaultPreset === 'circle-top-right' ? 50 : defaultPreset === 'top-split' ? 0 : 8)
  );
  const [trimStart, setTrimStart] = useState<number>(initialValues?.trimStart ?? 0);
  const [duration, setDuration] = useState<number>(
    initialValues?.duration ?? Math.max(1, item?.duration || 6)
  );

  const trimRangeRef = useRef({ trimStart, duration });
  trimRangeRef.current = { trimStart, duration };
  cropParamsRef.current = { cropZoom, cropX, cropY };

  useEffect(() => {
    if (!open || !item) return;
    const p: CameraPresetId =
      initialValues?.preset || (orientation === 'vertical' ? 'top-split' : 'top-right');
    setPreset(p);
    setCropZoom(initialValues?.cropZoom ?? 1.15);
    setCropX(initialValues?.cropX ?? 0);
    setCropY(initialValues?.cropY ?? 0);
    setBorderRadius(
      initialValues?.borderRadius ??
        (p === 'circle-top-right' ? 50 : p === 'top-split' ? 0 : 8)
    );
    const maxDur = Math.max(1, item.duration || 6);
    const initTrim = Math.min(maxDur - 0.5, initialValues?.trimStart ?? 0);
    setTrimStart(initTrim);
    setDuration(
      Math.min(maxDur - initTrim, initialValues?.duration ?? maxDur - initTrim)
    );
  }, [open, item, orientation, initialValues]);

  // Loop preview playback & WYSIWYG canvas crop rendering (100% identical to PreviewCanvas)
  useEffect(() => {
    const vid = videoRef.current;
    if (!open || !vid || !item) return;

    const handleTimeUpdate = () => {
      const { trimStart: start, duration: dur } = trimRangeRef.current;
      if (vid.currentTime < start || vid.currentTime >= start + dur) {
        vid.currentTime = start;
      }
    };
    vid.addEventListener('timeupdate', handleTimeUpdate);
    vid.currentTime = trimRangeRef.current.trimStart;
    vid.play().catch(() => {});

    let rafId = 0;
    const renderPreview = () => {
      const canvas = previewCanvasRef.current;
      if (canvas && vid.readyState >= 2 && vid.videoWidth > 0) {
        const ctx = canvas.getContext('2d', { alpha: false });
        if (ctx) {
          const { cropZoom: z, cropX: cx, cropY: cy } = cropParamsRef.current;
          ctx.fillStyle = '#07090D';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          drawMediaFitted(
            ctx,
            vid,
            vid.videoWidth,
            vid.videoHeight,
            0,
            0,
            canvas.width,
            canvas.height,
            'cover',
            z,
            cx,
            cy
          );
        }
      }
      rafId = requestAnimationFrame(renderPreview);
    };
    rafId = requestAnimationFrame(renderPreview);

    return () => {
      cancelAnimationFrame(rafId);
      vid.removeEventListener('timeupdate', handleTimeUpdate);
      vid.pause();
    };
  }, [open, item]);

  // Seek smoothly only when user moves trimStart outside current playback position
  useEffect(() => {
    const vid = videoRef.current;
    if (!open || !vid || vid.readyState < 1) return;
    if (Math.abs(vid.currentTime - trimStart) > 0.25 && vid.currentTime < trimStart) {
      vid.currentTime = trimStart;
    }
  }, [open, trimStart]);

  if (!open || !item) return null;

  const sourceUrl = item.objectUrl || '';
  const maxSourceDur = Math.max(1, item.duration || 6);

  const handlePresetClick = (nextPreset: CameraPresetId) => {
    setPreset(nextPreset);
    if (nextPreset === 'circle-top-right') {
      setBorderRadius(50);
    } else if (nextPreset === 'top-split' || nextPreset === 'full') {
      setBorderRadius(0);
    } else if (borderRadius === 0 || borderRadius === 50) {
      setBorderRadius(8);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    if (activePointersRef.current.size === 2) {
      const pts = Array.from(activePointersRef.current.values());
      dragRef.current = {
        mode: 'pinch',
        startDist: Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)),
        startMidX: (pts[0].x + pts[1].x) / 2,
        startMidY: (pts[0].y + pts[1].y) / 2,
        originZoom: cropZoom,
        originCropX: cropX,
        originCropY: cropY,
      };
      return;
    }

    if (activePointersRef.current.size === 1) {
      dragRef.current = {
        mode: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        originCropX: cropX,
        originCropY: cropY,
      };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    const drag = dragRef.current;
    if (!drag) return;

    if (drag.mode === 'pinch') {
      if (activePointersRef.current.size < 2) return;
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      const nextZoom = Math.max(
        1,
        Math.min(8, Math.round(drag.originZoom * (dist / drag.startDist) * 20) / 20)
      );
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      setCropZoom(nextZoom);
      setCropX(
        Math.max(-50, Math.min(50, Math.round(drag.originCropX + (midX - drag.startMidX) * 0.35)))
      );
      setCropY(
        Math.max(-50, Math.min(50, Math.round(drag.originCropY + (midY - drag.startMidY) * 0.35)))
      );
      return;
    }

    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    setCropX(Math.max(-50, Math.min(50, Math.round(drag.originCropX + dx * 0.35))));
    setCropY(Math.max(-50, Math.min(50, Math.round(drag.originCropY + dy * 0.35))));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    activePointersRef.current.delete(e.pointerId);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (activePointersRef.current.size === 0 || dragRef.current?.mode === 'pinch') {
      dragRef.current = null;
    }
  };

  const previewAspectClass =
    preset === 'circle-top-right'
      ? 'w-48 h-48'
      : preset === 'top-split' && orientation === 'vertical'
      ? 'w-full max-w-[260px] aspect-[10/7]'
      : 'w-full max-w-[280px] aspect-video';

  const canvasDims =
    preset === 'circle-top-right'
      ? { w: 320, h: 320 }
      : preset === 'top-split' && orientation === 'vertical'
      ? { w: 400, h: 280 }
      : { w: 420, h: 236 };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-3 sm:p-4">
      <div className="w-full max-w-lg max-h-[92dvh] flex flex-col rounded-2xl bg-[#12161F] border border-[#252C3B] overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-[#1E2430]">
          <div className="flex items-center gap-2 min-w-0">
            <Camera className="w-4 h-4 text-rose-400 shrink-0" />
            <h3 className="text-sm font-semibold text-white truncate">
              Recortar y Ajustar Cámara
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-[#1D2432]"
            aria-label="Cerrar recorte de cámara"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
          {/* Interactive Pan & Zoom Frame (WYSIWYG Canvas matching main PreviewCanvas) */}
          <div className="flex flex-col items-center gap-2">
            <div
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              style={{ borderRadius: `${borderRadius === 50 ? 9999 : borderRadius * 2}px` }}
              className={`relative ${previewAspectClass} overflow-hidden bg-black border-2 border-[#E11D48] cursor-grab active:cursor-grabbing touch-none select-none`}
            >
              <video
                ref={videoRef}
                src={sourceUrl}
                autoPlay
                muted
                playsInline
                onLoadedData={(e) => {
                  const v = e.currentTarget;
                  v.currentTime = trimRangeRef.current.trimStart;
                  v.play().catch(() => {});
                }}
                onError={() => {
                  if (item && sourceUrl) onVideoError?.(item);
                }}
                className="w-8 h-8 opacity-0 pointer-events-none absolute bottom-0 right-0"
              />
              <canvas
                ref={previewCanvasRef}
                width={canvasDims.w}
                height={canvasDims.h}
                className="w-full h-full block pointer-events-none"
              />
              <div className="pointer-events-none absolute bottom-1.5 inset-x-0 text-center">
                <span className="px-2 py-0.5 rounded bg-black/70 text-[10px] text-slate-200">
                  1 dedo mueve · 2 dedos zoom · {cropZoom.toFixed(1)}x
                </span>
              </div>
            </div>

            <div className="w-full flex items-center gap-3 pt-1">
              <Crop className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span className="text-xs text-slate-300 shrink-0">Zoom</span>
              <input
                type="range"
                min={1}
                max={8}
                step={0.05}
                value={cropZoom}
                onChange={(e) => setCropZoom(Number(e.target.value))}
                className="studio-range flex-1"
              />
              <span className="font-mono-tabular text-xs text-slate-200 w-10 text-right">
                {cropZoom.toFixed(1)}x
              </span>
              <button
                type="button"
                onClick={() => {
                  setCropZoom(1);
                  setCropX(0);
                  setCropY(0);
                }}
                className="p-1.5 rounded bg-[#1A2130] hover:bg-[#252E42] text-slate-300"
                title="Restablecer encuadre"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="w-full flex items-center gap-1.5 justify-center">
              {[1, 1.5, 2, 3.5, 5, 8].map((z) => (
                <button
                  key={z}
                  type="button"
                  onClick={() => setCropZoom(z)}
                  className={`px-2 py-1 rounded text-[11px] font-mono-tabular border transition-colors ${
                    Math.abs(cropZoom - z) < 0.08
                      ? 'bg-[#E11D48]/20 border-[#E11D48] text-rose-200'
                      : 'bg-[#161B26] border-[#252E40] text-slate-300 hover:bg-[#1E2636]'
                  }`}
                >
                  {z}x
                </button>
              ))}
            </div>
          </div>

          {/* Preset Placement & Shape */}
          <div className="space-y-2">
            <span className="text-xs font-semibold text-slate-200">
              Posición automática encima del juego
            </span>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
              {(
                [
                  'top-split',
                  'top-right',
                  'top-left',
                  'bottom-right',
                  'bottom-left',
                  'circle-top-right',
                ] as CameraPresetId[]
              ).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => handlePresetClick(key)}
                  className={`min-h-[36px] px-2.5 py-1.5 rounded-lg text-[11px] font-medium border truncate text-left transition-colors ${
                    preset === key
                      ? 'bg-[#E11D48]/15 border-[#E11D48] text-rose-100'
                      : 'bg-[#161B26] border-[#252E40] text-slate-300 hover:bg-[#1C2332]'
                  }`}
                >
                  {CAMERA_PRESET_LABELS[key]}
                </button>
              ))}
            </div>
          </div>

          {/* Corner Radius */}
          <label className="block space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-slate-300">Redondeado de esquina</span>
              <span className="font-mono-tabular text-slate-200">{borderRadius}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={50}
              value={borderRadius}
              onChange={(e) => setBorderRadius(Number(e.target.value))}
              className="studio-range w-full"
            />
          </label>

          {/* Time Trim Controls */}
          <div className="p-3 rounded-xl bg-[#161B26] border border-[#222A3A] space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-200 flex items-center gap-1.5">
                <Scissors className="w-3.5 h-3.5 text-amber-400" />
                <span>Recorte de tiempo</span>
              </span>
              <span className="font-mono-tabular text-slate-300">
                {trimStart.toFixed(1)}s – {(trimStart + duration).toFixed(1)}s ({duration.toFixed(1)}s)
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">Empieza en (seg)</span>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, maxSourceDur - 0.5)}
                  step={0.1}
                  value={trimStart}
                  onChange={(e) => {
                    const nextStart = Number(e.target.value);
                    setTrimStart(nextStart);
                    setDuration((d) => Math.min(d, Math.max(0.5, maxSourceDur - nextStart)));
                  }}
                  className="studio-range w-full"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-slate-400">Duración (seg)</span>
                <input
                  type="range"
                  min={0.5}
                  max={Math.max(0.5, maxSourceDur - trimStart)}
                  step={0.1}
                  value={duration}
                  onChange={(e) => setDuration(Number(e.target.value))}
                  className="studio-range w-full"
                />
              </label>
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="shrink-0 flex items-center justify-end gap-2 px-4 py-3 border-t border-[#1E2430] bg-[#10141C]">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] px-4 py-2 rounded-xl bg-[#1A2130] hover:bg-[#232C40] text-xs font-medium text-slate-200"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() =>
              onConfirm({
                preset,
                cropZoom,
                cropX,
                cropY,
                borderRadius,
                trimStart,
                duration,
              })
            }
            className="min-h-[42px] flex items-center gap-1.5 px-5 py-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white transition-colors"
          >
            <Check className="w-4 h-4" />
            <span>Aplicar y montar cámara</span>
          </button>
        </div>
      </div>
    </div>
  );
};
