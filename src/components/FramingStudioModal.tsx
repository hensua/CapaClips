import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Crop,
  Download,
  Gamepad2,
  Loader2,
  Maximize2,
  Monitor,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Trash2,
  User,
  Users,
  Volume2,
  VolumeX,
  Wand2,
  X,
} from 'lucide-react';
import {
  AspectOrientation,
  CamQuadrant,
  CreatorWatermark,
  DetectedLayoutResult,
  NormalizedCropBox,
  TempMediaItem,
} from '../types/editor';
import {
  buildAutoClipLayers,
  getDualCamPresetBoxes,
  getPresetBoxForQuadrant,
} from '../utils/autoLayoutDetector';
import { drawMediaFitted } from '../utils/canvasRenderer';
import { FastClipVideo } from './FastClipVideo';

type StudioTabMode = 'cam-corner' | 'multi-cam' | 'game-only' | 'full-cam';

interface FramingBoxEntry {
  id: string;
  label: string;
  role: 'camera' | 'game' | 'region';
  color: string;
  box: NormalizedCropBox;
}

export interface FramingStudioModalProps {
  isOpen: boolean;
  mode: 'candidate' | 'session';
  title: string;
  mediaUrl?: string;
  startTimeOffset?: number;
  endTimeOffset?: number;
  onStreamFatalError?: () => void;
  thumbnailUrl?: string;
  loading?: boolean;
  error?: string | null;
  onRetryLoad?: () => void;
  duration: number;
  sourceWidth?: number;
  sourceHeight?: number;
  initialLayout?: DetectedLayoutResult | null;
  orientation: AspectOrientation;
  activeWatermark?: CreatorWatermark | null;
  pageWatermark?: CreatorWatermark | null;
  onClose: () => void;
  onDownloadOriginal?: () => void;
  isDownloadingOriginal?: boolean;
  downloadProgress?: number;
  onResetAuto?: () => void;
  onSaveOnly?: (layout: DetectedLayoutResult) => void;
  onConfirmApply: (
    layout: DetectedLayoutResult,
    trim: { start: number; end: number; duration: number }
  ) => void;
}

const BOX_COLORS = ['#F43F5E', '#38BDF8', '#F59E0B', '#A855F7'];
const GAME_COLOR = '#10B981';

const DEFAULT_GAME_BOX: NormalizedCropBox = {
  left: 14,
  top: 6,
  width: 72,
  height: 88,
};

function clampBox(b: NormalizedCropBox): NormalizedCropBox {
  const width = Math.max(8, Math.min(100, Number(b.width.toFixed(1))));
  const height = Math.max(8, Math.min(100, Number(b.height.toFixed(1))));
  const left = Math.max(0, Math.min(100 - width, Number(b.left.toFixed(1))));
  const top = Math.max(0, Math.min(100 - height, Number(b.top.toFixed(1))));
  return { left, top, width, height };
}

function layoutToTabMode(layout?: DetectedLayoutResult | null): StudioTabMode {
  if (!layout) return 'cam-corner';
  if (layout.layoutType === 'dual-cam' || layout.layoutType === 'multi-cam') return 'multi-cam';
  if (layout.layoutType === 'game-only') return 'game-only';
  if (layout.layoutType === 'full-cam') return 'full-cam';
  return 'cam-corner';
}

function createInitialState(layout?: DetectedLayoutResult | null): {
  tabMode: StudioTabMode;
  camBox: NormalizedCropBox;
  gameBox: NormalizedCropBox;
  cameraSplitPercent: number;
  multiBoxes: NormalizedCropBox[];
  fullCamBox: NormalizedCropBox;
  gameOnlyBox: NormalizedCropBox;
} {
  const dualDefault = getDualCamPresetBoxes('side-by-side');
  const camDefault =
    layout?.cameraBox || getPresetBoxForQuadrant(layout?.quadrant || 'top-left');
  const multiCollected = [
    layout?.cameraBox,
    layout?.secondaryCameraBox,
    layout?.thirdCameraBox,
    layout?.fourthCameraBox,
  ].filter((b): b is NormalizedCropBox => Boolean(b));

  const multiBoxes =
    (layout?.layoutType === 'dual-cam' || layout?.layoutType === 'multi-cam') &&
    multiCollected.length >= 2
      ? multiCollected.slice(0, 4).map(clampBox)
      : [clampBox(dualDefault.primary), clampBox(dualDefault.secondary)];

  return {
    tabMode: layoutToTabMode(layout),
    camBox: clampBox(camDefault),
    gameBox: clampBox(layout?.gameBox || DEFAULT_GAME_BOX),
    cameraSplitPercent: Math.max(
      20,
      Math.min(65, Number(layout?.cameraSplitPercent) || 35)
    ),
    multiBoxes,
    fullCamBox: clampBox(
      layout?.layoutType === 'full-cam' && layout.cameraBox
        ? layout.cameraBox
        : { left: 18, top: 4, width: 64, height: 92 }
    ),
    gameOnlyBox: clampBox(
      layout?.layoutType === 'game-only' && layout.gameBox
        ? layout.gameBox
        : DEFAULT_GAME_BOX
    ),
  };
}

function formatSec(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rem = Math.floor(s % 60);
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export const FramingStudioModal: React.FC<FramingStudioModalProps> = ({
  isOpen,
  mode,
  title,
  mediaUrl,
  startTimeOffset,
  endTimeOffset,
  onStreamFatalError,
  thumbnailUrl,
  loading,
  error,
  onRetryLoad,
  duration,
  sourceWidth = 1280,
  sourceHeight = 720,
  initialLayout,
  orientation,
  activeWatermark,
  pageWatermark,
  onClose,
  onDownloadOriginal,
  isDownloadingOriginal,
  downloadProgress = 0,
  onResetAuto,
  onSaveOnly,
  onConfirmApply,
}) => {
  const [tabMode, setTabMode] = useState<StudioTabMode>('cam-corner');
  const [camBox, setCamBox] = useState<NormalizedCropBox>(() =>
    getPresetBoxForQuadrant('top-left')
  );
  const [gameBox, setGameBox] = useState<NormalizedCropBox>(DEFAULT_GAME_BOX);
  const [cameraSplitPercent, setCameraSplitPercent] = useState<number>(35);
  const [multiBoxes, setMultiBoxes] = useState<NormalizedCropBox[]>(() => {
    const d = getDualCamPresetBoxes('side-by-side');
    return [d.primary, d.secondary];
  });
  const [fullCamBox, setFullCamBox] = useState<NormalizedCropBox>({
    left: 18,
    top: 4,
    width: 64,
    height: 92,
  });
  const [gameOnlyBox, setGameOnlyBox] = useState<NormalizedCropBox>(DEFAULT_GAME_BOX);
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [previewOrientation, setPreviewOrientation] = useState<AspectOrientation>(orientation);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [videoDuration, setVideoDuration] = useState(Math.max(1, duration || 15));
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(Math.max(2, duration || 15));
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [videoDims, setVideoDims] = useState({
    w: sourceWidth || 1280,
    h: sourceHeight || 720,
  });
  const [wmLoadedTick, setWmLoadedTick] = useState(0);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const wmImageRef = useRef<HTMLImageElement | null>(null);
  const pageWmImageRef = useRef<HTMLImageElement | null>(null);
  const sourceStartOffset =
    typeof startTimeOffset === 'number' && Number.isFinite(startTimeOffset)
      ? Math.max(0, startTimeOffset)
      : 0;
  const sourceEndOffset =
    typeof endTimeOffset === 'number' && Number.isFinite(endTimeOffset)
      ? Math.max(sourceStartOffset + 2, endTimeOffset)
      : sourceStartOffset + Math.max(2, duration || 15);
  const dragRef = useRef<{
    index: number;
    kind: 'move' | 'nw' | 'ne' | 'sw' | 'se';
    startClientX: number;
    startClientY: number;
    startBox: NormalizedCropBox;
  } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const init = createInitialState(initialLayout);
    setTabMode(init.tabMode);
    setCamBox(init.camBox);
    setGameBox(init.gameBox);
    setCameraSplitPercent(init.cameraSplitPercent);
    setMultiBoxes(init.multiBoxes);
    setFullCamBox(init.fullCamBox);
    setGameOnlyBox(init.gameOnlyBox);
    setActiveIndex(0);
    setPreviewOrientation(orientation);
    setIsPlaying(false);
    setCurrentTime(0);
    const initialDuration = Math.max(
      2,
      Math.min(duration || 15, sourceEndOffset - sourceStartOffset)
    );
    setVideoDuration(initialDuration);
    setTrimStart(0);
    setTrimEnd(initialDuration);
    setVideoDims({
      w: sourceWidth || 1280,
      h: sourceHeight || 720,
    });
  }, [isOpen, initialLayout, orientation, duration, sourceEndOffset, sourceStartOffset, sourceWidth, sourceHeight]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.volume = volume;
  }, [volume]);

  useEffect(() => {
    if (!activeWatermark?.imageDataUrl) {
      wmImageRef.current = null;
      return;
    }
    const img = new Image();
    img.onload = () => {
      wmImageRef.current = img;
      setWmLoadedTick((t) => t + 1);
    };
    img.src = activeWatermark.imageDataUrl;
    return () => {
      wmImageRef.current = null;
    };
  }, [activeWatermark?.imageDataUrl]);

  useEffect(() => {
    if (!pageWatermark?.imageDataUrl) {
      pageWmImageRef.current = null;
      return;
    }
    const img = new Image();
    img.onload = () => {
      pageWmImageRef.current = img;
      setWmLoadedTick((t) => t + 1);
    };
    img.src = pageWatermark.imageDataUrl;
    return () => {
      pageWmImageRef.current = null;
    };
  }, [pageWatermark?.imageDataUrl]);

  const boxes: FramingBoxEntry[] = useMemo(() => {
    if (tabMode === 'cam-corner') {
      return [
        {
          id: 'cam',
          label: `Cámara (Arriba ${cameraSplitPercent}%)`,
          role: 'camera',
          color: BOX_COLORS[0],
          box: camBox,
        },
        {
          id: 'game',
          label: `Videojuego (Abajo ${100 - cameraSplitPercent}%)`,
          role: 'game',
          color: GAME_COLOR,
          box: gameBox,
        },
      ];
    }
    if (tabMode === 'multi-cam') {
      return multiBoxes.map((b, idx) => ({
        id: `multi-${idx}`,
        label: `Encuadre ${idx + 1}`,
        role: 'region',
        color: BOX_COLORS[idx % BOX_COLORS.length],
        box: b,
      }));
    }
    if (tabMode === 'game-only') {
      return [
        {
          id: 'game-only',
          label: 'Área del videojuego',
          role: 'game',
          color: GAME_COLOR,
          box: gameOnlyBox,
        },
      ];
    }
    return [
      {
        id: 'full-cam',
        label: 'Área de cámara / persona',
        role: 'camera',
        color: BOX_COLORS[0],
        box: fullCamBox,
      },
    ];
  }, [tabMode, camBox, gameBox, cameraSplitPercent, multiBoxes, gameOnlyBox, fullCamBox]);

  useEffect(() => {
    if (activeIndex >= boxes.length) {
      setActiveIndex(Math.max(0, boxes.length - 1));
    }
  }, [boxes.length, activeIndex]);

  const updateBoxAt = useCallback(
    (idx: number, nextRaw: NormalizedCropBox) => {
      const next = clampBox(nextRaw);
      if (tabMode === 'cam-corner') {
        if (idx === 0) setCamBox(next);
        else setGameBox(next);
      } else if (tabMode === 'multi-cam') {
        setMultiBoxes((prev) => prev.map((b, i) => (i === idx ? next : b)));
      } else if (tabMode === 'game-only') {
        setGameOnlyBox(next);
      } else {
        setFullCamBox(next);
      }
    },
    [tabMode]
  );

  const builtLayout: DetectedLayoutResult = useMemo(() => {
    if (tabMode === 'cam-corner') {
      const cx = camBox.left + camBox.width / 2;
      const cy = camBox.top + camBox.height / 2;
      const quadrant: CamQuadrant =
        cy < 50
          ? cx < 50
            ? 'top-left'
            : 'top-right'
          : cx < 50
            ? 'bottom-left'
            : 'bottom-right';
      return {
        layoutType: 'cam-corner',
        quadrant,
        cameraBox: camBox,
        gameBox,
        cameraSplitPercent,
        gameFocus: {
          x: Number((gameBox.left + gameBox.width / 2).toFixed(1)),
          y: Number((gameBox.top + gameBox.height / 2).toFixed(1)),
        },
        engine: 'manual',
        reason: `Encuadre manual · Cámara (${cameraSplitPercent}%) + Videojuego (${100 - cameraSplitPercent}%)`,
      };
    }

    if (tabMode === 'multi-cam') {
      const count = multiBoxes.length;
      return {
        layoutType: count <= 2 ? 'dual-cam' : 'multi-cam',
        cameraBox: multiBoxes[0],
        secondaryCameraBox: multiBoxes[1],
        thirdCameraBox: multiBoxes[2],
        fourthCameraBox: multiBoxes[3],
        gameFocus: { x: 50, y: 50 },
        engine: 'manual',
        reason: `Encuadre manual múltiple (${count} ${count === 1 ? 'encuadre' : 'encuadres'})`,
      };
    }

    if (tabMode === 'game-only') {
      return {
        layoutType: 'game-only',
        gameBox: gameOnlyBox,
        gameFocus: {
          x: Number((gameOnlyBox.left + gameOnlyBox.width / 2).toFixed(1)),
          y: Number((gameOnlyBox.top + gameOnlyBox.height / 2).toFixed(1)),
        },
        engine: 'manual',
        reason: 'Solo videojuego (encuadre manual)',
      };
    }

    return {
      layoutType: 'full-cam',
      cameraBox: fullCamBox,
      gameFocus: {
        x: Number((fullCamBox.left + fullCamBox.width / 2).toFixed(1)),
        y: Number((fullCamBox.top + fullCamBox.height / 2).toFixed(1)),
      },
      engine: 'manual',
      reason: 'Solo cámara (encuadre manual)',
    };
  }, [tabMode, camBox, gameBox, cameraSplitPercent, multiBoxes, gameOnlyBox, fullCamBox]);

  const drawOutputPreview = useCallback(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const cw = canvas.width;
    const ch = canvas.height;
    ctx.fillStyle = '#07090D';
    ctx.fillRect(0, 0, cw, ch);

    const video = videoRef.current;
    if (!video || video.readyState < 1 || !video.videoWidth) return;

    const dummyItem: TempMediaItem = {
      id: 'preview-studio',
      name: title || 'clip',
      kind: 'video',
      mimeType: 'video/mp4',
      sizeBytes: 0,
      duration: Math.max(2, videoDuration),
      width: video.videoWidth || videoDims.w,
      height: video.videoHeight || videoDims.h,
      createdAt: 0,
      lastUsedAt: 0,
      blob: new Blob(),
      objectUrl: mediaUrl,
    };

    const layers = buildAutoClipLayers(dummyItem, builtLayout, previewOrientation);
    // Draw bottom-to-top
    for (let i = layers.length - 1; i >= 0; i--) {
      const layer = layers[i];
      if (!layer.visible) continue;
      const boxW = (layer.width / 100) * cw;
      const boxH = (layer.height / 100) * ch;
      const centerX = (layer.x / 100) * cw;
      const centerY = (layer.y / 100) * ch;
      const destX = centerX - boxW / 2;
      const destY = centerY - boxH / 2;

      ctx.save();
      if (layer.borderRadius > 0) {
        const r = (layer.borderRadius / 100) * Math.min(boxW, boxH);
        ctx.beginPath();
        ctx.roundRect(destX, destY, boxW, boxH, r);
        ctx.clip();
      }
      drawMediaFitted(
        ctx,
        video,
        video.videoWidth || videoDims.w,
        video.videoHeight || videoDims.h,
        destX,
        destY,
        boxW,
        boxH,
        layer.objectFit,
        layer.cropZoom,
        layer.cropX,
        layer.cropY
      );
      if (layer.borderWidth > 0) {
        ctx.strokeStyle = layer.borderColor || '#E11D48';
        ctx.lineWidth = Math.max(1.5, (layer.borderWidth * cw) / 1920);
        ctx.strokeRect(destX, destY, boxW, boxH);
      }
      ctx.restore();
    }

    // Divider lines between stacked panels in vertical / multi-cam preview
    if (layers.length > 1 && previewOrientation === 'vertical') {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = 1.5;
      for (let i = 0; i < layers.length - 1; i++) {
        const bottomY = ((layers[i].y + layers[i].height / 2) / 100) * ch;
        ctx.beginPath();
        ctx.moveTo(0, bottomY);
        ctx.lineTo(cw, bottomY);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Draw creator watermark and clips-page watermark together
    const drawWatermarkOverlay = (
      wm: CreatorWatermark | null | undefined,
      img: HTMLImageElement | null
    ) => {
      if (!wm || !img || !img.complete || img.naturalWidth <= 0) return;
      const safeScale = Math.max(5, Math.min(200, Number(wm.scalePercent) || 70));
      const rawPosX =
        typeof wm.posX === 'number' && Number.isFinite(wm.posX) ? wm.posX : 50;
      const safePosX = Math.max(0, Math.min(100, rawPosX));
      const safePosY = Math.max(0, Math.min(1920, Number.isFinite(wm.posY) ? wm.posY : 1411));
      const wmWidthPct =
        previewOrientation === 'vertical' ? safeScale : (safeScale * 1080) / 1920;
      const boxWPx = (wmWidthPct / 100) * cw;
      const boxHPx = (boxWPx * img.naturalHeight) / Math.max(1, img.naturalWidth);
      const cy = (safePosY / 1920) * ch;
      const cx = (safePosX / 100) * cw;
      ctx.save();
      ctx.drawImage(img, cx - boxWPx / 2, cy - boxHPx / 2, boxWPx, boxHPx);
      ctx.restore();
    };

    drawWatermarkOverlay(activeWatermark, wmImageRef.current);
    drawWatermarkOverlay(pageWatermark, pageWmImageRef.current);
  }, [
    activeWatermark,
    pageWatermark,
    builtLayout,
    mediaUrl,
    previewOrientation,
    title,
    videoDims.h,
    videoDims.w,
    videoDuration,
  ]);

  useEffect(() => {
    if (!isOpen) return;
    let rafId = 0;
    const tick = () => {
      drawOutputPreview();
      if (isPlaying) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    tick();
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [isOpen, isPlaying, currentTime, wmLoadedTick, drawOutputPreview]);

  // Global pointer drag/resize handling
  useEffect(() => {
    if (!isOpen) return;
    const onPointerMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      const stage = stageRef.current;
      if (!drag || !stage) return;
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const dxPct = ((e.clientX - drag.startClientX) / rect.width) * 100;
      const dyPct = ((e.clientY - drag.startClientY) / rect.height) * 100;
      const s = drag.startBox;
      const minSize = 8;

      if (drag.kind === 'move') {
        const left = Math.max(0, Math.min(100 - s.width, s.left + dxPct));
        const top = Math.max(0, Math.min(100 - s.height, s.top + dyPct));
        updateBoxAt(drag.index, { ...s, left, top });
        return;
      }

      let left = s.left;
      let top = s.top;
      let right = s.left + s.width;
      let bottom = s.top + s.height;

      if (drag.kind === 'nw' || drag.kind === 'sw') {
        left = Math.max(0, Math.min(right - minSize, s.left + dxPct));
      }
      if (drag.kind === 'ne' || drag.kind === 'se') {
        right = Math.min(100, Math.max(left + minSize, s.left + s.width + dxPct));
      }
      if (drag.kind === 'nw' || drag.kind === 'ne') {
        top = Math.max(0, Math.min(bottom - minSize, s.top + dyPct));
      }
      if (drag.kind === 'sw' || drag.kind === 'se') {
        bottom = Math.min(100, Math.max(top + minSize, s.top + s.height + dyPct));
      }

      updateBoxAt(drag.index, {
        left,
        top,
        width: right - left,
        height: bottom - top,
      });
    };

    const onPointerUp = () => {
      dragRef.current = null;
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [isOpen, updateBoxAt]);

  if (!isOpen) return null;

  const startDrag = (
    e: React.PointerEvent,
    index: number,
    kind: 'move' | 'nw' | 'ne' | 'sw' | 'se',
    startBox: NormalizedCropBox
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setActiveIndex(index);
    dragRef.current = {
      index,
      kind,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startBox: { ...startBox },
    };
  };

  const togglePlayback = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      if (currentTime >= trimEnd) {
        v.currentTime = sourceStartOffset + trimStart;
        setCurrentTime(trimStart);
      }
      void v.play().catch(() => {});
    } else {
      v.pause();
    }
  };

  const updateTrimStart = (value: number) => {
    const next = Math.max(0, Math.min(trimEnd - 2, value));
    setTrimStart(next);
    if (currentTime < next) {
      setCurrentTime(next);
      if (videoRef.current) videoRef.current.currentTime = sourceStartOffset + next;
    }
  };

  const updateTrimEnd = (value: number) => {
    const next = Math.max(trimStart + 2, Math.min(videoDuration, value));
    setTrimEnd(next);
    if (currentTime > next) {
      videoRef.current?.pause();
      setCurrentTime(next);
      if (videoRef.current) videoRef.current.currentTime = sourceStartOffset + next;
    }
  };

  const handleTrimApply = () => {
    const start = Math.max(0, trimStart);
    const end = Math.min(videoDuration, trimEnd);
    onConfirmApply(builtLayout, {
      start,
      end,
      duration: Math.max(2, end - start),
    });
  };

  const applyQuickBoxPreset = (
    preset:
      | 'full'
      | 'left-half'
      | 'right-half'
      | 'top-left'
      | 'top-right'
      | 'bottom-left'
      | 'bottom-right'
      | 'center-game'
  ) => {
    const map: Record<typeof preset, NormalizedCropBox> = {
      full: { left: 0, top: 0, width: 100, height: 100 },
      'left-half': { left: 0, top: 4, width: 50, height: 92 },
      'right-half': { left: 50, top: 4, width: 50, height: 92 },
      'top-left': getPresetBoxForQuadrant('top-left'),
      'top-right': getPresetBoxForQuadrant('top-right'),
      'bottom-left': getPresetBoxForQuadrant('bottom-left'),
      'bottom-right': getPresetBoxForQuadrant('bottom-right'),
      'center-game': { left: 16, top: 6, width: 68, height: 88 },
    };
    updateBoxAt(activeIndex, map[preset]);
  };

  const applyMultiTemplate = (
    tpl: '2-split' | '2-top-corners' | '2-cams-game' | '3-stack' | '4-grid'
  ) => {
    setTabMode('multi-cam');
    if (tpl === '2-split') {
      const d = getDualCamPresetBoxes('side-by-side');
      setMultiBoxes([d.primary, d.secondary]);
    } else if (tpl === '2-top-corners') {
      const d = getDualCamPresetBoxes('top-corners');
      setMultiBoxes([d.primary, d.secondary]);
    } else if (tpl === '2-cams-game') {
      setMultiBoxes([
        getPresetBoxForQuadrant('top-left'),
        getPresetBoxForQuadrant('top-right'),
        { left: 14, top: 10, width: 72, height: 82 },
      ]);
    } else if (tpl === '3-stack') {
      setMultiBoxes([
        { left: 2, top: 8, width: 31, height: 84 },
        { left: 34.5, top: 8, width: 31, height: 84 },
        { left: 67, top: 8, width: 31, height: 84 },
      ]);
    } else {
      setMultiBoxes([
        { left: 3, top: 5, width: 45, height: 43 },
        { left: 52, top: 5, width: 45, height: 43 },
        { left: 3, top: 52, width: 45, height: 43 },
        { left: 52, top: 52, width: 45, height: 43 },
      ]);
    }
    setActiveIndex(0);
  };

  const handleAddMultiBox = () => {
    if (multiBoxes.length >= 4) return;
    const fallbacks: NormalizedCropBox[] = [
      { left: 18, top: 14, width: 64, height: 72 },
      { left: 52, top: 8, width: 45, height: 84 },
      { left: 14, top: 12, width: 72, height: 76 },
      { left: 52, top: 52, width: 44, height: 44 },
    ];
    const nextBox = fallbacks[multiBoxes.length] || { left: 20, top: 20, width: 60, height: 60 };
    setMultiBoxes((prev) => [...prev, nextBox]);
    setActiveIndex(multiBoxes.length);
  };

  const handleMoveMultiBox = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= multiBoxes.length) return;
    setMultiBoxes((prev) => {
      const copy = [...prev];
      [copy[idx], copy[nextIdx]] = [copy[nextIdx], copy[idx]];
      return copy;
    });
    setActiveIndex(nextIdx);
  };

  const handleRemoveMultiBox = (idx: number) => {
    if (multiBoxes.length <= 2) return;
    setMultiBoxes((prev) => prev.filter((_, i) => i !== idx));
    setActiveIndex((prev) => Math.max(0, prev >= idx ? prev - 1 : prev));
  };

  const previewCanvasWidth = previewOrientation === 'vertical' ? 270 : 480;
  const previewCanvasHeight = previewOrientation === 'vertical' ? 480 : 270;
  const activeEntry = boxes[activeIndex] || boxes[0];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="framing-studio-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-6xl rounded-2xl bg-[#111520] border border-[#263044] shadow-2xl overflow-hidden flex flex-col max-h-[95dvh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-5 py-3 border-b border-[#1E2636] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#E11D48]/15 border border-[#E11D48]/40 flex items-center justify-center shrink-0">
              <Crop className="w-4 h-4 text-rose-400" />
            </div>
            <div className="min-w-0">
              <h2
                id="framing-studio-title"
                className="font-display text-sm sm:text-base font-bold text-white truncate"
              >
                Encuadre personalizado · {title}
              </h2>
              <p className="text-[11px] text-slate-400 truncate">
                Arrastra o redimensiona los cuadros sobre el video para definir exactamente cómo se verá tu clip.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-[#1C2434] shrink-0"
            aria-label="Cerrar editor de encuadre"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Switcher Tabs */}
        <div className="px-3 sm:px-5 py-2.5 bg-[#0D1018] border-b border-[#1E2636] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5 sm:pb-0">
            {(
              [
                {
                  id: 'cam-corner' as const,
                  label: 'Cámara + Videojuego',
                  icon: Gamepad2,
                },
                {
                  id: 'multi-cam' as const,
                  label: `Varios encuadres (${tabMode === 'multi-cam' ? multiBoxes.length : '2–4'})`,
                  icon: Users,
                },
                {
                  id: 'game-only' as const,
                  label: 'Solo Videojuego',
                  icon: Maximize2,
                },
                {
                  id: 'full-cam' as const,
                  label: 'Solo Cámara',
                  icon: User,
                },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = tabMode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setTabMode(tab.id);
                    setActiveIndex(0);
                  }}
                  className={`min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'bg-[#E11D48] text-white'
                      : 'bg-[#171D2B] hover:bg-[#20293C] text-slate-300 border border-[#252E42]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center self-start sm:self-auto gap-1.5 bg-[#151A26] p-1 rounded-lg border border-[#232B3E] shrink-0">
            <button
              type="button"
              onClick={() => setPreviewOrientation('vertical')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold flex items-center gap-1 transition-colors ${
                previewOrientation === 'vertical'
                  ? 'bg-[#E11D48] text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Smartphone className="w-3 h-3" />
              <span>9:16</span>
            </button>
            <button
              type="button"
              onClick={() => setPreviewOrientation('horizontal')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold flex items-center gap-1 transition-colors ${
                previewOrientation === 'horizontal'
                  ? 'bg-[#E11D48] text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Monitor className="w-3 h-3" />
              <span>16:9</span>
            </button>
          </div>
        </div>

        {/* Main Workspace */}
        <div className="flex-1 overflow-y-auto p-3 sm:p-5 grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-start">
          {/* Left: Interactive Source Frame Stage */}
          <div className="lg:col-span-7 space-y-3 min-w-0">
            {loading ? (
              <div className="aspect-video w-full rounded-xl bg-black border border-[#222B3E] flex flex-col items-center justify-center gap-3 p-6 text-center">
                <Loader2 className="w-8 h-8 text-[#E11D48] animate-spin" />
                <p className="text-xs sm:text-sm font-medium text-slate-200">
                  Cargando fotogramas del clip para encuadrarlo...
                </p>
              </div>
            ) : error ? (
              <div className="aspect-video w-full rounded-xl bg-black border border-rose-500/30 flex flex-col items-center justify-center gap-3 p-6 text-center">
                <p className="text-xs text-rose-200 max-w-md">{error}</p>
                {onRetryLoad && (
                  <button
                    type="button"
                    onClick={onRetryLoad}
                    className="px-3 py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#232D42] text-xs font-semibold text-white inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Reintentar carga</span>
                  </button>
                )}
              </div>
            ) : (
              <div
                ref={stageRef}
                className="relative w-full rounded-xl bg-black border border-[#252E42] overflow-hidden select-none touch-none"
                style={{
                  aspectRatio: `${videoDims.w} / ${videoDims.h}`,
                }}
              >
                <FastClipVideo
                  videoRef={videoRef}
                  src={mediaUrl || ''}
                  startTimeOffset={startTimeOffset}
                  endTimeOffset={endTimeOffset}
                  onStreamFatalError={onStreamFatalError}
                  poster={thumbnailUrl}
                  controls={false}
                  muted={isMuted}
                  playsInline
                  preload="auto"
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget;
                    if (v.videoWidth && v.videoHeight) {
                      setVideoDims({ w: v.videoWidth, h: v.videoHeight });
                    }
                    if (Number.isFinite(v.duration) && v.duration > 0) {
                      const actualEnd = Math.min(sourceEndOffset, v.duration);
                      const actualDuration = actualEnd - sourceStartOffset;
                      if (actualDuration >= 2) {
                        setVideoDuration(actualDuration);
                        setTrimEnd((prev) => Math.min(prev, actualDuration));
                      }
                    }
                    v.volume = volume;
                    drawOutputPreview();
                  }}
                  onLoadedData={() => drawOutputPreview()}
                  onSeeked={() => drawOutputPreview()}
                  onTimeUpdate={(e) => {
                    const v = e.currentTarget;
                    const localTime = Math.max(0, v.currentTime - sourceStartOffset);
                    if (localTime >= trimEnd) {
                      v.pause();
                      setCurrentTime(trimEnd);
                      return;
                    }
                    setCurrentTime(localTime);
                  }}
                  onPlay={() => setIsPlaying(true)}
                  onPause={() => setIsPlaying(false)}
                  onEnded={() => {
                    setIsPlaying(false);
                    setCurrentTime(trimEnd);
                  }}
                  className="w-full h-full object-contain pointer-events-none"
                />

                {/* Draggable / Resizable Framing Overlays */}
                {boxes.map((entry, idx) => {
                  const isActive = idx === activeIndex;
                  const { left, top, width, height } = entry.box;
                  return (
                    <div
                      key={entry.id}
                      onPointerDown={(e) => startDrag(e, idx, 'move', entry.box)}
                      style={{
                        left: `${left}%`,
                        top: `${top}%`,
                        width: `${width}%`,
                        height: `${height}%`,
                        borderColor: entry.color,
                        backgroundColor: isActive ? `${entry.color}22` : `${entry.color}12`,
                      }}
                      className={`absolute border-2 cursor-move transition-shadow ${
                        isActive ? 'z-20 shadow-[0_0_0_2px_rgba(0,0,0,0.6)]' : 'z-10 opacity-85 hover:opacity-100'
                      }`}
                    >
                      <span
                        style={{ backgroundColor: entry.color }}
                        className="absolute -top-5 left-0 px-1.5 py-0.5 rounded-t text-[10px] font-bold text-white whitespace-nowrap shadow pointer-events-none"
                      >
                        {entry.label}
                      </span>

                      {/* Touch-Friendly Corner Resize Handles */}
                      {(
                        [
                          { corner: 'nw' as const, cls: '-top-2.5 -left-2.5 sm:-top-2 sm:-left-2 cursor-nwse-resize' },
                          { corner: 'ne' as const, cls: '-top-2.5 -right-2.5 sm:-top-2 sm:-right-2 cursor-nesw-resize' },
                          { corner: 'sw' as const, cls: '-bottom-2.5 -left-2.5 sm:-bottom-2 sm:-left-2 cursor-nesw-resize' },
                          { corner: 'se' as const, cls: '-bottom-2.5 -right-2.5 sm:-bottom-2 sm:-right-2 cursor-nwse-resize' },
                        ] as const
                      ).map((h) => (
                        <button
                          key={h.corner}
                          type="button"
                          aria-label={`Redimensionar ${entry.label}`}
                          onPointerDown={(e) => startDrag(e, idx, h.corner, entry.box)}
                          style={{ borderColor: entry.color }}
                          className={`absolute w-5 h-5 sm:w-3.5 sm:h-3.5 rounded-full bg-white border-2 shadow after:content-[''] after:absolute after:-inset-2 ${h.cls}`}
                        />
                      ))}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Video Playback Scrubber */}
            <div className="px-3 py-2 rounded-xl bg-[#0C0F16] border border-[#1E2534] flex items-center gap-3">
              <button
                type="button"
                disabled={loading || Boolean(error) || !mediaUrl}
                onClick={togglePlayback}
                className="w-8 h-8 rounded-lg bg-[#1A2130] hover:bg-[#232D42] text-white flex items-center justify-center shrink-0 disabled:opacity-45"
                aria-label={isPlaying ? 'Pausar vista previa' : 'Reproducir vista previa'}
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 fill-current" />}
              </button>
              <input
                type="range"
                min={trimStart}
                max={Math.max(trimStart + 0.1, trimEnd)}
                step={0.1}
                value={Math.max(trimStart, Math.min(currentTime, trimEnd))}
                disabled={loading || Boolean(error) || !mediaUrl}
                onChange={(e) => {
                  const nextT = Number(e.target.value);
                  setCurrentTime(nextT);
                  if (videoRef.current) {
                    videoRef.current.currentTime = sourceStartOffset + nextT;
                  }
                }}
                aria-label="Posición del video"
                className="flex-1 accent-[#E11D48] cursor-pointer"
              />
              <span className="text-[11px] font-mono-tabular text-slate-300 shrink-0">
                {formatSec(Math.max(trimStart, Math.min(currentTime, trimEnd)))} / {formatSec(trimEnd)}
              </span>
              <button
                type="button"
                onClick={() => setIsMuted((prev) => !prev)}
                className="w-8 h-8 rounded-lg bg-[#1A2130] hover:bg-[#232D42] text-white flex items-center justify-center shrink-0"
                aria-label={isMuted ? 'Activar audio' : 'Silenciar audio'}
              >
                {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={isMuted ? 0 : volume}
                onChange={(e) => {
                  const nextVolume = Number(e.target.value);
                  setVolume(nextVolume);
                  setIsMuted(nextVolume === 0);
                }}
                aria-label="Volumen del audio"
                className="w-16 accent-[#E11D48] cursor-pointer"
              />
            </div>

            {/* Clip trim range */}
            <div className="px-3 py-2.5 rounded-xl bg-[#0C0F16] border border-[#1E2534] space-y-2">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-semibold text-slate-200">Duración del clip</span>
                <span className="font-mono-tabular text-emerald-300">
                  {formatSec(trimEnd - trimStart)}
                </span>
              </div>
              <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-1.5">
                <label htmlFor="framing-trim-start" className="text-[10px] text-slate-400">
                  Inicio
                </label>
                <input
                  id="framing-trim-start"
                  type="range"
                  min={0}
                  max={Math.max(0, trimEnd - 2)}
                  step={0.1}
                  value={trimStart}
                  disabled={loading || Boolean(error) || !mediaUrl}
                  onChange={(e) => updateTrimStart(Number(e.target.value))}
                  className="w-full accent-emerald-400 cursor-pointer"
                />
                <span className="w-10 text-right font-mono-tabular text-slate-300">
                  {formatSec(trimStart)}
                </span>
                <label htmlFor="framing-trim-end" className="text-[10px] text-slate-400">
                  Final
                </label>
                <input
                  id="framing-trim-end"
                  type="range"
                  min={Math.min(videoDuration, trimStart + 2)}
                  max={videoDuration}
                  step={0.1}
                  value={trimEnd}
                  disabled={loading || Boolean(error) || !mediaUrl}
                  onChange={(e) => updateTrimEnd(Number(e.target.value))}
                  className="w-full accent-emerald-400 cursor-pointer"
                />
                <span className="w-10 text-right font-mono-tabular text-slate-300">
                  {formatSec(trimEnd)}
                </span>
              </div>
            </div>

            {/* Active Box Selector & Quick Presets */}
            <div className="p-3 rounded-xl bg-[#0C0F16] border border-[#1E2534] space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {boxes.map((entry, idx) => (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => setActiveIndex(idx)}
                      style={{
                        borderColor: idx === activeIndex ? entry.color : '#263044',
                        backgroundColor: idx === activeIndex ? `${entry.color}22` : '#141925',
                      }}
                      className="px-2.5 py-1 rounded-lg border text-[11px] font-semibold text-white flex items-center gap-1.5 transition-colors"
                    >
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: entry.color }}
                      />
                      <span>{entry.label}</span>
                    </button>
                  ))}
                </div>

                {activeEntry && (
                  <span className="text-[10px] font-mono-tabular text-slate-400">
                    X:{Math.round(activeEntry.box.left)}% · Y:{Math.round(activeEntry.box.top)}% ·{' '}
                    {Math.round(activeEntry.box.width)}%×{Math.round(activeEntry.box.height)}%
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-400 mr-1">Ajuste rápido:</span>
                {(
                  [
                    { label: 'Toda pantalla', id: 'full' },
                    { label: 'Centro juego', id: 'center-game' },
                    { label: 'Mitad Izq', id: 'left-half' },
                    { label: 'Mitad Der', id: 'right-half' },
                    { label: 'Sup. Izq', id: 'top-left' },
                    { label: 'Sup. Der', id: 'top-right' },
                    { label: 'Inf. Izq', id: 'bottom-left' },
                    { label: 'Inf. Der', id: 'bottom-right' },
                  ] as const
                ).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => applyQuickBoxPreset(p.id)}
                    className="px-2 py-1 rounded-md bg-[#161C28] hover:bg-[#222B3E] border border-[#263044] text-[11px] font-medium text-slate-200 transition-colors"
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              {/* Camera + Game Split Size Slider */}
              {tabMode === 'cam-corner' && (
                <div className="pt-2 border-t border-[#1C2332] flex flex-wrap items-center gap-3">
                  <span className="text-[11px] font-medium text-slate-300">
                    Altura de la cámara arriba: <strong className="text-white">{cameraSplitPercent}%</strong> (Juego{' '}
                    <strong className="text-emerald-300">{100 - cameraSplitPercent}%</strong>)
                  </span>
                  <input
                    type="range"
                    min={20}
                    max={60}
                    step={1}
                    value={cameraSplitPercent}
                    onChange={(e) => setCameraSplitPercent(Number(e.target.value))}
                    className="flex-1 min-w-[120px] accent-[#E11D48]"
                    aria-label="Altura de cámara en porcentaje"
                  />
                  <div className="flex items-center gap-1">
                    {[25, 35, 45, 50].map((pct) => (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => setCameraSplitPercent(pct)}
                        className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                          cameraSplitPercent === pct
                            ? 'bg-[#E11D48] text-white'
                            : 'bg-[#171D2B] text-slate-300 hover:bg-[#222B3E]'
                        }`}
                      >
                        {pct}%
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Multi-Framing Manager (2-4 boxes) */}
              {tabMode === 'multi-cam' && (
                <div className="pt-2 border-t border-[#1C2332] space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="text-[11px] text-slate-400 mr-1">Plantillas:</span>
                      {(
                        [
                          { id: '2-split', label: '2 Personas Izq/Der' },
                          { id: '2-top-corners', label: '2 Cáms Arriba' },
                          { id: '2-cams-game', label: '2 Cáms + Juego' },
                          { id: '3-stack', label: '3 Columnas' },
                          { id: '4-grid', label: '4 Encuadres' },
                        ] as const
                      ).map((tpl) => (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => applyMultiTemplate(tpl.id)}
                          className="px-2 py-1 rounded-md bg-[#161C28] hover:bg-[#222B3E] border border-[#263044] text-[10px] font-medium text-slate-200 transition-colors"
                        >
                          {tpl.label}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      disabled={multiBoxes.length >= 4}
                      onClick={handleAddMultiBox}
                      className="px-2.5 py-1 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] text-[11px] font-semibold text-white flex items-center gap-1 disabled:opacity-45"
                    >
                      <Plus className="w-3 h-3" />
                      <span>Agregar encuadre ({multiBoxes.length}/4)</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {multiBoxes.map((b, idx) => (
                      <div
                        key={`list-${idx}`}
                        onClick={() => setActiveIndex(idx)}
                        className={`px-2.5 py-1.5 rounded-lg border flex items-center justify-between gap-2 cursor-pointer ${
                          activeIndex === idx
                            ? 'bg-[#171E2E] border-rose-500/60'
                            : 'bg-[#111520] border-[#21293A]'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: BOX_COLORS[idx % BOX_COLORS.length] }}
                          />
                          <span className="text-[11px] font-semibold text-white truncate">
                            Encuadre {idx + 1} · {idx === 0 ? 'Arriba' : idx === multiBoxes.length - 1 ? 'Abajo' : `Panel ${idx + 1}`}
                          </span>
                          <span className="text-[10px] font-mono-tabular text-slate-400">
                            {Math.round(b.width)}×{Math.round(b.height)}%
                          </span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleMoveMultiBox(idx, -1);
                            }}
                            title="Subir orden"
                            className="p-1 rounded hover:bg-[#242D42] text-slate-300 disabled:opacity-30"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === multiBoxes.length - 1}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleMoveMultiBox(idx, 1);
                            }}
                            title="Bajar orden"
                            className="p-1 rounded hover:bg-[#242D42] text-slate-300 disabled:opacity-30"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={multiBoxes.length <= 2}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleRemoveMultiBox(idx);
                            }}
                            title="Quitar encuadre"
                            className="p-1 rounded hover:bg-rose-500/20 text-rose-400 disabled:opacity-30"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right: Live WYSIWYG Output Preview */}
          <div className="lg:col-span-5 flex flex-col items-center gap-2.5 min-w-0">
            <div className="w-full flex items-center justify-between gap-2 px-1">
              <span className="text-xs font-semibold text-slate-200 shrink-0">
                Vista previa final ({previewOrientation === 'vertical' ? '9:16 Vertical' : '16:9 Horizontal'})
              </span>
              {(activeWatermark || pageWatermark) && (
                <span className="text-[10px] text-amber-300 truncate max-w-[240px]">
                  {[
                    activeWatermark ? `Creador: ${activeWatermark.creatorName}` : null,
                    pageWatermark ? `Página: ${pageWatermark.creatorName}` : null,
                  ]
                    .filter(Boolean)
                    .join(' + ')}
                </span>
              )}
            </div>

            <div className="w-full flex justify-center bg-[#090B10] border border-[#1E2534] rounded-xl p-2.5 sm:p-3">
              <canvas
                ref={previewCanvasRef}
                width={previewCanvasWidth}
                height={previewCanvasHeight}
                className={`rounded-lg bg-black shadow-xl ${
                  previewOrientation === 'vertical'
                    ? 'max-h-[340px] sm:max-h-[430px] w-auto aspect-[9/16]'
                    : 'w-full max-w-[440px] aspect-video'
                }`}
              />
            </div>

            <p className="text-[11px] text-slate-400 text-center leading-relaxed px-2">
              {tabMode === 'cam-corner'
                ? 'Arriba se muestra tu cuadro de Cámara y abajo únicamente el área de Videojuego que seleccionaste.'
                : tabMode === 'multi-cam'
                  ? `Los ${multiBoxes.length} encuadres seleccionados se apilarán en orden de arriba a abajo${previewOrientation === 'horizontal' ? ' (o en cuadrícula horizontal)' : ''}.`
                  : tabMode === 'game-only'
                    ? 'Solo se renderizará la región del videojuego que marcaste, sin recortes no deseados.'
                    : 'Solo se renderizará el cuadro de cámara seleccionado a pantalla completa.'}
            </p>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-3 sm:px-5 py-3 border-t border-[#1E2636] bg-[#0D1018] flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2.5 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            {onDownloadOriginal && (
              <button
                type="button"
                disabled={loading || isDownloadingOriginal}
                onClick={onDownloadOriginal}
                className="min-h-[36px] px-3 py-1.5 rounded-xl bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-xs font-semibold text-white flex items-center gap-1.5 transition-colors disabled:opacity-50"
              >
                {isDownloadingOriginal ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
                    <span>
                      Descargando{downloadProgress > 0 ? ` (${downloadProgress}%)` : '...'}
                    </span>
                  </>
                ) : (
                  <>
                    <Download className="w-3.5 h-3.5 text-sky-400" />
                    <span>Descargar original</span>
                  </>
                )}
              </button>
            )}
            {onResetAuto && mode === 'candidate' && (
              <button
                type="button"
                onClick={onResetAuto}
                className="min-h-[36px] px-3 py-1.5 rounded-xl bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-xs font-medium text-slate-300 hover:text-white flex items-center gap-1.5 transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Volver a automático</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 sm:ml-auto">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-[#181E2B] hover:bg-[#232D42] text-xs font-semibold text-slate-300 transition-colors"
            >
              Cancelar
            </button>

            {mode === 'candidate' && onSaveOnly && (
              <button
                type="button"
                onClick={() => onSaveOnly(builtLayout)}
                className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-[#1C2436] hover:bg-[#26314A] border border-emerald-500/40 text-xs font-semibold text-emerald-200 transition-colors"
              >
                Guardar encuadre
              </button>
            )}

            <button
              type="button"
              disabled={loading || Boolean(error)}
              onClick={handleTrimApply}
              className="min-h-[36px] flex-1 sm:flex-initial justify-center px-4 py-1.5 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              <Wand2 className="w-3.5 h-3.5" />
              <span>
                {mode === 'candidate' ? 'Aplicar y editar clip' : 'Aplicar y renderizar'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
