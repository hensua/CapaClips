import { AspectOrientation, EditorLayer, SubtitleCue } from '../types/editor';

export interface LoadedMediaMap {
  videos: Map<string, HTMLVideoElement>;
  images: Map<string, HTMLImageElement>;
  fallbackFrames?: Map<string, HTMLCanvasElement>;
}

interface StampEntry {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
}

const MAX_STAMP_CACHE = 32;
const textStampCache = new Map<string, StampEntry>();

function getOrBuildStamp(key: string, build: () => StampEntry): StampEntry {
  const cached = textStampCache.get(key);
  if (cached) {
    // Refresh LRU order
    textStampCache.delete(key);
    textStampCache.set(key, cached);
    return cached;
  }
  const entry = build();
  if (textStampCache.size >= MAX_STAMP_CACHE) {
    const oldestKey = textStampCache.keys().next().value;
    if (oldestKey !== undefined) textStampCache.delete(oldestKey);
  }
  textStampCache.set(key, entry);
  return entry;
}

export function getBaseDimensions(orientation: AspectOrientation): { width: number; height: number } {
  return orientation === 'vertical'
    ? { width: 1080, height: 1920 }
    : { width: 1920, height: 1080 };
}

export function getPreviewDimensions(orientation: AspectOrientation): { width: number; height: number } {
  return orientation === 'vertical'
    ? { width: 432, height: 768 }
    : { width: 768, height: 432 };
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radiusPx: number
) {
  const r = Math.min(radiusPx, w / 2, h / 2);
  ctx.beginPath();
  if (r <= 0) {
    ctx.rect(x, y, w, h);
  } else {
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
  }
  ctx.closePath();
}

export function drawMediaFitted(
  ctx: CanvasRenderingContext2D,
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  srcW: number,
  srcH: number,
  destX: number,
  destY: number,
  destW: number,
  destH: number,
  objectFit: 'cover' | 'contain',
  cropZoom = 1,
  cropX = 0,
  cropY = 0,
  cropLeft = 0,
  cropRight = 0,
  cropTop = 0,
  cropBottom = 0
) {
  if (!srcW || !srcH || !destW || !destH) return;
  const cL = Math.max(0, Math.min(94, cropLeft || 0));
  const cR = Math.max(0, Math.min(94, cropRight || 0));
  const cT = Math.max(0, Math.min(94, cropTop || 0));
  const cB = Math.max(0, Math.min(94, cropBottom || 0));
  const visFracX = Math.max(0.05, 1 - (cL + cR) / 100);
  const visFracY = Math.max(0.05, 1 - (cT + cB) / 100);
  const fullW = destW / visFracX;
  const fullH = destH / visFracY;

  const srcRatio = srcW / srcH;
  const destRatio = fullW / fullH;
  const zoom = Math.max(1, cropZoom || 1);

  if (objectFit === 'contain' && zoom === 1 && cropX === 0 && cropY === 0) {
    let drawW = fullW;
    let drawH = fullH;
    if (srcRatio > destRatio) {
      drawH = fullW / srcRatio;
    } else {
      drawW = fullH * srcRatio;
    }
    const fullDestX = destX - (cL / 100) * fullW;
    const fullDestY = destY - (cT / 100) * fullH;
    const fullDrawX = fullDestX + (fullW - drawW) / 2;
    const fullDrawY = fullDestY + (fullH - drawH) / 2;

    if (cL === 0 && cR === 0 && cT === 0 && cB === 0) {
      ctx.drawImage(source, fullDrawX, fullDrawY, drawW, drawH);
      return;
    }

    const ix1 = Math.max(destX, fullDrawX);
    const ix2 = Math.min(destX + destW, fullDrawX + drawW);
    const iy1 = Math.max(destY, fullDrawY);
    const iy2 = Math.min(destY + destH, fullDrawY + drawH);
    if (ix2 > ix1 && iy2 > iy1) {
      const sx = ((ix1 - fullDrawX) / drawW) * srcW;
      const sy = ((iy1 - fullDrawY) / drawH) * srcH;
      const sw = ((ix2 - ix1) / drawW) * srcW;
      const sh = ((iy2 - iy1) / drawH) * srcH;
      ctx.drawImage(source, sx, sy, sw, sh, ix1, iy1, ix2 - ix1, iy2 - iy1);
    }
  } else {
    let baseSw = srcW;
    let baseSh = srcH;
    if (srcRatio > destRatio) {
      baseSw = srcH * destRatio;
    } else {
      baseSh = srcW / destRatio;
    }
    baseSw = baseSw / zoom;
    baseSh = baseSh / zoom;

    const maxOffsetX = Math.max(0, (srcW - baseSw) / 2);
    const maxOffsetY = Math.max(0, (srcH - baseSh) / 2);
    const baseSx = Math.max(
      0,
      Math.min(srcW - baseSw, (srcW - baseSw) / 2 - (cropX / 50) * maxOffsetX)
    );
    const baseSy = Math.max(
      0,
      Math.min(srcH - baseSh, (srcH - baseSh) / 2 - (cropY / 50) * maxOffsetY)
    );

    const sx = baseSx + (cL / 100) * baseSw;
    const sy = baseSy + (cT / 100) * baseSh;
    const sw = Math.max(1, baseSw * visFracX);
    const sh = Math.max(1, baseSh * visFracY);

    ctx.drawImage(source, sx, sy, sw, sh, destX, destY, destW, destH);
  }
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];
  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = words[0];
    for (let i = 1; i < words.length; i++) {
      const test = `${current} ${words[i]}`;
      if (ctx.measureText(test).width <= maxWidth) {
        current = test;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
  }
  return lines;
}

function getActiveCue(cues: SubtitleCue[] | undefined, time: number): SubtitleCue | null {
  if (!cues || cues.length === 0) return null;
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (time >= cue.start && time <= cue.end) {
      return cue;
    }
  }
  return null;
}

function buildTextLayerStamp(
  layer: EditorLayer,
  boxW: number,
  scaleFactor: number
): StampEntry {
  const text = layer.textContent || 'Texto';
  const fontSize = (layer.fontSize || 64) * scaleFactor;
  const weight = layer.fontWeight || '800';
  const fontStr = `${weight} ${fontSize}px "Plus Jakarta Sans", "DM Sans", sans-serif`;

  const off = document.createElement('canvas');
  const mctx = off.getContext('2d')!;
  mctx.font = fontStr;

  const maxTextW = Math.max(80 * scaleFactor, boxW * 0.94);
  const lines = wrapTextLines(mctx, text, maxTextW);
  const lineHeight = fontSize * 1.22;
  const totalH = lines.length * lineHeight;
  const maxLineW = Math.max(
    ...lines.map((l) => mctx.measureText(l).width),
    40 * scaleFactor
  );

  const padX = layer.bgColor && layer.bgColor !== 'transparent' ? 28 * scaleFactor : 24 * scaleFactor;
  const padY = layer.bgColor && layer.bgColor !== 'transparent' ? 18 * scaleFactor : 24 * scaleFactor;
  const shadowMargin = layer.shadow !== false ? 24 * scaleFactor : 4 * scaleFactor;

  const contentW = Math.max(boxW, maxLineW + padX * 2);
  const w = Math.ceil(contentW + shadowMargin * 2);
  const h = Math.ceil(totalH + padY * 2 + shadowMargin * 2);
  off.width = Math.max(2, w);
  off.height = Math.max(2, h);

  const octx = off.getContext('2d')!;
  octx.translate(off.width / 2, off.height / 2);
  octx.font = fontStr;
  octx.textBaseline = 'middle';

  if (layer.bgColor && layer.bgColor !== 'transparent') {
    octx.fillStyle = layer.bgColor;
    drawRoundedRectPath(
      octx,
      -maxLineW / 2 - padX,
      -totalH / 2 - padY,
      maxLineW + padX * 2,
      totalH + padY * 2,
      16 * scaleFactor
    );
    octx.fill();
  }

  if (layer.shadow !== false) {
    octx.shadowColor = 'rgba(0, 0, 0, 0.72)';
    octx.shadowBlur = 14 * scaleFactor;
    octx.shadowOffsetY = 4 * scaleFactor;
  }

  const align = layer.textAlign || 'center';
  octx.textAlign = align;
  octx.fillStyle = layer.textColor || '#FFFFFF';
  const startY = -totalH / 2 + lineHeight / 2;
  const xOffset = align === 'left' ? -boxW * 0.44 : align === 'right' ? boxW * 0.44 : 0;

  for (let i = 0; i < lines.length; i++) {
    octx.fillText(lines[i], xOffset, startY + i * lineHeight);
  }

  return { canvas: off, width: off.width, height: off.height };
}

function buildSubtitleStamp(
  layer: EditorLayer,
  cueText: string,
  boxW: number,
  scaleFactor: number
): StampEntry {
  const style = layer.subtitleStyle || 'tiktok-bold';
  const fontSize = (layer.fontSize || 58) * scaleFactor;
  const fontStr = `800 ${fontSize}px "Plus Jakarta Sans", "DM Sans", sans-serif`;

  const off = document.createElement('canvas');
  const mctx = off.getContext('2d')!;
  mctx.font = fontStr;

  const displayText = style === 'tiktok-bold' ? cueText.toUpperCase() : cueText;
  const lines = wrapTextLines(mctx, displayText, Math.max(120 * scaleFactor, boxW * 0.92));
  const lineHeight = fontSize * 1.24;
  const totalH = lines.length * lineHeight;
  const maxLineW = Math.max(
    ...lines.map((l) => mctx.measureText(l).width),
    60 * scaleFactor
  );

  const padX = style === 'accent-pill' ? 32 * scaleFactor : 28 * scaleFactor;
  const padY = 16 * scaleFactor;
  const margin = 26 * scaleFactor;

  off.width = Math.max(2, Math.ceil(maxLineW + padX * 2 + margin * 2));
  off.height = Math.max(2, Math.ceil(totalH + padY * 2 + margin * 2));

  const octx = off.getContext('2d')!;
  octx.translate(off.width / 2, off.height / 2);
  octx.font = fontStr;
  octx.textAlign = 'center';
  octx.textBaseline = 'middle';

  if (style === 'dark-box') {
    octx.fillStyle = 'rgba(10, 12, 18, 0.84)';
    drawRoundedRectPath(
      octx,
      -maxLineW / 2 - padX,
      -totalH / 2 - padY,
      maxLineW + padX * 2,
      totalH + padY * 2,
      14 * scaleFactor
    );
    octx.fill();
  } else if (style === 'accent-pill') {
    octx.fillStyle = layer.subtitleHighlightColor || '#E11D48';
    drawRoundedRectPath(
      octx,
      -maxLineW / 2 - padX,
      -totalH / 2 - padY,
      maxLineW + padX * 2,
      totalH + padY * 2,
      18 * scaleFactor
    );
    octx.fill();
  }

  const startY = -totalH / 2 + lineHeight / 2;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const ly = startY + i * lineHeight;
    if (style === 'tiktok-bold') {
      octx.lineJoin = 'round';
      octx.lineWidth = 10 * scaleFactor;
      octx.strokeStyle = '#000000';
      octx.strokeText(line, 0, ly);
      octx.shadowColor = 'rgba(0,0,0,0.6)';
      octx.shadowBlur = 10 * scaleFactor;
      octx.fillStyle = layer.textColor || '#FACC15';
      octx.fillText(line, 0, ly);
    } else {
      octx.shadowColor = 'rgba(0,0,0,0.85)';
      octx.shadowBlur = 12 * scaleFactor;
      octx.shadowOffsetY = 3 * scaleFactor;
      octx.fillStyle = layer.textColor || '#FFFFFF';
      octx.fillText(line, 0, ly);
    }
  }

  return { canvas: off, width: off.width, height: off.height };
}

export function renderFrameAtTime(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  layers: EditorLayer[],
  media: LoadedMediaMap,
  currentTime: number,
  options?: {
    selectedLayerId?: string | null;
    showSelectionBox?: boolean;
    showSafeZones?: boolean;
    backgroundColor?: string;
    isPlaying?: boolean;
  }
) {
  const scaleFactor = Math.min(canvasWidth, canvasHeight) / 1080;

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = options?.isPlaying ? 'low' : 'medium';
  ctx.fillStyle = options?.backgroundColor || '#07090D';
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  // Occlusion culling: skip hidden visual layers completely covered by an opaque fullscreen layer above them
  let bottomLimit = layers.length - 1;
  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    if (
      l.visible &&
      (l.kind === 'video' || l.kind === 'camera' || l.kind === 'image') &&
      currentTime >= l.startTime &&
      currentTime <= l.startTime + l.duration &&
      l.opacity >= 0.99 &&
      !l.rotation &&
      l.borderRadius <= 0.5 &&
      l.objectFit === 'cover' &&
      l.x - l.width / 2 <= 0.5 &&
      l.x + l.width / 2 >= 99.5 &&
      l.y - l.height / 2 <= 0.5 &&
      l.y + l.height / 2 >= 99.5
    ) {
      const ready =
        l.kind === 'image'
          ? Boolean(media.images.get(l.id)?.complete)
          : Boolean(media.videos.get(l.id) && media.videos.get(l.id)!.readyState >= 2);
      if (ready) {
        bottomLimit = i;
        break;
      }
    }
  }

  // Layers array is stored top-to-bottom in UI; render bottom-to-top without array allocation
  for (let i = bottomLimit; i >= 0; i--) {
    const layer = layers[i];
    if (!layer.visible || layer.kind === 'audio') continue;
    if (currentTime < layer.startTime || currentTime > layer.startTime + layer.duration) {
      continue;
    }

    const boxW = (layer.width / 100) * canvasWidth;
    const boxH = (layer.height / 100) * canvasHeight;
    const centerX = (layer.x / 100) * canvasWidth;
    const centerY = (layer.y / 100) * canvasHeight;

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, layer.opacity));
    ctx.translate(centerX, centerY);
    if (layer.rotation) {
      ctx.rotate((layer.rotation * Math.PI) / 180);
    }

    const left = -boxW / 2;
    const top = -boxH / 2;

    if (layer.kind === 'video' || layer.kind === 'camera') {
      const videoEl = media.videos.get(layer.id);
      const fallback = media.fallbackFrames?.get(layer.id);
      const radiusPx = (layer.borderRadius / 100) * Math.min(boxW, boxH);
      const needsClip = radiusPx > 0.5;

      if (needsClip) {
        ctx.save();
        drawRoundedRectPath(ctx, left, top, boxW, boxH, radiusPx);
        ctx.clip();
      }

      if (videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
        drawMediaFitted(
          ctx,
          videoEl,
          videoEl.videoWidth,
          videoEl.videoHeight,
          left,
          top,
          boxW,
          boxH,
          layer.objectFit,
          layer.cropZoom,
          layer.cropX,
          layer.cropY,
          layer.cropLeft,
          layer.cropRight,
          layer.cropTop,
          layer.cropBottom
        );
      } else if (fallback && fallback.width > 0) {
        drawMediaFitted(
          ctx,
          fallback,
          fallback.width,
          fallback.height,
          left,
          top,
          boxW,
          boxH,
          layer.objectFit,
          layer.cropZoom,
          layer.cropX,
          layer.cropY,
          layer.cropLeft,
          layer.cropRight,
          layer.cropTop,
          layer.cropBottom
        );
      } else if (videoEl && videoEl.readyState >= 1 && videoEl.videoWidth > 0) {
        drawMediaFitted(
          ctx,
          videoEl,
          videoEl.videoWidth,
          videoEl.videoHeight,
          left,
          top,
          boxW,
          boxH,
          layer.objectFit,
          layer.cropZoom,
          layer.cropX,
          layer.cropY,
          layer.cropLeft,
          layer.cropRight,
          layer.cropTop,
          layer.cropBottom
        );
      } else {
        ctx.fillStyle = '#171C26';
        ctx.fillRect(left, top, boxW, boxH);
      }
      if (needsClip) {
        ctx.restore();
      }

      if (layer.borderWidth > 0) {
        ctx.save();
        drawRoundedRectPath(ctx, left, top, boxW, boxH, radiusPx);
        ctx.lineWidth = layer.borderWidth * scaleFactor;
        ctx.strokeStyle = layer.borderColor || '#FFFFFF';
        ctx.stroke();
        ctx.restore();
      }
    } else if (layer.kind === 'image') {
      const imgEl = media.images.get(layer.id);
      const radiusPx = (layer.borderRadius / 100) * Math.min(boxW, boxH);
      const needsClip = radiusPx > 0.5;

      if (needsClip) {
        ctx.save();
        drawRoundedRectPath(ctx, left, top, boxW, boxH, radiusPx);
        ctx.clip();
      }

      if (imgEl && imgEl.complete && imgEl.naturalWidth > 0) {
        drawMediaFitted(
          ctx,
          imgEl,
          imgEl.naturalWidth,
          imgEl.naturalHeight,
          left,
          top,
          boxW,
          boxH,
          layer.objectFit,
          layer.cropZoom,
          layer.cropX,
          layer.cropY,
          layer.cropLeft,
          layer.cropRight,
          layer.cropTop,
          layer.cropBottom
        );
      }
      if (needsClip) {
        ctx.restore();
      }

      if (layer.borderWidth > 0) {
        ctx.save();
        drawRoundedRectPath(ctx, left, top, boxW, boxH, radiusPx);
        ctx.lineWidth = layer.borderWidth * scaleFactor;
        ctx.strokeStyle = layer.borderColor || '#FFFFFF';
        ctx.stroke();
        ctx.restore();
      }
    } else if (layer.kind === 'text') {
      const key = [
        'txt',
        canvasWidth,
        Math.round(boxW),
        layer.textContent || 'Texto',
        layer.fontSize || 64,
        layer.fontWeight || '800',
        layer.textColor || '#FFFFFF',
        layer.bgColor || '',
        layer.textAlign || 'center',
        layer.shadow !== false ? '1' : '0',
      ].join('|');

      const stamp = getOrBuildStamp(key, () => buildTextLayerStamp(layer, boxW, scaleFactor));
      ctx.drawImage(stamp.canvas, -stamp.width / 2, -stamp.height / 2);
    } else if (layer.kind === 'subtitle') {
      const activeCue = getActiveCue(layer.subtitleCues, currentTime);
      if (activeCue) {
        const key = [
          'sub',
          canvasWidth,
          Math.round(boxW),
          activeCue.text,
          layer.subtitleStyle || 'tiktok-bold',
          layer.fontSize || 58,
          layer.textColor || '#FACC15',
          layer.subtitleHighlightColor || '#E11D48',
        ].join('|');

        const stamp = getOrBuildStamp(key, () =>
          buildSubtitleStamp(layer, activeCue.text, boxW, scaleFactor)
        );
        ctx.drawImage(stamp.canvas, -stamp.width / 2, -stamp.height / 2);
      }
    }

    // Selection overlay (only in preview mode, never in export)
    if (options?.showSelectionBox && options.selectedLayerId === layer.id) {
      ctx.lineWidth = Math.max(2, 3 * scaleFactor);
      ctx.strokeStyle = '#F43F5E';
      ctx.setLineDash([8 * scaleFactor, 5 * scaleFactor]);
      ctx.strokeRect(left, top, boxW, boxH);
      ctx.setLineDash([]);

      const handleSize = Math.max(10, 18 * scaleFactor);
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = '#F43F5E';
      ctx.lineWidth = Math.max(2, 2.5 * scaleFactor);
      const corners = [
        [left, top],
        [left + boxW, top],
        [left, top + boxH],
        [left + boxW, top + boxH],
      ];
      for (const [cx, cy] of corners) {
        ctx.beginPath();
        ctx.rect(cx - handleSize / 2, cy - handleSize / 2, handleSize, handleSize);
        ctx.fill();
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  // Optional vertical/horizontal safe zone guides in preview
  if (options?.showSafeZones) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = Math.max(1, 2 * scaleFactor);
    ctx.setLineDash([10 * scaleFactor, 10 * scaleFactor]);
    const marginX = canvasWidth * 0.06;
    const marginY = canvasHeight * 0.08;
    ctx.strokeRect(marginX, marginY, canvasWidth - marginX * 2, canvasHeight - marginY * 2);
    ctx.restore();
  }

  ctx.restore();
}
