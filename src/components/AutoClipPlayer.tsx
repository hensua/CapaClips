import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import { AspectOrientation, EditorLayer } from '../types/editor';
import {
  getPreviewDimensions,
  LoadedMediaMap,
  renderFrameAtTime,
} from '../utils/canvasRenderer';

interface AutoClipPlayerProps {
  layers: EditorLayer[];
  orientation: AspectOrientation;
  duration: number;
}

function formatTimecode(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = Math.floor(s % 60);
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export const AutoClipPlayer: React.FC<AutoClipPlayerProps> = ({
  layers,
  orientation,
  duration,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const mediaContainerRef = useRef<HTMLDivElement | null>(null);
  const videoPoolRef = useRef<Map<string, HTMLVideoElement>>(new Map());
  const imagePoolRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const fallbackFramesRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const rangeRef = useRef<HTMLInputElement | null>(null);
  const timeRef = useRef<HTMLSpanElement | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [mediaVersion, setMediaVersion] = useState(0);

  const currentTimeRef = useRef(0);
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const isMutedRef = useRef(isMuted);
  isMutedRef.current = isMuted;
  const layersRef = useRef(layers);
  layersRef.current = layers;

  const totalDuration = Math.max(1, duration);

  const mediaMap: LoadedMediaMap = useMemo(
    () => ({
      videos: videoPoolRef.current,
      images: imagePoolRef.current,
      fallbackFrames: fallbackFramesRef.current,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layers, mediaVersion]
  );

  const drawNow = useCallback(
    (t: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dims = getPreviewDimensions(orientation);
      if (canvas.width !== dims.width || canvas.height !== dims.height) {
        canvas.width = dims.width;
        canvas.height = dims.height;
        ctxRef.current = canvas.getContext('2d', { alpha: false, desynchronized: true });
      }
      const ctx =
        ctxRef.current ||
        (ctxRef.current = canvas.getContext('2d', { alpha: false, desynchronized: true }));
      if (!ctx) return;
      renderFrameAtTime(ctx, dims.width, dims.height, layersRef.current, mediaMap, t, {
        isPlaying: isPlayingRef.current,
      });
    },
    [orientation, mediaMap]
  );

  const snapshotFallback = useCallback((layerId: string, vid: HTMLVideoElement) => {
    if (vid.readyState < 2 || !vid.videoWidth || !vid.videoHeight) return;
    let snap = fallbackFramesRef.current.get(layerId);
    if (!snap) {
      snap = document.createElement('canvas');
      fallbackFramesRef.current.set(layerId, snap);
    }
    const maxW = 480;
    const scale = vid.videoWidth > maxW ? maxW / vid.videoWidth : 1;
    const tw = Math.max(2, Math.round(vid.videoWidth * scale));
    const th = Math.max(2, Math.round(vid.videoHeight * scale));
    if (snap.width !== tw || snap.height !== th) {
      snap.width = tw;
      snap.height = th;
    }
    const sctx = snap.getContext('2d', { alpha: false });
    if (sctx) sctx.drawImage(vid, 0, 0, tw, th);
  }, []);

  // Reset to 0 when layers identity changes (switching clip)
  const clipSignature = layers.map((l) => `${l.id}:${l.mediaUrl || ''}`).join('|');
  useEffect(() => {
    setIsPlaying(false);
    currentTimeRef.current = 0;
    setCurrentTime(0);
    if (rangeRef.current) rangeRef.current.value = '0';
    if (timeRef.current) {
      timeRef.current.textContent = `${formatTimecode(0)} / ${formatTimecode(totalDuration)}`;
    }
  }, [clipSignature, totalDuration]);

  // Mount video elements for active clip layers
  useEffect(() => {
    const activeIds = new Set(layers.map((l) => l.id));
    const container = mediaContainerRef.current;

    const detach = (el: HTMLVideoElement) => {
      el.onerror = null;
      el.onloadeddata = null;
      el.onseeked = null;
      el.oncanplay = null;
      el.pause();
      el.removeAttribute('src');
      el.load();
      el.remove();
    };

    videoPoolRef.current.forEach((el, id) => {
      if (!activeIds.has(id)) {
        detach(el);
        videoPoolRef.current.delete(id);
        fallbackFramesRef.current.delete(id);
      }
    });

    imagePoolRef.current.forEach((_img, id) => {
      if (!activeIds.has(id)) {
        imagePoolRef.current.delete(id);
      }
    });

    for (const layer of layers) {
      if (layer.kind === 'image' && layer.mediaUrl) {
        const existingImg = imagePoolRef.current.get(layer.id);
        if (!existingImg || existingImg.dataset.url !== layer.mediaUrl) {
          const img = new Image();
          if (!layer.mediaUrl.startsWith('blob:') && !layer.mediaUrl.startsWith('data:')) {
            img.crossOrigin = 'anonymous';
          }
          img.dataset.url = layer.mediaUrl;
          img.onload = () => {
            setMediaVersion((v) => v + 1);
            drawNow(currentTimeRef.current);
          };
          img.src = layer.mediaUrl;
          imagePoolRef.current.set(layer.id, img);
        }
        continue;
      }

      if (!layer.mediaUrl || (layer.kind !== 'video' && layer.kind !== 'camera')) continue;
      const existing = videoPoolRef.current.get(layer.id);
      if (!existing || existing.dataset.url !== layer.mediaUrl) {
        if (existing) detach(existing);
        const vid = document.createElement('video');
        vid.playsInline = true;
        vid.setAttribute('playsinline', '');
        vid.setAttribute('webkit-playsinline', '');
        vid.muted = true;
        vid.preload = 'auto';
        vid.dataset.url = layer.mediaUrl;
        vid.src = layer.mediaUrl;

        vid.onerror = () => {
          // Gracefully ignore missing/expired preview video sources
        };
        vid.onloadeddata = () => {
          snapshotFallback(layer.id, vid);
          setMediaVersion((v) => v + 1);
          drawNow(currentTimeRef.current);
        };
        vid.oncanplay = () => {
          snapshotFallback(layer.id, vid);
          drawNow(currentTimeRef.current);
        };
        vid.onseeked = () => {
          snapshotFallback(layer.id, vid);
          drawNow(currentTimeRef.current);
        };

        if (container) container.appendChild(vid);
        vid.load();
        videoPoolRef.current.set(layer.id, vid);
      }
    }
  }, [layers, drawNow, snapshotFallback]);

  useEffect(() => {
    const pool = videoPoolRef.current;
    const imgPool = imagePoolRef.current;
    return () => {
      pool.forEach((v) => {
        v.pause();
        v.removeAttribute('src');
        v.load();
        v.remove();
      });
      pool.clear();
      imgPool.clear();
    };
  }, []);

  const syncElements = useCallback(
    (t: number, playing: boolean, forceSeek = false) => {
      for (const layer of layersRef.current) {
        if (layer.kind !== 'video' && layer.kind !== 'camera') continue;
        const vid = videoPoolRef.current.get(layer.id);
        if (!vid) continue;
        const muted = isMutedRef.current || layer.muted;
        if (vid.muted !== muted) vid.muted = muted;
        const vol = muted ? 0 : Math.max(0, Math.min(1, layer.volume));
        if (Math.abs(vid.volume - vol) > 0.01) vid.volume = vol;

        const target = Math.max(0, t - layer.startTime + (layer.trimStart || 0));
        const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : totalDuration;
        const clamped = Math.min(Math.max(0, dur - 0.05), target);

        if (playing) {
          if (vid.readyState >= 1 && !vid.seeking) {
            const drift = Math.abs(clamped - vid.currentTime);
            if (drift > (forceSeek ? 0.2 : 1.2)) {
              vid.currentTime = clamped;
            }
          }
          if (vid.paused) {
            vid.play().catch(() => {
              if (!vid.muted) {
                vid.muted = true;
                vid.play().catch(() => {});
              }
            });
          }
        } else {
          if (!vid.paused) vid.pause();
          if (vid.readyState >= 1 && !vid.seeking && Math.abs(vid.currentTime - clamped) > 0.06) {
            snapshotFallback(layer.id, vid);
            vid.currentTime = clamped;
          }
        }
      }
    },
    [totalDuration, snapshotFallback]
  );

  // Redraw when layers or mute change while paused
  useEffect(() => {
    syncElements(currentTimeRef.current, isPlayingRef.current, false);
    drawNow(currentTimeRef.current);
  }, [layers, orientation, isMuted, syncElements, drawNow]);

  // 60fps playback loop
  useEffect(() => {
    if (!isPlaying) {
      syncElements(currentTimeRef.current, false, false);
      drawNow(currentTimeRef.current);
      return;
    }

    let rafId = 0;
    let lastTs = performance.now();
    let lastSyncMs = lastTs;

    syncElements(currentTimeRef.current, true, true);

    const tick = (now: number) => {
      const dt = Math.min(0.25, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;

      let next = currentTimeRef.current + dt;
      // Lock clock to unmuted audio/video leader if playing smoothly
      for (const l of layersRef.current) {
        if (l.kind !== 'video' && l.kind !== 'camera') continue;
        const vid = videoPoolRef.current.get(l.id);
        if (vid && !vid.paused && !vid.seeking && vid.readyState >= 2) {
          const mediaT = l.startTime + (vid.currentTime - (l.trimStart || 0));
          if (Math.abs(mediaT - currentTimeRef.current) < 1.2) {
            next = mediaT;
          }
          break;
        }
      }

      if (next >= totalDuration) {
        currentTimeRef.current = 0;
        setCurrentTime(0);
        setIsPlaying(false);
        if (rangeRef.current) rangeRef.current.value = '0';
        if (timeRef.current) {
          timeRef.current.textContent = `${formatTimecode(0)} / ${formatTimecode(totalDuration)}`;
        }
        syncElements(0, false, true);
        drawNow(0);
        return;
      }

      currentTimeRef.current = next;
      if (rangeRef.current) rangeRef.current.value = String(next);
      if (timeRef.current) {
        timeRef.current.textContent = `${formatTimecode(next)} / ${formatTimecode(totalDuration)}`;
      }
      if (now - lastSyncMs >= 300) {
        lastSyncMs = now;
        syncElements(next, true, false);
      }
      drawNow(next);
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      videoPoolRef.current.forEach((v) => v.pause());
    };
  }, [isPlaying, totalDuration, syncElements, drawNow]);

  const handleTogglePlay = () => {
    if (!isPlayingRef.current) {
      if (currentTimeRef.current >= totalDuration - 0.08) {
        currentTimeRef.current = 0;
        setCurrentTime(0);
      }
      syncElements(currentTimeRef.current, true, true);
      setIsPlaying(true);
    } else {
      setIsPlaying(false);
      setCurrentTime(currentTimeRef.current);
      syncElements(currentTimeRef.current, false, false);
    }
  };

  const handleSeek = (t: number) => {
    const clamped = Math.max(0, Math.min(totalDuration, t));
    currentTimeRef.current = clamped;
    setCurrentTime(clamped);
    if (rangeRef.current) rangeRef.current.value = String(clamped);
    if (timeRef.current) {
      timeRef.current.textContent = `${formatTimecode(clamped)} / ${formatTimecode(totalDuration)}`;
    }
    syncElements(clamped, isPlayingRef.current, true);
    drawNow(clamped);
  };

  return (
    <div className="flex flex-col items-center gap-3 w-full">
      <div
        onClick={handleTogglePlay}
        className={`relative w-full overflow-hidden rounded-xl bg-black border border-[#232A3A] cursor-pointer flex items-center justify-center ${
          orientation === 'vertical'
            ? 'max-w-[320px] aspect-[9/16]'
            : 'max-w-full aspect-video'
        }`}
      >
        <canvas ref={canvasRef} className="w-full h-full object-contain block" />
        {!isPlaying && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/20 transition-opacity">
            <span className="w-12 h-12 rounded-full bg-[#E11D48] text-white flex items-center justify-center shadow-lg">
              <Play className="w-5 h-5 fill-current ml-0.5" />
            </span>
          </div>
        )}
      </div>

      {/* Simple playback controls — zero editing clutter */}
      <div className="w-full max-w-[420px] flex items-center gap-2.5 px-3 py-2 rounded-xl bg-[#131822] border border-[#222A3A]">
        <button
          type="button"
          onClick={handleTogglePlay}
          className="min-h-[34px] min-w-[34px] rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] text-white flex items-center justify-center shrink-0 transition-colors"
          aria-label={isPlaying ? 'Pausar' : 'Reproducir'}
        >
          {isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
        </button>

        <button
          type="button"
          onClick={() => handleSeek(0)}
          className="min-h-[34px] min-w-[34px] rounded-lg bg-[#1A2130] hover:bg-[#232D42] text-slate-300 flex items-center justify-center shrink-0 transition-colors"
          aria-label="Reiniciar clip"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>

        <input
          ref={rangeRef}
          type="range"
          min={0}
          max={totalDuration}
          step={0.05}
          defaultValue={currentTime}
          onChange={(e) => handleSeek(Number(e.target.value))}
          className="studio-range flex-1 min-w-0"
          aria-label="Posición del clip"
        />

        <span
          ref={timeRef}
          className="text-[11px] font-mono-tabular text-slate-300 whitespace-nowrap shrink-0"
        >
          {formatTimecode(currentTime)} / {formatTimecode(totalDuration)}
        </span>

        <button
          type="button"
          onClick={() => setIsMuted((m) => !m)}
          className="min-h-[34px] min-w-[34px] rounded-lg bg-[#1A2130] hover:bg-[#232D42] text-slate-300 flex items-center justify-center shrink-0 transition-colors"
          aria-label={isMuted ? 'Activar audio' : 'Silenciar'}
        >
          {isMuted ? <VolumeX className="w-3.5 h-3.5 text-rose-400" /> : <Volume2 className="w-3.5 h-3.5" />}
        </button>
      </div>

      {/* Off-screen un-occluded video decode pool */}
      <div
        ref={mediaContainerRef}
        className="fixed bottom-0 right-0 w-16 h-16 overflow-hidden opacity-[0.04] pointer-events-none z-10"
        aria-hidden="true"
      />
    </div>
  );
};
