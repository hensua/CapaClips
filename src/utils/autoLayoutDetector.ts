import {
  AspectOrientation,
  CamQuadrant,
  ClipSelectionCriteria,
  DetectedLayoutResult,
  DualCamSplitMode,
  EditorLayer,
  TempMediaItem,
} from '../types/editor';
import { apiUrl, safeParseJson } from './api';

export function getDualCamPresetBoxes(mode: DualCamSplitMode = 'side-by-side'): {
  primary: { left: number; top: number; width: number; height: number };
  secondary: { left: number; top: number; width: number; height: number };
  reason: string;
} {
  switch (mode) {
    case 'top-corners':
      return {
        primary: { left: 1.5, top: 3, width: 26, height: 32 },
        secondary: { left: 72.5, top: 3, width: 26, height: 32 },
        reason: '2 cámaras (esquinas superiores · arriba/abajo)',
      };
    case 'bottom-corners':
      return {
        primary: { left: 1.5, top: 65, width: 26, height: 32 },
        secondary: { left: 72.5, top: 65, width: 26, height: 32 },
        reason: '2 cámaras (esquinas inferiores · arriba/abajo)',
      };
    case 'side-by-side':
    default:
      return {
        primary: { left: 0, top: 4, width: 50, height: 92 },
        secondary: { left: 50, top: 4, width: 50, height: 92 },
        reason: '2 personas (una arriba y otra abajo)',
      };
  }
}

export function getPresetBoxForQuadrant(quadrant: CamQuadrant): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  switch (quadrant) {
    case 'top-left':
      return { left: 1.5, top: 3, width: 24, height: 28 };
    case 'top-right':
      return { left: 74.5, top: 3, width: 24, height: 28 };
    case 'bottom-left':
      return { left: 1.5, top: 68, width: 24, height: 28 };
    case 'bottom-right':
      return { left: 74.5, top: 68, width: 24, height: 28 };
  }
}

export function boxToCropFraming(
  srcW: number,
  srcH: number,
  panelRatio: number,
  box: { left: number; top: number; width: number; height: number },
  options?: { exact?: boolean }
): { cropZoom: number; cropX: number; cropY: number } {
  if (!srcW || !srcH || !panelRatio) {
    return { cropZoom: 1, cropX: 0, cropY: 0 };
  }
  const srcRatio = srcW / srcH;
  const coverW = srcRatio > panelRatio ? panelRatio / srcRatio : 1;
  const coverH = srcRatio > panelRatio ? 1 : srcRatio / panelRatio;

  const scaleFactor = options?.exact ? 0.99 : 0.94;
  const maxZoom = options?.exact ? 10 : 8;
  const yBias = options?.exact ? 0.5 : 0.46;

  const targetW = Math.max(0.06, (box.width * scaleFactor) / 100);
  const targetH = Math.max(0.06, (box.height * scaleFactor) / 100);
  const cropZoom = Number(
    Math.max(1, Math.min(maxZoom, Math.max(coverW / targetW, coverH / targetH))).toFixed(2)
  );

  const visW = coverW / cropZoom;
  const visH = coverH / cropZoom;

  const cx = (box.left + box.width / 2) / 100;
  const cy = (box.top + box.height * yBias) / 100;

  const cropX =
    Math.abs(1 - visW) > 0.002
      ? Math.max(-50, Math.min(50, Math.round((50 * (1 - 2 * cx)) / (1 - visW))))
      : 0;
  const cropY =
    Math.abs(1 - visH) > 0.002
      ? Math.max(-50, Math.min(50, Math.round((50 * (1 - 2 * cy)) / (1 - visH))))
      : 0;

  return { cropZoom, cropX, cropY };
}

async function captureVideoKeyframes(
  objectUrl: string,
  duration: number
): Promise<{
  framesBase64: string[];
  framesPixels: ImageData[];
  width: number;
  height: number;
}> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('Tiempo agotado leyendo video')), 12000);
      video.onloadeddata = () => {
        window.clearTimeout(timer);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error('No se pudo decodificar el video para analizar encuadre'));
      };
      video.src = objectUrl;
      video.load();
    });

    const vw = video.videoWidth || 1280;
    const vh = video.videoHeight || 720;
    const analysisW = 320;
    const analysisH = Math.max(120, Math.round((vh / vw) * analysisW));

    const canvas = document.createElement('canvas');
    canvas.width = analysisW;
    canvas.height = analysisH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return { framesBase64: [], framesPixels: [], width: vw, height: vh };

    const safeDur = Math.max(1, Number.isFinite(video.duration) && video.duration > 0 ? video.duration : duration);
    const marks = [safeDur * 0.18, safeDur * 0.5, safeDur * 0.8].map((t) =>
      Math.max(0.1, Math.min(safeDur - 0.1, t))
    );

    const framesBase64: string[] = [];
    const framesPixels: ImageData[] = [];

    for (const mark of marks) {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 1800);
        const onSeeked = () => {
          window.clearTimeout(timer);
          video.removeEventListener('seeked', onSeeked);
          resolve();
        };
        video.addEventListener('seeked', onSeeked);
        video.currentTime = mark;
      });
      ctx.drawImage(video, 0, 0, analysisW, analysisH);
      framesPixels.push(ctx.getImageData(0, 0, analysisW, analysisH));
      framesBase64.push(canvas.toDataURL('image/jpeg', 0.72));
    }

    return { framesBase64, framesPixels, width: vw, height: vh };
  } finally {
    video.onerror = null;
    video.onloadeddata = null;
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
}

function isSkinPixel(r: number, g: number, b: number): boolean {
  return r > 95 && g > 40 && b > 20 && r > g && r > b && Math.abs(r - g) > 15 && Math.max(r, g, b) - Math.min(r, g, b) > 15;
}

function analyzeFramesLocally(
  frames: ImageData[],
  videoW: number,
  videoH: number
): DetectedLayoutResult {
  if (videoH >= videoW) {
    return {
      layoutType: 'full-cam',
      gameFocus: { x: 50, y: 50 },
      engine: 'local-cv',
      reason: 'Video ya vertical: encuadre completo automático',
    };
  }

  if (frames.length === 0) {
    return {
      layoutType: 'cam-corner',
      quadrant: 'top-left',
      cameraBox: getPresetBoxForQuadrant('top-left'),
      gameFocus: { x: 50, y: 55 },
      engine: 'local-cv',
      reason: 'Encuadre dividido estándar (cámara arriba + juego abajo)',
    };
  }

  const w = frames[0].width;
  const h = frames[0].height;

  // Measure skin ratio & temporal motion in center region (full-cam IRL check)
  let centerSkin = 0;
  let centerTotal = 0;
  const cx1 = Math.floor(w * 0.34);
  const cx2 = Math.floor(w * 0.66);
  const cy1 = Math.floor(h * 0.16);
  const cy2 = Math.floor(h * 0.72);
  const f0 = frames[0].data;
  for (let y = cy1; y < cy2; y += 2) {
    for (let x = cx1; x < cx2; x += 2) {
      const idx = (y * w + x) * 4;
      if (isSkinPixel(f0[idx], f0[idx + 1], f0[idx + 2])) centerSkin++;
      centerTotal++;
    }
  }
  const centerSkinRatio = centerSkin / Math.max(1, centerTotal);

  const lumaAt = (data: Uint8ClampedArray, x: number, y: number) => {
    const idx = (y * w + x) * 4;
    return 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
  };

  // Detect stationary corner webcam borders across all sampled frames
  const corners: Array<{
    quadrant: CamQuadrant;
    xFromLeft: boolean;
    yFromTop: boolean;
  }> = [
    { quadrant: 'top-left', xFromLeft: true, yFromTop: true },
    { quadrant: 'top-right', xFromLeft: false, yFromTop: true },
    { quadrant: 'bottom-left', xFromLeft: true, yFromTop: false },
    { quadrant: 'bottom-right', xFromLeft: false, yFromTop: false },
  ];

  let bestCandidate: {
    quadrant: CamQuadrant;
    left: number;
    top: number;
    width: number;
    height: number;
    score: number;
  } | null = null;
  const cornerCandidates: Array<{
    quadrant: CamQuadrant;
    left: number;
    top: number;
    width: number;
    height: number;
    score: number;
    skinRatio: number;
  }> = [];

  for (const c of corners) {
    let bestEdgeX = Math.round(w * 0.24);
    let bestXStrength = 0;
    const yStart = c.yFromTop ? 4 : Math.round(h * 0.66);
    const yEnd = c.yFromTop ? Math.round(h * 0.34) : h - 4;

    for (let dxPct = 15; dxPct <= 38; dxPct += 1) {
      const x = c.xFromLeft ? Math.round((dxPct / 100) * w) : Math.round(((100 - dxPct) / 100) * w);
      let consistentEdge = 0;
      let samples = 0;
      for (let y = yStart; y < yEnd; y += 2) {
        let minGrad = 255;
        for (const fr of frames) {
          const g = Math.abs(lumaAt(fr.data, x, y) - lumaAt(fr.data, x + (c.xFromLeft ? 2 : -2), y));
          if (g < minGrad) minGrad = g;
        }
        consistentEdge += Math.min(45, minGrad);
        samples++;
      }
      const avg = consistentEdge / Math.max(1, samples);
      if (avg > bestXStrength) {
        bestXStrength = avg;
        bestEdgeX = dxPct;
      }
    }

    let bestEdgeY = Math.round(h * 0.28);
    let bestYStrength = 0;
    const xStart = c.xFromLeft ? 4 : Math.round(w * 0.72);
    const xEnd = c.xFromLeft ? Math.round(w * 0.28) : w - 4;

    for (let dyPct = 18; dyPct <= 44; dyPct += 1) {
      const y = c.yFromTop ? Math.round((dyPct / 100) * h) : Math.round(((100 - dyPct) / 100) * h);
      let consistentEdge = 0;
      let samples = 0;
      for (let x = xStart; x < xEnd; x += 2) {
        let minGrad = 255;
        for (const fr of frames) {
          const g = Math.abs(lumaAt(fr.data, x, y) - lumaAt(fr.data, x, y + (c.yFromTop ? 2 : -2)));
          if (g < minGrad) minGrad = g;
        }
        consistentEdge += Math.min(45, minGrad);
        samples++;
      }
      const avg = consistentEdge / Math.max(1, samples);
      if (avg > bestYStrength) {
        bestYStrength = avg;
        bestEdgeY = dyPct;
      }
    }

    // Check skin tone density inside candidate corner box
    const bx1 = c.xFromLeft ? 2 : Math.round(((100 - bestEdgeX) / 100) * w);
    const bx2 = c.xFromLeft ? Math.round((bestEdgeX / 100) * w) : w - 2;
    const by1 = c.yFromTop ? 2 : Math.round(((100 - bestEdgeY) / 100) * h);
    const by2 = c.yFromTop ? Math.round((bestEdgeY / 100) * h) : h - 2;
    let skinCount = 0;
    let totalBox = 0;
    for (let y = by1; y < by2; y += 2) {
      for (let x = bx1; x < bx2; x += 2) {
        const idx = (y * w + x) * 4;
        if (isSkinPixel(f0[idx], f0[idx + 1], f0[idx + 2])) skinCount++;
        totalBox++;
      }
    }
    const skinRatio = skinCount / Math.max(1, totalBox);
    const score = bestXStrength * 0.45 + bestYStrength * 0.45 + skinRatio * 120;

    const candEntry = {
      quadrant: c.quadrant,
      left: c.xFromLeft ? 1 : Math.max(55, 100 - bestEdgeX - 1),
      top: c.yFromTop ? 2 : Math.max(52, 100 - bestEdgeY - 1),
      width: bestEdgeX,
      height: bestEdgeY,
      score,
      skinRatio,
    };
    cornerCandidates.push(candEntry);
    if (!bestCandidate || score > bestCandidate.score) {
      bestCandidate = candEntry;
    }
  }

  // Check if 2 people are side-by-side (left half + right half) or 2 separate corner webcams
  const measureSkinRect = (x0p: number, x1p: number, y0p: number, y1p: number) => {
    let sc = 0;
    let tot = 0;
    const x0 = Math.floor((x0p / 100) * w);
    const x1 = Math.floor((x1p / 100) * w);
    const y0 = Math.floor((y0p / 100) * h);
    const y1 = Math.floor((y1p / 100) * h);
    for (let y = y0; y < y1; y += 2) {
      for (let x = x0; x < x1; x += 2) {
        const idx = (y * w + x) * 4;
        if (isSkinPixel(f0[idx], f0[idx + 1], f0[idx + 2])) sc++;
        tot++;
      }
    }
    return sc / Math.max(1, tot);
  };

  const leftHalfSkin = measureSkinRect(6, 44, 15, 78);
  const rightHalfSkin = measureSkinRect(56, 94, 15, 78);
  if (leftHalfSkin > 0.09 && rightHalfSkin > 0.09 && centerSkinRatio < Math.min(leftHalfSkin, rightHalfSkin) * 0.72) {
    const dual = getDualCamPresetBoxes('side-by-side');
    return {
      layoutType: 'dual-cam',
      cameraBox: dual.primary,
      secondaryCameraBox: dual.secondary,
      gameFocus: { x: 50, y: 50 },
      engine: 'local-cv',
      reason: '2 personas detectadas lado a lado (arriba y abajo)',
    };
  }

  const topLeftC = cornerCandidates.find((c) => c.quadrant === 'top-left');
  const topRightC = cornerCandidates.find((c) => c.quadrant === 'top-right');
  if (
    topLeftC &&
    topRightC &&
    topLeftC.skinRatio > 0.09 &&
    topRightC.skinRatio > 0.09 &&
    topLeftC.score >= 16 &&
    topRightC.score >= 16
  ) {
    return {
      layoutType: 'dual-cam',
      cameraBox: { left: topLeftC.left, top: topLeftC.top, width: topLeftC.width, height: topLeftC.height },
      secondaryCameraBox: {
        left: topRightC.left,
        top: topRightC.top,
        width: topRightC.width,
        height: topRightC.height,
      },
      gameFocus: { x: 50, y: 50 },
      engine: 'local-cv',
      reason: '2 cámaras detectadas (arriba y abajo)',
    };
  }

  if (centerSkinRatio > 0.14 && (!bestCandidate || bestCandidate.score < 14)) {
    return {
      layoutType: 'full-cam',
      gameFocus: { x: 50, y: 50 },
      engine: 'local-cv',
      reason: 'Persona en plano principal detectada (modo cámara completa)',
    };
  }

  if (bestCandidate && bestCandidate.score >= 8) {
    const quadNames: Record<CamQuadrant, string> = {
      'top-left': 'arriba a la izquierda',
      'top-right': 'arriba a la derecha',
      'bottom-left': 'abajo a la izquierda',
      'bottom-right': 'abajo a la derecha',
    };
    return {
      layoutType: 'cam-corner',
      quadrant: bestCandidate.quadrant,
      cameraBox: {
        left: bestCandidate.left,
        top: bestCandidate.top,
        width: bestCandidate.width,
        height: bestCandidate.height,
      },
      gameFocus: { x: 50, y: 52 },
      engine: 'local-cv',
      reason: `Cámara detectada ${quadNames[bestCandidate.quadrant]} (${bestCandidate.width}%×${bestCandidate.height}%)`,
    };
  }

  return {
    layoutType: 'cam-corner',
    quadrant: 'top-left',
    cameraBox: getPresetBoxForQuadrant('top-left'),
    gameFocus: { x: 50, y: 55 },
    engine: 'local-cv',
    reason: 'División Cámara + Juego aplicada automáticamente',
  };
}

export async function detectOptimalClipLayout(
  item: TempMediaItem,
  useServerVision: boolean
): Promise<DetectedLayoutResult> {
  const url = item.objectUrl || URL.createObjectURL(item.blob);
  const createdTempUrl = !item.objectUrl;
  try {
    const { framesBase64, framesPixels, width, height } = await captureVideoKeyframes(
      url,
      item.duration || 10
    );

    if (useServerVision && framesBase64.length > 0) {
      try {
        const resp = await fetch(apiUrl('/api/detect-layout'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ framesBase64 }),
        });
        if (resp.ok) {
          const parsed = await safeParseJson<{
            available?: boolean;
            layout?: DetectedLayoutResult;
          }>(resp);
          if (parsed.data?.available && parsed.data.layout) {
            return parsed.data.layout;
          }
        }
      } catch {
        // Fall through to local CV analyzer
      }
    }

    return analyzeFramesLocally(framesPixels, width, height);
  } catch {
    return {
      layoutType: 'cam-corner',
      quadrant: 'top-left',
      cameraBox: getPresetBoxForQuadrant('top-left'),
      gameFocus: { x: 50, y: 55 },
      engine: 'local-cv',
      reason: 'División estándar Cámara arriba + Juego abajo',
    };
  } finally {
    if (createdTempUrl) URL.revokeObjectURL(url);
  }
}

async function decodeDataUrlPixels(dataUrl: string): Promise<ImageData | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || 320;
      const h = img.naturalHeight || 180;
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        resolve(null);
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);
      resolve(ctx.getImageData(0, 0, w, h));
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

export async function detectLayoutFromServerClip(
  serverClipId: string,
  useServerVision: boolean
): Promise<DetectedLayoutResult> {
  try {
    const kfResp = await fetch(apiUrl(`/api/clip-keyframes/${encodeURIComponent(serverClipId)}`));
    if (!kfResp.ok) {
      throw new Error('No se pudieron obtener fotogramas');
    }
    const parsedKf = await safeParseJson<{
      ok?: boolean;
      width?: number;
      height?: number;
      framesBase64?: string[];
    }>(kfResp);
    const data = parsedKf.data || {};
    const framesBase64 = data.framesBase64 || [];
    const width = data.width || 1280;
    const height = data.height || 720;

    if (useServerVision && framesBase64.length > 0) {
      try {
        const resp = await fetch(apiUrl('/api/detect-layout'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ framesBase64 }),
        });
        if (resp.ok) {
          const d = await safeParseJson<{
            available?: boolean;
            layout?: DetectedLayoutResult;
          }>(resp);
          if (d.data?.available && d.data.layout) {
            return d.data.layout;
          }
        }
      } catch {
        // Fall through to local CV analyzer on 320px keyframes
      }
    }

    const decoded = await Promise.all(framesBase64.map(decodeDataUrlPixels));
    const pixels = decoded.filter((p): p is ImageData => Boolean(p));
    return analyzeFramesLocally(pixels, width, height);
  } catch {
    return {
      layoutType: 'cam-corner',
      quadrant: 'top-left',
      cameraBox: getPresetBoxForQuadrant('top-left'),
      gameFocus: { x: 50, y: 55 },
      engine: 'local-cv',
      reason: 'División estándar Cámara arriba + Juego abajo',
    };
  }
}

export function buildAutoClipLayers(
  item: TempMediaItem,
  layout: DetectedLayoutResult,
  orientation: AspectOrientation
): EditorLayer[] {
  const mediaUrl = item.objectUrl || URL.createObjectURL(item.blob);
  const duration = Math.max(2, Number((item.duration || 15).toFixed(1)));
  const srcW = item.width || 1920;
  const srcH = item.height || 1080;
  const cleanName = item.name.replace(/\.[^/.]+$/, '').slice(0, 22);
  const stamp = Date.now();

  const isManual = layout.engine === 'manual';

  if (layout.layoutType === 'full-cam') {
    const panelRatio = orientation === 'vertical' ? 9 / 16 : 16 / 9;
    const framing = layout.cameraBox
      ? boxToCropFraming(srcW, srcH, panelRatio, layout.cameraBox, { exact: isManual })
      : {
          cropZoom: orientation === 'vertical' && srcW > srcH ? 1.12 : 1,
          cropX: 0,
          cropY: 0,
        };
    return [
      {
        id: `layer-cam-${stamp}`,
        name: `Cámara · ${cleanName}`,
        kind: 'camera',
        mediaId: item.id,
        mediaUrl,
        sourceDuration: duration,
        startTime: 0,
        duration,
        trimStart: 0,
        x: 50,
        y: 50,
        width: 100,
        height: 100,
        rotation: 0,
        opacity: 1,
        objectFit: 'cover',
        cropZoom: framing.cropZoom,
        cropX: framing.cropX,
        cropY: framing.cropY,
        borderRadius: 0,
        borderWidth: 0,
        borderColor: '#FFFFFF',
        volume: 1,
        muted: false,
        visible: true,
        locked: false,
        cameraPreset: 'full',
      },
    ];
  }

  if (layout.layoutType === 'game-only') {
    const panelRatio = orientation === 'vertical' ? 9 / 16 : 16 / 9;
    const framing = layout.gameBox
      ? boxToCropFraming(srcW, srcH, panelRatio, layout.gameBox, { exact: true })
      : {
          cropZoom: orientation === 'vertical' && srcW > srcH ? 1.25 : 1,
          cropX:
            orientation === 'vertical'
              ? Math.max(-35, Math.min(35, Math.round((50 - layout.gameFocus.x) * 0.9)))
              : 0,
          cropY:
            orientation === 'vertical'
              ? Math.max(-35, Math.min(35, Math.round((50 - layout.gameFocus.y) * 0.9)))
              : 0,
        };
    return [
      {
        id: `layer-game-${stamp}`,
        name: `Juego · ${cleanName}`,
        kind: 'video',
        mediaId: item.id,
        mediaUrl,
        sourceDuration: duration,
        startTime: 0,
        duration,
        trimStart: 0,
        x: 50,
        y: 50,
        width: 100,
        height: 100,
        rotation: 0,
        opacity: 1,
        objectFit: 'cover',
        cropZoom: framing.cropZoom,
        cropX: framing.cropX,
        cropY: framing.cropY,
        borderRadius: 0,
        borderWidth: 0,
        borderColor: '#FFFFFF',
        volume: 1,
        muted: false,
        visible: true,
        locked: false,
      },
    ];
  }

  if (layout.layoutType === 'dual-cam' || layout.layoutType === 'multi-cam') {
    const defaults = getDualCamPresetBoxes('side-by-side');
    const collected = [
      layout.cameraBox,
      layout.secondaryCameraBox,
      layout.thirdCameraBox,
      layout.fourthCameraBox,
    ].filter((b): b is NonNullable<typeof b> => Boolean(b));
    const boxes =
      collected.length >= 2
        ? collected.slice(0, 4)
        : [collected[0] || defaults.primary, defaults.secondary];
    const count = boxes.length;

    if (orientation === 'vertical') {
      const sliceH = 100 / count;
      const panelRatio = 1080 / (1920 * (sliceH / 100));
      return boxes.map((box, idx) => {
        const framing = boxToCropFraming(srcW, srcH, panelRatio, box, { exact: isManual });
        const isAudioOwner = idx === count - 1;
        return {
          id: `layer-multi-${stamp}-${idx}`,
          name: `Encuadre ${idx + 1}`,
          kind: 'camera',
          mediaId: item.id,
          mediaUrl,
          sourceDuration: duration,
          startTime: 0,
          duration,
          trimStart: 0,
          x: 50,
          y: Number(((idx + 0.5) * sliceH).toFixed(3)),
          width: 100,
          height: Number(sliceH.toFixed(3)),
          rotation: 0,
          opacity: 1,
          objectFit: 'cover',
          cropZoom: framing.cropZoom,
          cropX: framing.cropX,
          cropY: framing.cropY,
          borderRadius: 0,
          borderWidth: 0,
          borderColor: '#FFFFFF',
          volume: isAudioOwner ? 1 : 0,
          muted: !isAudioOwner,
          visible: true,
          locked: false,
          cameraPreset: idx === 0 ? 'top-split' : 'bottom-split',
        };
      });
    }

    // Horizontal 16:9: 2 or 3 side-by-side columns, or 4 in a 2x2 grid
    if (count === 4) {
      const cellRatio = 960 / 540;
      const coords = [
        { x: 25, y: 25 },
        { x: 75, y: 25 },
        { x: 25, y: 75 },
        { x: 75, y: 75 },
      ];
      return boxes.map((box, idx) => {
        const framing = boxToCropFraming(srcW, srcH, cellRatio, box, { exact: isManual });
        const isAudioOwner = idx === count - 1;
        return {
          id: `layer-multi-${stamp}-${idx}`,
          name: `Encuadre ${idx + 1}`,
          kind: 'camera',
          mediaId: item.id,
          mediaUrl,
          sourceDuration: duration,
          startTime: 0,
          duration,
          trimStart: 0,
          x: coords[idx].x,
          y: coords[idx].y,
          width: 50,
          height: 50,
          rotation: 0,
          opacity: 1,
          objectFit: 'cover',
          cropZoom: framing.cropZoom,
          cropX: framing.cropX,
          cropY: framing.cropY,
          borderRadius: 0,
          borderWidth: 0,
          borderColor: '#FFFFFF',
          volume: isAudioOwner ? 1 : 0,
          muted: !isAudioOwner,
          visible: true,
          locked: false,
          cameraPreset: idx === 0 ? 'top-split' : 'bottom-split',
        };
      });
    }

    const colW = 100 / count;
    const colRatio = (1920 * (colW / 100)) / 1080;
    return boxes.map((box, idx) => {
      const framing = boxToCropFraming(srcW, srcH, colRatio, box, { exact: isManual });
      const isAudioOwner = idx === count - 1;
      return {
        id: `layer-multi-${stamp}-${idx}`,
        name: `Encuadre ${idx + 1}`,
        kind: 'camera',
        mediaId: item.id,
        mediaUrl,
        sourceDuration: duration,
        startTime: 0,
        duration,
        trimStart: 0,
        x: Number(((idx + 0.5) * colW).toFixed(3)),
        y: 50,
        width: Number(colW.toFixed(3)),
        height: 100,
        rotation: 0,
        opacity: 1,
        objectFit: 'cover',
        cropZoom: framing.cropZoom,
        cropX: framing.cropX,
        cropY: framing.cropY,
        borderRadius: 0,
        borderWidth: 0,
        borderColor: '#FFFFFF',
        volume: isAudioOwner ? 1 : 0,
        muted: !isAudioOwner,
        visible: true,
        locked: false,
        cameraPreset: idx === 0 ? 'top-split' : 'bottom-split',
      };
    });
  }

  // 'cam-corner': Split webcam + gameplay into 2 synchronized layers (supporting custom gameBox & cameraSplitPercent)
  const box = layout.cameraBox || getPresetBoxForQuadrant(layout.quadrant || 'top-left');
  const camHeightPct = Math.max(
    20,
    Math.min(65, Number.isFinite(layout.cameraSplitPercent) ? Number(layout.cameraSplitPercent) : 35)
  );
  const gameHeightPct = 100 - camHeightPct;

  if (orientation === 'vertical') {
    const camPanelRatio = 1080 / (1920 * (camHeightPct / 100));
    const camFraming = boxToCropFraming(srcW, srcH, camPanelRatio, box, { exact: isManual });
    const gamePanelRatio = 1080 / (1920 * (gameHeightPct / 100));
    const gameFraming = layout.gameBox
      ? boxToCropFraming(srcW, srcH, gamePanelRatio, layout.gameBox, { exact: true })
      : {
          cropZoom: srcW > srcH ? 1.25 : 1,
          cropX: Math.max(-30, Math.min(30, Math.round((50 - layout.gameFocus.x) * 0.8))),
          cropY: Math.max(-30, Math.min(30, Math.round((50 - layout.gameFocus.y) * 0.8))),
        };

    const camLayer: EditorLayer = {
      id: `layer-cam-${stamp}`,
      name: isManual ? 'Cámara (Personalizada)' : 'Cámara (Auto)',
      kind: 'camera',
      mediaId: item.id,
      mediaUrl,
      sourceDuration: duration,
      startTime: 0,
      duration,
      trimStart: 0,
      x: 50,
      y: Number((camHeightPct / 2).toFixed(2)),
      width: 100,
      height: camHeightPct,
      rotation: 0,
      opacity: 1,
      objectFit: 'cover',
      cropZoom: camFraming.cropZoom,
      cropX: camFraming.cropX,
      cropY: camFraming.cropY,
      borderRadius: 0,
      borderWidth: 0,
      borderColor: '#FFFFFF',
      volume: 0,
      muted: true,
      visible: true,
      locked: false,
      cameraPreset: 'top-split',
    };

    const gameLayer: EditorLayer = {
      id: `layer-game-${stamp + 1}`,
      name: layout.gameBox ? 'Videojuego (Personalizado)' : 'Videojuego (Auto)',
      kind: 'video',
      mediaId: item.id,
      mediaUrl,
      sourceDuration: duration,
      startTime: 0,
      duration,
      trimStart: 0,
      x: 50,
      y: Number((camHeightPct + gameHeightPct / 2).toFixed(2)),
      width: 100,
      height: gameHeightPct,
      rotation: 0,
      opacity: 1,
      objectFit: 'cover',
      cropZoom: gameFraming.cropZoom,
      cropX: gameFraming.cropX,
      cropY: gameFraming.cropY,
      borderRadius: 0,
      borderWidth: 0,
      borderColor: '#FFFFFF',
      volume: 1,
      muted: false,
      visible: true,
      locked: false,
    };

    return [camLayer, gameLayer];
  }

  // Horizontal 16:9: gameplay + crisp framed camera PIP
  const pipRatio = (1920 * 0.27) / (1080 * 0.31);
  const camFraming = boxToCropFraming(srcW, srcH, pipRatio, box, { exact: isManual });
  const gameFraming = layout.gameBox
    ? boxToCropFraming(srcW, srcH, 16 / 9, layout.gameBox, { exact: true })
    : { cropZoom: 1, cropX: 0, cropY: 0 };

  const camLayer: EditorLayer = {
    id: `layer-cam-${stamp}`,
    name: isManual ? 'Cámara (Personalizada)' : 'Cámara (Auto)',
    kind: 'camera',
    mediaId: item.id,
    mediaUrl,
    sourceDuration: duration,
    startTime: 0,
    duration,
    trimStart: 0,
    x: 84,
    y: 20,
    width: 27,
    height: 31,
    rotation: 0,
    opacity: 1,
    objectFit: 'cover',
    cropZoom: camFraming.cropZoom,
    cropX: camFraming.cropX,
    cropY: camFraming.cropY,
    borderRadius: 10,
    borderWidth: 3,
    borderColor: '#E11D48',
    volume: 0,
    muted: true,
    visible: true,
    locked: false,
    cameraPreset: 'top-right',
  };

  const gameLayer: EditorLayer = {
    id: `layer-game-${stamp + 1}`,
    name: layout.gameBox ? 'Videojuego (Personalizado)' : 'Videojuego (Auto)',
    kind: 'video',
    mediaId: item.id,
    mediaUrl,
    sourceDuration: duration,
    startTime: 0,
    duration,
    trimStart: 0,
    x: 50,
    y: 50,
    width: 100,
    height: 100,
    rotation: 0,
    opacity: 1,
    objectFit: 'cover',
    cropZoom: gameFraming.cropZoom,
    cropX: gameFraming.cropX,
    cropY: gameFraming.cropY,
    borderRadius: 0,
    borderWidth: 0,
    borderColor: '#FFFFFF',
    volume: 1,
    muted: false,
    visible: true,
    locked: false,
  };

  return [camLayer, gameLayer];
}

export async function analyzeClipTitleAndReason(params: {
  serverClipId: string;
  fallbackTitle: string;
  selectionReason?: string;
  sourceTitle?: string;
  criteria?: ClipSelectionCriteria;
}): Promise<{ title: string; reason: string; description?: string }> {
  const safeTitle = params.fallbackTitle || 'Momento destacado';
  const safeReason =
    params.selectionReason || 'Momento destacado detectado automáticamente';

  try {
    const resp = await fetch(apiUrl('/api/analyze-clip-title'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serverClipId: params.serverClipId,
        fallbackTitle: safeTitle,
        selectionReason: safeReason,
        sourceTitle: params.sourceTitle,
        criteria: params.criteria || 'auto',
      }),
    });
    if (!resp.ok) {
      return { title: safeTitle, reason: safeReason };
    }
    const parsed = await safeParseJson<{
      ok?: boolean;
      title?: string;
      reason?: string;
      description?: string;
    }>(resp);
    const data = parsed.data;
    return {
      title: data?.title?.trim() || safeTitle,
      reason: data?.reason?.trim() || safeReason,
      description: data?.description?.trim() || undefined,
    };
  } catch {
    return { title: safeTitle, reason: safeReason };
  }
}
