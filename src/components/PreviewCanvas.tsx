import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Expand,
  Link2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { AspectOrientation, EditorLayer } from '../types/editor';
import {
  getPreviewDimensions,
  LoadedMediaMap,
  renderFrameAtTime,
} from '../utils/canvasRenderer';

interface PreviewCanvasProps {
  layers: EditorLayer[];
  orientation: AspectOrientation;
  currentTime: number;
  currentTimeRef: React.MutableRefObject<number>;
  totalDuration: number;
  isPlaying: boolean;
  selectedLayerId: string | null;
  mediaMap: LoadedMediaMap;
  mediaVersion: number;
  showSafeZones: boolean;
  isTheaterMode: boolean;
  subscribePlaybackTick: (fn: (t: number) => void) => () => void;
  subscribeDrawRequest: (fn: () => void) => () => void;
  onToggleSafeZones: () => void;
  onToggleTheaterMode: () => void;
  onTogglePlay: () => void;
  onSeek: (time: number) => void;
  onSelectLayer: (id: string | null) => void;
  onUpdateLayer: (id: string, patch: Partial<EditorLayer>) => void;
  onOpenAutoLink?: () => void;
}

function formatTimecode(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

export const PreviewCanvas: React.FC<PreviewCanvasProps> = React.memo(({
  layers,
  orientation,
  currentTime,
  currentTimeRef,
  totalDuration,
  isPlaying,
  selectedLayerId,
  mediaMap,
  mediaVersion,
  showSafeZones,
  isTheaterMode,
  subscribePlaybackTick,
  subscribeDrawRequest,
  onToggleSafeZones,
  onToggleTheaterMode,
  onTogglePlay,
  onSeek,
  onSelectLayer,
  onUpdateLayer,
  onOpenAutoLink,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const rangeRef = useRef<HTMLInputElement | null>(null);
  const timecodeRef = useRef<HTMLSpanElement | null>(null);

  const [boxSize, setBoxSize] = useState<{ width: number; height: number } | null>(null);
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragStateRef = useRef<
    | {
        layerId: string;
        mode: 'move';
        startClientX: number;
        startClientY: number;
        originX: number;
        originY: number;
      }
    | {
        layerId: string;
        mode: 'nw' | 'ne' | 'sw' | 'se';
        isMediaCrop: boolean;
        startClientX: number;
        startClientY: number;
        originX: number;
        originY: number;
        originW: number;
        originH: number;
        originCropLeft: number;
        originCropRight: number;
        originCropTop: number;
        originCropBottom: number;
      }
    | {
        layerId: string;
        mode: 'pinch';
        startDist: number;
        startMidX: number;
        startMidY: number;
        originX: number;
        originY: number;
        originW: number;
        originH: number;
      }
    | null
  >(null);
  const [isDragging, setIsDragging] = useState(false);

  const { width: baseW, height: baseH } = getPreviewDimensions(orientation);

  // Measure available stage container and fit exact 9:16 or 16:9 pixel dimensions
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const computeFit = () => {
      const pad = window.innerWidth >= 640 ? 24 : 12;
      const availW = Math.max(120, el.clientWidth - pad);
      const availH = Math.max(120, el.clientHeight - pad);
      if (el.clientWidth === 0 || el.clientHeight === 0) return;

      const targetRatio = orientation === 'vertical' ? 9 / 16 : 16 / 9;
      let fitW = availW;
      let fitH = fitW / targetRatio;
      if (fitH > availH) {
        fitH = availH;
        fitW = fitH * targetRatio;
      }
      setBoxSize({
        width: Math.floor(fitW),
        height: Math.floor(fitH),
      });
    };

    computeFit();
    const ro = new ResizeObserver(() => computeFit());
    ro.observe(el);
    return () => ro.disconnect();
  }, [orientation, isTheaterMode]);

  // Reset cached 2D context when canvas resolution changes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    ctxRef.current = canvas.getContext('2d', { alpha: false, desynchronized: true });
  }, [baseW, baseH]);

  // Keep latest render parameters in refs for smooth zero-react-render 60fps loop
  const renderParamsRef = useRef({
    baseW,
    baseH,
    layers,
    mediaMap,
    selectedLayerId,
    showSafeZones,
    isPlaying,
  });
  renderParamsRef.current = {
    baseW,
    baseH,
    layers,
    mediaMap,
    selectedLayerId,
    showSafeZones,
    isPlaying,
  };

  const drawFrameAt = useCallback((t: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx =
      ctxRef.current || canvas.getContext('2d', { alpha: false, desynchronized: true });
    if (!ctx) return;
    ctxRef.current = ctx;

    const p = renderParamsRef.current;
    renderFrameAtTime(ctx, p.baseW, p.baseH, p.layers, p.mediaMap, t, {
      selectedLayerId: p.selectedLayerId,
      showSelectionBox: !p.isPlaying,
      showSafeZones: p.showSafeZones,
      isPlaying: p.isPlaying,
    });
  }, []);

  // Direct draw subscription (e.g. when a paused video finishes seeking/loading)
  useEffect(() => {
    return subscribeDrawRequest(() => {
      if (!renderParamsRef.current.isPlaying) {
        drawFrameAt(currentTimeRef.current);
      }
    });
  }, [subscribeDrawRequest, drawFrameAt, currentTimeRef]);

  // Direct playback DOM + canvas tick paced to 30fps (prevents GPU saturation with 3+ layers)
  useEffect(() => {
    if (!isPlaying) return;

    let lastDrawMs = 0;
    const syncUiAndDraw = (t: number) => {
      const now = performance.now();
      if (now - lastDrawMs >= 32) {
        lastDrawMs = now;
        drawFrameAt(t);
        if (rangeRef.current) {
          rangeRef.current.value = String(t);
        }
        if (timecodeRef.current) {
          timecodeRef.current.textContent = formatTimecode(t);
        }
      }
    };

    lastDrawMs = performance.now();
    drawFrameAt(currentTimeRef.current);
    if (rangeRef.current) rangeRef.current.value = String(currentTimeRef.current);
    if (timecodeRef.current) timecodeRef.current.textContent = formatTimecode(currentTimeRef.current);
    return subscribePlaybackTick(syncUiAndDraw);
  }, [isPlaying, subscribePlaybackTick, drawFrameAt, currentTimeRef]);

  // Immediate render when paused or when layers/selection/guides/orientation change
  useEffect(() => {
    if (isPlaying) return;
    drawFrameAt(currentTime);
    if (rangeRef.current) {
      rangeRef.current.value = String(Math.min(currentTime, totalDuration));
    }
    if (timecodeRef.current) {
      timecodeRef.current.textContent = formatTimecode(currentTime);
    }
  }, [
    isPlaying,
    baseW,
    baseH,
    layers,
    mediaMap,
    mediaVersion,
    currentTime,
    totalDuration,
    selectedLayerId,
    showSafeZones,
    drawFrameAt,
  ]);

  const getCanvasCoordsPct = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { xPct: 50, yPct: 50 };
    const rect = canvas.getBoundingClientRect();
    const xPct = ((clientX - rect.left) / rect.width) * 100;
    const yPct = ((clientY - rect.top) / rect.height) * 100;
    return { xPct, yPct };
  };

  const hitTestLayer = (xPct: number, yPct: number): EditorLayer | null => {
    const t = currentTimeRef.current;
    for (const layer of layers) {
      if (!layer.visible || layer.kind === 'audio' || layer.locked) continue;
      if (t < layer.startTime || t > layer.startTime + layer.duration) {
        continue;
      }
      const halfW = layer.width / 2;
      const halfH = layer.height / 2;
      if (
        xPct >= layer.x - halfW &&
        xPct <= layer.x + halfW &&
        yPct >= layer.y - halfH &&
        yPct <= layer.y + halfH
      ) {
        return layer;
      }
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    const t = currentTimeRef.current;
    const isLayerActive = (l: EditorLayer | undefined): l is EditorLayer =>
      Boolean(
        l &&
          l.visible &&
          l.kind !== 'audio' &&
          !l.locked &&
          t >= l.startTime &&
          t <= l.startTime + l.duration
      );

    // 2 fingers: pinch-to-zoom (scales layer width/height proportionally & pans midpoint)
    if (activePointersRef.current.size === 2) {
      const pts = Array.from(activePointersRef.current.values());
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const { xPct: midXPct, yPct: midYPct } = getCanvasCoordsPct(midX, midY);

      const selected = layers.find((l) => l.id === selectedLayerId);
      const target = isLayerActive(selected) ? selected : hitTestLayer(midXPct, midYPct);
      if (target) {
        if (target.id !== selectedLayerId) {
          onSelectLayer(target.id);
        }
        dragStateRef.current = {
          layerId: target.id,
          mode: 'pinch',
          startDist: Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)),
          startMidX: midX,
          startMidY: midY,
          originX: target.x,
          originY: target.y,
          originW: target.width,
          originH: target.height,
        };
        setIsDragging(true);
      }
      return;
    }

    if (activePointersRef.current.size > 2) return;

    const { xPct, yPct } = getCanvasCoordsPct(e.clientX, e.clientY);
    const selected = layers.find((l) => l.id === selectedLayerId);
    if (isLayerActive(selected)) {
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const leftPx = ((selected.x - selected.width / 2) / 100) * rect.width;
      const rightPx = ((selected.x + selected.width / 2) / 100) * rect.width;
      const topPx = ((selected.y - selected.height / 2) / 100) * rect.height;
      const bottomPx = ((selected.y + selected.height / 2) / 100) * rect.height;

      const corners: Array<{ mode: 'nw' | 'ne' | 'sw' | 'se'; x: number; y: number }> = [
        { mode: 'nw', x: leftPx, y: topPx },
        { mode: 'ne', x: rightPx, y: topPx },
        { mode: 'sw', x: leftPx, y: bottomPx },
        { mode: 'se', x: rightPx, y: bottomPx },
      ];

      const layerPxW = Math.abs(rightPx - leftPx);
      const layerPxH = Math.abs(bottomPx - topPx);
      const hitRadius = Math.min(26, Math.max(12, Math.min(layerPxW, layerPxH) * 0.32));

      let bestCorner: 'nw' | 'ne' | 'sw' | 'se' | null = null;
      let bestDist = hitRadius;
      for (const c of corners) {
        const dist = Math.hypot(px - c.x, py - c.y);
        if (dist <= bestDist) {
          bestDist = dist;
          bestCorner = c.mode;
        }
      }

      if (bestCorner) {
        const isMediaCrop =
          selected.kind === 'video' || selected.kind === 'camera' || selected.kind === 'image';
        dragStateRef.current = {
          layerId: selected.id,
          mode: bestCorner,
          isMediaCrop,
          startClientX: e.clientX,
          startClientY: e.clientY,
          originX: selected.x,
          originY: selected.y,
          originW: selected.width,
          originH: selected.height,
          originCropLeft: selected.cropLeft ?? 0,
          originCropRight: selected.cropRight ?? 0,
          originCropTop: selected.cropTop ?? 0,
          originCropBottom: selected.cropBottom ?? 0,
        };
        setIsDragging(true);
        return;
      }
    }

    const hit = hitTestLayer(xPct, yPct);
    if (hit) {
      onSelectLayer(hit.id);
      dragStateRef.current = {
        layerId: hit.id,
        mode: 'move',
        startClientX: e.clientX,
        startClientY: e.clientY,
        originX: hit.x,
        originY: hit.y,
      };
      setIsDragging(true);
    } else {
      onSelectLayer(null);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    const drag = dragStateRef.current;
    const canvas = canvasRef.current;
    if (!drag || !canvas) return;
    const rect = canvas.getBoundingClientRect();

    if (drag.mode === 'pinch') {
      if (activePointersRef.current.size < 2) return;
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      const scale = dist / drag.startDist;
      const minScale = Math.max(8 / drag.originW, 8 / drag.originH);
      const maxScale = Math.min(400 / drag.originW, 400 / drag.originH);
      const clampedScale = Math.max(minScale, Math.min(maxScale, scale));

      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const dMidXPct = ((midX - drag.startMidX) / rect.width) * 100;
      const dMidYPct = ((midY - drag.startMidY) / rect.height) * 100;

      onUpdateLayer(drag.layerId, {
        x: Math.round((drag.originX + dMidXPct) * 100) / 100,
        y: Math.round((drag.originY + dMidYPct) * 100) / 100,
        width: Math.round(drag.originW * clampedScale * 100) / 100,
        height: Math.round(drag.originH * clampedScale * 100) / 100,
      });
      return;
    }

    const dxPct = ((e.clientX - drag.startClientX) / rect.width) * 100;
    const dyPct = ((e.clientY - drag.startClientY) / rect.height) * 100;

    if (drag.mode === 'move') {
      onUpdateLayer(drag.layerId, {
        x: Math.round((drag.originX + dxPct) * 10) / 10,
        y: Math.round((drag.originY + dyPct) * 10) / 10,
      });
      return;
    }

    const originLeft = drag.originX - drag.originW / 2;
    const originRight = drag.originX + drag.originW / 2;
    const originTop = drag.originY - drag.originH / 2;
    const originBottom = drag.originY + drag.originH / 2;

    if (!drag.isMediaCrop) {
      const minSize = 6;
      let left = originLeft;
      let right = originRight;
      let top = originTop;
      let bottom = originBottom;

      if (drag.mode === 'nw' || drag.mode === 'sw') {
        left = Math.min(originRight - minSize, originLeft + dxPct);
      }
      if (drag.mode === 'ne' || drag.mode === 'se') {
        right = Math.max(originLeft + minSize, originRight + dxPct);
      }
      if (drag.mode === 'nw' || drag.mode === 'ne') {
        top = Math.min(originBottom - minSize, originTop + dyPct);
      }
      if (drag.mode === 'sw' || drag.mode === 'se') {
        bottom = Math.max(originTop + minSize, originBottom + dyPct);
      }

      onUpdateLayer(drag.layerId, {
        x: Math.round(((left + right) / 2) * 10) / 10,
        y: Math.round(((top + bottom) / 2) * 10) / 10,
        width: Math.max(minSize, Math.round((right - left) * 10) / 10),
        height: Math.max(minSize, Math.round((bottom - top) * 10) / 10),
      });
      return;
    }

    // 1-finger corner handles on media layers: pure edge crop (no zooming/scaling)
    const originVisFracX = Math.max(
      0.05,
      (100 - drag.originCropLeft - drag.originCropRight) / 100
    );
    const originVisFracY = Math.max(
      0.05,
      (100 - drag.originCropTop - drag.originCropBottom) / 100
    );
    const fullW = drag.originW / originVisFracX;
    const fullH = drag.originH / originVisFracY;

    const uncroppedLeft = originLeft - (drag.originCropLeft / 100) * fullW;
    const uncroppedRight = originRight + (drag.originCropRight / 100) * fullW;
    const uncroppedTop = originTop - (drag.originCropTop / 100) * fullH;
    const uncroppedBottom = originBottom + (drag.originCropBottom / 100) * fullH;

    const minVisW = Math.max(5, fullW * 0.06);
    const minVisH = Math.max(5, fullH * 0.06);

    let left = originLeft;
    let right = originRight;
    let top = originTop;
    let bottom = originBottom;
    let cropLeft = drag.originCropLeft;
    let cropRight = drag.originCropRight;
    let cropTop = drag.originCropTop;
    let cropBottom = drag.originCropBottom;

    if (drag.mode === 'nw' || drag.mode === 'sw') {
      left = Math.max(uncroppedLeft, Math.min(originRight - minVisW, originLeft + dxPct));
      cropLeft = Math.max(0, Math.min(94, ((left - uncroppedLeft) / fullW) * 100));
    }
    if (drag.mode === 'ne' || drag.mode === 'se') {
      right = Math.min(uncroppedRight, Math.max(originLeft + minVisW, originRight + dxPct));
      cropRight = Math.max(0, Math.min(94, ((uncroppedRight - right) / fullW) * 100));
    }
    if (drag.mode === 'nw' || drag.mode === 'ne') {
      top = Math.max(uncroppedTop, Math.min(originBottom - minVisH, originTop + dyPct));
      cropTop = Math.max(0, Math.min(94, ((top - uncroppedTop) / fullH) * 100));
    }
    if (drag.mode === 'sw' || drag.mode === 'se') {
      bottom = Math.min(uncroppedBottom, Math.max(originTop + minVisH, originBottom + dyPct));
      cropBottom = Math.max(0, Math.min(94, ((uncroppedBottom - bottom) / fullH) * 100));
    }

    onUpdateLayer(drag.layerId, {
      x: Math.round(((left + right) / 2) * 100) / 100,
      y: Math.round(((top + bottom) / 2) * 100) / 100,
      width: Math.round((right - left) * 100) / 100,
      height: Math.round((bottom - top) * 100) / 100,
      cropLeft: Math.round(cropLeft * 100) / 100,
      cropRight: Math.round(cropRight * 100) / 100,
      cropTop: Math.round(cropTop * 100) / 100,
      cropBottom: Math.round(cropBottom * 100) / 100,
    });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (canvasRef.current) {
      try {
        canvasRef.current.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    if (activePointersRef.current.size === 0 || dragStateRef.current?.mode === 'pinch') {
      dragStateRef.current = null;
      if (activePointersRef.current.size === 0) {
        setIsDragging(false);
      }
    }
  };

  return (
    <div className="flex flex-col h-full bg-[#090B0F] select-none">
      {/* Canvas Stage */}
      <div
        ref={stageRef}
        className="relative flex-1 min-h-0 flex items-center justify-center p-1.5 sm:p-3 overflow-hidden"
      >
        <div
          style={
            boxSize
              ? { width: `${boxSize.width}px`, height: `${boxSize.height}px` }
              : undefined
          }
          className={`relative flex items-center justify-center rounded-lg overflow-hidden border border-[#252C3B] bg-black shadow-2xl ${
            !boxSize
              ? orientation === 'vertical'
                ? 'h-full aspect-[9/16]'
                : 'w-full aspect-[16/9]'
              : ''
          }`}
        >
          <canvas
            ref={canvasRef}
            width={baseW}
            height={baseH}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className={`w-full h-full block touch-none ${
              isDragging ? 'cursor-grabbing' : 'cursor-grab'
            }`}
          />

          {layers.length === 0 && onOpenAutoLink && (
            <div className="absolute inset-0 flex flex-col items-center justify-center p-4 text-center bg-black/45">
              <div className="max-w-[260px] space-y-2.5">
                <div className="w-10 h-10 mx-auto rounded-xl bg-[#E11D48]/15 border border-[#E11D48]/40 flex items-center justify-center">
                  <Sparkles className="w-5 h-5 text-rose-400" />
                </div>
                <p className="text-xs sm:text-sm font-semibold text-white leading-snug">
                  Clips automáticos desde Kick, YouTube o Twitch
                </p>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Pega un enlace para extraer momentos y acomodar la cámara + videojuego al instante.
                </p>
                <button
                  type="button"
                  onClick={onOpenAutoLink}
                  className="min-h-[40px] w-full px-3.5 py-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 transition-colors shadow-lg"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span>Pegar link y sacar clips</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Transport Bar */}
      <div className="shrink-0 flex items-center gap-2 sm:gap-3 px-3 py-2 border-t border-[#1D222D] bg-[#10141C]">
        <button
          type="button"
          onClick={onTogglePlay}
          className="min-h-[40px] min-w-[40px] sm:min-h-[36px] sm:min-w-[36px] flex items-center justify-center rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] text-white transition-colors shrink-0"
          aria-label={isPlaying ? 'Pausar previsualización' : 'Reproducir previsualización'}
        >
          {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
        </button>

        <button
          type="button"
          onClick={() => onSeek(0)}
          className="min-h-[40px] min-w-[40px] sm:min-h-[36px] sm:min-w-[36px] flex items-center justify-center rounded-lg bg-[#1A202C] hover:bg-[#242C3D] text-slate-300 transition-colors shrink-0"
          title="Volver al inicio"
          aria-label="Volver al inicio"
        >
          <RotateCcw className="w-4 h-4" />
        </button>

        <div className="flex-1 flex items-center gap-2 min-w-0">
          <input
            ref={rangeRef}
            type="range"
            min={0}
            max={Math.max(0.1, totalDuration)}
            step={0.05}
            defaultValue={Math.min(currentTime, totalDuration)}
            onChange={(e) => onSeek(Number(e.target.value))}
            className="studio-range flex-1 min-w-0 cursor-pointer"
            aria-label="Línea de tiempo de previsualización"
          />
          <span className="font-mono-tabular text-xs text-slate-300 whitespace-nowrap shrink-0">
            <span ref={timecodeRef}>{formatTimecode(currentTime)}</span>{' '}
            <span className="text-slate-500">/</span> {formatTimecode(totalDuration)}
          </span>
        </div>

        <button
          type="button"
          onClick={onToggleSafeZones}
          className={`hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            showSafeZones
              ? 'bg-[#252C3B] text-white'
              : 'text-slate-400 hover:text-white hover:bg-[#1A202C]'
          }`}
          title="Mostrar zona segura para Reels/TikTok/Shorts"
        >
          <ShieldCheck className="w-3.5 h-3.5" />
          <span>Guías</span>
        </button>

        {selectedLayerId && !isTheaterMode && (
          <button
            type="button"
            onClick={() =>
              onUpdateLayer(selectedLayerId, {
                x: 50,
                y: 50,
                width: 100,
                height: 100,
                cropLeft: 0,
                cropRight: 0,
                cropTop: 0,
                cropBottom: 0,
              })
            }
            className="hidden md:flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-400 hover:text-white hover:bg-[#1A202C] transition-colors whitespace-nowrap shrink-0"
            title="Ajustar capa a pantalla completa"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            <span>Llenar</span>
          </button>
        )}

        <button
          type="button"
          onClick={onToggleTheaterMode}
          className={`min-h-[36px] flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            isTheaterMode
              ? 'bg-[#E11D48]/20 text-rose-200 border border-[#E11D48]/40'
              : 'bg-[#1A202C] text-slate-300 hover:text-white hover:bg-[#242C3D]'
          }`}
          title={isTheaterMode ? 'Salir de vista ampliada (Esc)' : 'Ver producción en grande'}
          aria-label={isTheaterMode ? 'Salir de vista ampliada' : 'Ver producción en grande'}
        >
          {isTheaterMode ? (
            <Minimize2 className="w-3.5 h-3.5" />
          ) : (
            <Expand className="w-3.5 h-3.5" />
          )}
          <span className="hidden sm:inline">{isTheaterMode ? 'Volver' : 'Ver grande'}</span>
        </button>
      </div>
    </div>
  );
});
