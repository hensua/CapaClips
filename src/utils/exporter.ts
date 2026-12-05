import {
  AspectOrientation,
  EditorLayer,
  ExportProgress,
  ExportResolution,
} from '../types/editor';
import { LoadedMediaMap, renderFrameAtTime } from './canvasRenderer';
import { apiUrl, formatApiErrorMessage, safeParseJson } from './api';

export function getExportDimensions(
  orientation: AspectOrientation,
  resolution: ExportResolution
): { width: number; height: number } {
  if (resolution === '4k') {
    return orientation === 'vertical'
      ? { width: 2160, height: 3840 }
      : { width: 3840, height: 2160 };
  }
  return orientation === 'vertical'
    ? { width: 1080, height: 1920 }
    : { width: 1920, height: 1080 };
}

function encodeUtf8Base64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

const syncedWatermarkSignatures = new Set<string>();

async function ensureServerWatermarkAsset(
  watermarkId: string,
  imageDataUrl: string,
  forceUpload = false,
  signal?: AbortSignal
): Promise<string> {
  const cleanId = watermarkId.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128) || 'wm';
  const sig = `${cleanId}:${imageDataUrl.length}:${imageDataUrl.slice(-24)}`;
  if (forceUpload) {
    syncedWatermarkSignatures.delete(sig);
  }
  if (!syncedWatermarkSignatures.has(sig)) {
    const resp = await fetch(apiUrl('/api/watermarks/save'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: cleanId, imageDataUrl }),
      signal,
    });
    if (!resp.ok) {
      throw new Error('No se pudo preparar la imagen de marca de agua en el servidor.');
    }
    syncedWatermarkSignatures.add(sig);
  }
  return cleanId;
}

async function verifyServerWatermarksExist(
  watermarkAssets: Array<{ id: string; imageDataUrl: string }>,
  signal?: AbortSignal
): Promise<void> {
  if (watermarkAssets.length === 0) return;
  try {
    const checkResp = await fetch(apiUrl('/api/watermarks/check'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: watermarkAssets.map((w) => w.id) }),
      signal,
    });
    if (checkResp.ok) {
      const parsed = await safeParseJson<{ missing?: string[] }>(checkResp);
      const missingSet = new Set(parsed.data?.missing || []);
      for (const asset of watermarkAssets) {
        if (missingSet.has(asset.id)) {
          await ensureServerWatermarkAsset(asset.id, asset.imageDataUrl, true, signal);
        }
      }
    }
  } catch {
    // Non-fatal; fallback uploads already ran
  }
}

export async function fetchMediaBlobChunked(
  mediaUrl: string,
  sizeBytes?: number,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal
): Promise<Blob> {
  if (mediaUrl.startsWith('blob:') || mediaUrl.startsWith('data:')) {
    const r = await fetch(mediaUrl, { signal });
    if (!r.ok) throw new Error('No se pudo leer el video local.');
    const blob = await r.blob();
    onProgress?.(100);
    return blob;
  }

  const CHUNK = 8 * 1024 * 1024;
  if (sizeBytes && sizeBytes <= CHUNK) {
    const r = await fetch(mediaUrl, { signal });
    if (!r.ok) throw new Error('No se pudo obtener el archivo MP4.');
    const blob = await r.blob();
    onProgress?.(100);
    return blob;
  }

  const parts: Blob[] = [];
  let offset = 0;
  let total = sizeBytes || 0;

  while (true) {
    const end = total > 0 ? Math.min(total - 1, offset + CHUNK - 1) : offset + CHUNK - 1;
    const r = await fetch(mediaUrl, {
      headers: { Range: `bytes=${offset}-${end}` },
      signal,
    });
    if (!r.ok && r.status !== 206) {
      throw new Error('Error al leer un fragmento del MP4.');
    }
    if (r.status === 200) {
      const fullBlob = await r.blob();
      onProgress?.(100);
      return fullBlob;
    }

    const contentRange = r.headers.get('Content-Range');
    if (contentRange) {
      const m = contentRange.match(/bytes\s+(\d+)-(\d+)\/(\d+)/i);
      if (m) {
        total = Number(m[3]);
      }
    }

    const part = await r.blob();
    if (part.size === 0) break;
    parts.push(part);
    offset += part.size;

    if (total > 0) {
      onProgress?.(Math.min(99, Math.round((offset / total) * 100)));
      if (offset >= total) break;
    } else if (part.size < CHUNK) {
      break;
    }
  }

  onProgress?.(100);
  return new Blob(parts, { type: 'video/mp4' });
}

export async function restoreClipToServer(
  clipId: string,
  blob: Blob,
  signal?: AbortSignal
): Promise<boolean> {
  const cleanId = clipId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleanId || !blob || blob.size === 0) return false;

  const CHUNK_THRESHOLD = 14 * 1024 * 1024;
  const CHUNK_SIZE = 10 * 1024 * 1024;

  if (blob.size > CHUNK_THRESHOLD) {
    const uploadId = `rst-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    for (let offset = 0; offset < blob.size; offset += CHUNK_SIZE) {
      const slice = blob.slice(offset, offset + CHUNK_SIZE);
      const chunkRes = await fetch(apiUrl('/api/convert-media-chunk'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Upload-Id': uploadId,
          'X-File-Name': encodeURIComponent(`${cleanId}.mp4`),
        },
        body: slice,
        signal,
      });
      if (!chunkRes.ok) return false;
    }
    const res = await fetch(apiUrl(`/api/media/restore?clipId=${encodeURIComponent(cleanId)}`), {
      method: 'POST',
      headers: { 'X-Upload-Id': uploadId },
      signal,
    });
    return res.ok;
  }

  const res = await fetch(apiUrl(`/api/media/restore?clipId=${encodeURIComponent(cleanId)}`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: blob,
    signal,
  });
  return res.ok;
}

export async function renderClipToMp4(params: {
  sourceBlob?: Blob;
  layers: EditorLayer[];
  orientation: AspectOrientation;
  resolution: ExportResolution;
  title: string;
  serverClipId?: string;
  signal?: AbortSignal;
}): Promise<{
  mediaUrl: string;
  renderedClipId: string;
  sizeBytes: number;
  fileName: string;
}> {
  const { sourceBlob, layers, orientation, resolution, title, serverClipId, signal } = params;

  const wmAssetsToVerify: Array<{ id: string; imageDataUrl: string }> = [];
  const serializedLayers = await Promise.all(
    layers.map(async (l) => {
      let serverWatermarkId: string | undefined;
      if (
        l.kind === 'image' &&
        l.visible !== false &&
        l.mediaUrl &&
        l.mediaUrl.startsWith('data:image/')
      ) {
        const rawWmId = l.watermarkId || l.mediaId || l.id || `wm-${Date.now()}`;
        serverWatermarkId = await ensureServerWatermarkAsset(rawWmId, l.mediaUrl, false, signal);
        wmAssetsToVerify.push({ id: serverWatermarkId, imageDataUrl: l.mediaUrl });
      }
      return {
        kind: l.kind,
        x: l.x,
        y: l.y,
        width: l.width,
        height: l.height,
        cropZoom: l.cropZoom,
        cropX: l.cropX,
        cropY: l.cropY,
        borderWidth: l.borderWidth,
        borderColor: l.borderColor,
        opacity: l.opacity,
        visible: l.visible,
        subtitleCues: l.subtitleCues,
        serverWatermarkId,
      };
    })
  );

  // Verify watermark PNGs really exist on disk (recovers automatically after server restarts)
  await verifyServerWatermarksExist(wmAssetsToVerify, signal);

  const specPayload = {
    orientation,
    resolution,
    layers: serializedLayers,
  };

  // Helper that registers a fresh server-side specId (avoids HTTP 431 header size limits when subtitles are present)
  const buildSpecHeader = async (): Promise<Record<string, string>> => {
    try {
      const specRes = await fetch(apiUrl('/api/render-spec'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spec: specPayload }),
        signal,
      });
      if (specRes.ok) {
        const parsedSpec = await safeParseJson<{ ok?: boolean; specId?: string }>(specRes);
        if (parsedSpec.data?.ok && parsedSpec.data.specId) {
          return { 'X-Render-Spec-Id': parsedSpec.data.specId };
        }
      }
    } catch {
      // Fallback below if compact enough
    }
    return { 'X-Render-Spec': encodeUtf8Base64(JSON.stringify(specPayload)) };
  };

  let resp: Response | null = null;

  // Fast path: reuse clip already cached on server by /api/extract-clip (0 MB upload)
  if (serverClipId) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const specHeaders = await buildSpecHeader();
      const cacheResp = await fetch(apiUrl('/api/render-clip'), {
        method: 'POST',
        headers: {
          ...specHeaders,
          'X-Server-Clip-Id': serverClipId,
          'X-Return-Meta': '1',
        },
        signal,
      });
      if (cacheResp.status === 404) {
        resp = null;
        break;
      }
      resp = cacheResp;
      // Retry once if server experienced a transient hiccup / expired spec (400/502/503)
      if (!cacheResp.ok && attempt === 0 && (cacheResp.status === 400 || cacheResp.status === 502 || cacheResp.status === 503)) {
        await verifyServerWatermarksExist(wmAssetsToVerify, signal);
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      break;
    }
  }

  // Fallback / local uploads: chunk whenever > 14MB to stay well under Cloud Run 32MB limit
  if (!resp) {
    if (!sourceBlob || sourceBlob.size === 0) {
      throw new Error('El clip temporal expiró en el servidor. Vuelve a generar el clip.');
    }
    const specHeaders = await buildSpecHeader();
    const CHUNK_THRESHOLD = 14 * 1024 * 1024;
    const CHUNK_SIZE = 10 * 1024 * 1024;
    if (sourceBlob.size > CHUNK_THRESHOLD) {
      const uploadId = `ren-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const safeEncodedName = encodeURIComponent(`${title.slice(0, 32) || 'clip'}.mp4`);
      for (let offset = 0; offset < sourceBlob.size; offset += CHUNK_SIZE) {
        const slice = sourceBlob.slice(offset, offset + CHUNK_SIZE);
        const chunkRes = await fetch(apiUrl('/api/convert-media-chunk'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Upload-Id': uploadId,
            'X-File-Name': safeEncodedName,
          },
          body: slice,
          signal,
        });
        if (!chunkRes.ok) {
          throw new Error('Error al enviar fragmentos del clip para renderizado.');
        }
      }
      resp = await fetch(apiUrl('/api/render-clip'), {
        method: 'POST',
        headers: {
          ...specHeaders,
          'X-Upload-Id': uploadId,
          'X-Return-Meta': '1',
        },
        signal,
      });
    } else {
      resp = await fetch(apiUrl('/api/render-clip'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          ...specHeaders,
          'X-Return-Meta': '1',
        },
        body: sourceBlob,
        signal,
      });
    }
  }

  const parsedResp = await safeParseJson<{
    ok?: boolean;
    renderedClipId?: string;
    sizeBytes?: number;
    mediaUrl?: string;
    error?: string;
    detail?: string;
  }>(resp);

  if (!resp.ok || !parsedResp.data) {
    const detail = parsedResp.data?.detail ? ` (${String(parsedResp.data.detail).slice(0, 90)})` : '';
    const baseMsg = formatApiErrorMessage(resp, parsedResp, 'No se pudo renderizar el clip en MP4');
    throw new Error(`${baseMsg}${detail}`);
  }

  const meta = parsedResp.data;
  if (!meta.ok || !meta.mediaUrl || !meta.renderedClipId) {
    throw new Error(meta.error || 'El MP4 generado resultó vacío.');
  }

  const safeName =
    title.replace(/[^\p{L}\p{N}\s_-]+/gu, '').trim().slice(0, 40) || 'clip-capaclip';
  return {
    mediaUrl: apiUrl(meta.mediaUrl),
    renderedClipId: meta.renderedClipId,
    sizeBytes: meta.sizeBytes || 0,
    fileName: `${safeName}-${orientation}-${resolution}.mp4`,
  };
}

export async function downloadMediaChunked(
  mediaUrl: string,
  sizeBytes: number | undefined,
  fileName: string,
  onProgress?: (pct: number) => void
): Promise<void> {
  const triggerAnchor = (href: string, revokeAfter: boolean) => {
    const a = document.createElement('a');
    a.href = href;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (revokeAfter) {
      window.setTimeout(() => URL.revokeObjectURL(href), 15_000);
    }
  };

  if (mediaUrl.startsWith('blob:') || mediaUrl.startsWith('data:')) {
    triggerAnchor(mediaUrl, false);
    return;
  }

  const blob = await fetchMediaBlobChunked(mediaUrl, sizeBytes, onProgress);
  triggerAnchor(URL.createObjectURL(blob), true);
}

function selectSupportedMimeType(): { mimeType: string; extension: string } {
  const candidates = [
    { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', extension: 'mp4' },
    { mimeType: 'video/mp4', extension: 'mp4' },
    { mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm' },
    { mimeType: 'video/webm;codecs=vp8,opus', extension: 'webm' },
    { mimeType: 'video/webm', extension: 'webm' },
  ];
  for (const c of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(c.mimeType)) {
      return c;
    }
  }
  return { mimeType: 'video/webm', extension: 'webm' };
}

function needsCors(url: string): boolean {
  return !url.startsWith('blob:') && !url.startsWith('data:');
}

async function preloadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (needsCors(url)) img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('No se pudo cargar una imagen de capa.'));
    img.src = url;
  });
}

async function preloadVideo(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    if (needsCors(url)) video.crossOrigin = 'anonymous';
    video.preload = 'auto';
    video.playsInline = true;
    video.muted = false;

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      video.oncanplay = null;
      video.onloadeddata = null;
      video.onerror = null;
      resolve(video);
    };

    const timeoutId = window.setTimeout(() => {
      if (!settled && video.readyState >= 1) {
        finish();
      }
    }, 8000);

    video.oncanplay = finish;
    video.onloadeddata = () => {
      if (video.readyState >= 2) finish();
    };
    video.onerror = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      reject(new Error('No se pudo cargar un video de capa.'));
    };
    video.src = url;
    video.load();
    if (video.readyState >= 3) finish();
  });
}

async function preloadAudio(url: string): Promise<HTMLAudioElement> {
  return new Promise((resolve, reject) => {
    const audio = document.createElement('audio');
    if (needsCors(url)) audio.crossOrigin = 'anonymous';
    audio.preload = 'auto';

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      audio.oncanplay = null;
      audio.onloadeddata = null;
      audio.onerror = null;
      resolve(audio);
    };

    const timeoutId = window.setTimeout(() => {
      if (!settled && audio.readyState >= 1) finish();
    }, 8000);

    audio.oncanplay = finish;
    audio.onloadeddata = () => {
      if (audio.readyState >= 2) finish();
    };
    audio.onerror = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      reject(new Error('No se pudo cargar una pista de audio.'));
    };
    audio.src = url;
    audio.load();
    if (audio.readyState >= 3) finish();
  });
}

export async function exportProjectVideo(params: {
  layers: EditorLayer[];
  orientation: AspectOrientation;
  resolution: ExportResolution;
  totalDuration: number;
  backgroundColor?: string;
  signal: AbortSignal;
  onProgress: (state: ExportProgress) => void;
}): Promise<void> {
  const {
    layers,
    orientation,
    resolution,
    totalDuration,
    backgroundColor,
    signal,
    onProgress,
  } = params;

  const { width, height } = getExportDimensions(orientation, resolution);
  const safeDuration = Math.max(1, totalDuration);

  onProgress({
    active: true,
    progress: 4,
    resolution,
    stage: 'preparing',
    message: `Preparando lienzo ${resolution.toUpperCase()} (${width}×${height})...`,
  });

  const mediaMap: LoadedMediaMap = {
    videos: new Map(),
    images: new Map(),
  };
  const audioElements = new Map<string, HTMLAudioElement>();
  const playInFlight = new WeakSet<HTMLMediaElement>();
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();
  const audioDest = audioCtx.createMediaStreamDestination();
  let hasConnectedAudio = false;

  const domHost = document.createElement('div');
  domHost.style.cssText =
    'position:fixed;bottom:0;right:0;width:16px;height:16px;overflow:hidden;opacity:0.01;pointer-events:none;z-index:1;';
  domHost.setAttribute('aria-hidden', 'true');
  document.body.appendChild(domHost);

  const cleanup = () => {
    mediaMap.videos.forEach((v) => {
      v.onerror = null;
      v.pause();
      v.removeAttribute('src');
      v.load();
      v.remove();
    });
    audioElements.forEach((a) => {
      a.onerror = null;
      a.pause();
      a.removeAttribute('src');
      a.load();
      a.remove();
    });
    domHost.remove();
    if (audioCtx.state !== 'closed') {
      audioCtx.close().catch(() => {});
    }
  };

  try {
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume().catch(() => {});
    }

    const activeLayers = layers.filter((layer) => layer.visible && layer.mediaUrl);
    await Promise.all(
      activeLayers.map(async (layer) => {
        if (signal.aborted) throw new Error('Exportación cancelada.');
        const mediaUrl = layer.mediaUrl!;

        if (layer.kind === 'image') {
          const img = await preloadImage(mediaUrl);
          mediaMap.images.set(layer.id, img);
        } else if (layer.kind === 'video' || layer.kind === 'camera') {
          const vid = await preloadVideo(mediaUrl);
          domHost.appendChild(vid);
          vid.currentTime = Math.max(0, layer.trimStart || 0);
          mediaMap.videos.set(layer.id, vid);
          try {
            const srcNode = audioCtx.createMediaElementSource(vid);
            const gainNode = audioCtx.createGain();
            gainNode.gain.value = layer.muted ? 0 : layer.volume;
            srcNode.connect(gainNode);
            gainNode.connect(audioDest);
            hasConnectedAudio = true;
          } catch {
            // Video might not have audio track
          }
        } else if (layer.kind === 'audio') {
          const aud = await preloadAudio(mediaUrl);
          domHost.appendChild(aud);
          aud.currentTime = Math.max(0, layer.trimStart || 0);
          audioElements.set(layer.id, aud);
          try {
            const srcNode = audioCtx.createMediaElementSource(aud);
            const gainNode = audioCtx.createGain();
            gainNode.gain.value = layer.muted ? 0 : layer.volume;
            srcNode.connect(gainNode);
            gainNode.connect(audioDest);
            hasConnectedAudio = true;
          } catch {
            // Ignore if source connection fails
          }
        }
      })
    );

    if (signal.aborted) throw new Error('Exportación cancelada.');

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
    if (!ctx) throw new Error('No se pudo inicializar el motor gráfico Canvas 2D.');

    renderFrameAtTime(ctx, width, height, layers, mediaMap, 0, {
      backgroundColor,
      isPlaying: true,
    });

    const fps = 30;
    const canvasStream = canvas.captureStream(fps);
    const combinedTracks = [...canvasStream.getVideoTracks()];
    if (hasConnectedAudio) {
      combinedTracks.push(...audioDest.stream.getAudioTracks());
    }
    const exportStream = new MediaStream(combinedTracks);

    const { mimeType, extension } = selectSupportedMimeType();
    const bitrate = resolution === '4k' ? 35_000_000 : 12_000_000;

    const recorder = new MediaRecorder(exportStream, {
      mimeType,
      videoBitsPerSecond: bitrate,
    });

    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        chunks.push(e.data);
      }
    };

    const donePromise = new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => {
        if (signal.aborted) {
          reject(new Error('Exportación cancelada.'));
          return;
        }
        resolve(new Blob(chunks, { type: mimeType }));
      };
      recorder.onerror = () => reject(new Error('Error durante la grabación del clip.'));
    });

    const tryPlayMedia = (el: HTMLMediaElement) => {
      if (!el.paused || playInFlight.has(el)) return;
      playInFlight.add(el);
      el.play()
        .catch(() => {})
        .finally(() => playInFlight.delete(el));
    };

    recorder.start(250);
    const startedAt = performance.now();
    let lastProgressReport = 0;
    let lastRenderMs = 0;
    let lastSyncMs = 0;

    await new Promise<void>((resolve, reject) => {
      const step = () => {
        if (signal.aborted) {
          try {
            recorder.stop();
          } catch {
            // ignore
          }
          reject(new Error('Exportación cancelada.'));
          return;
        }

        const now = performance.now();
        const elapsed = (now - startedAt) / 1000;
        const t = Math.min(safeDuration, elapsed);

        // Pace export drawing to 30fps so 120Hz displays don't render redundant frames
        if (elapsed < safeDuration && lastRenderMs !== 0 && now - lastRenderMs < 32) {
          requestAnimationFrame(step);
          return;
        }
        lastRenderMs = now;

        if (lastSyncMs === 0 || now - lastSyncMs >= 200) {
          lastSyncMs = now;
          for (let i = 0; i < layers.length; i++) {
            const layer = layers[i];
            if (!layer.visible) continue;
            const active = t >= layer.startTime && t <= layer.startTime + layer.duration;
            const mediaTime = Math.max(0, t - layer.startTime + (layer.trimStart || 0));

            if (layer.kind === 'video' || layer.kind === 'camera') {
              const vid = mediaMap.videos.get(layer.id);
              if (vid) {
                if (active) {
                  const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : 9999;
                  const clamped = Math.min(dur - 0.05, mediaTime);
                  const diff = clamped - vid.currentTime;
                  if (vid.playbackRate !== 1) vid.playbackRate = 1;
                  if (vid.readyState >= 2 && !vid.seeking && Math.abs(diff) > 1.2) {
                    vid.currentTime = clamped;
                  }
                  if (vid.paused && clamped < dur - 0.1) {
                    tryPlayMedia(vid);
                  }
                } else if (!vid.paused) {
                  vid.pause();
                }
              }
            } else if (layer.kind === 'audio') {
              const aud = audioElements.get(layer.id);
              if (aud) {
                if (active) {
                  const dur = Number.isFinite(aud.duration) && aud.duration > 0 ? aud.duration : 9999;
                  const clamped = Math.min(dur - 0.05, mediaTime);
                  const diff = clamped - aud.currentTime;
                  if (aud.readyState >= 2 && !aud.seeking && Math.abs(diff) > 0.65) {
                    aud.currentTime = clamped;
                  }
                  if (aud.paused && clamped < dur - 0.1) {
                    tryPlayMedia(aud);
                  }
                } else if (!aud.paused) {
                  aud.pause();
                }
              }
            }
          }
        }

        renderFrameAtTime(ctx, width, height, layers, mediaMap, t, {
          backgroundColor,
          isPlaying: true,
        });

        if (now - lastProgressReport >= 150) {
          lastProgressReport = now;
          const pct = Math.min(96, Math.max(8, Math.round((t / safeDuration) * 90) + 6));
          onProgress({
            active: true,
            progress: pct,
            resolution,
            stage: 'rendering',
            message: `Renderizando ${resolution.toUpperCase()} (${t.toFixed(1)}s / ${safeDuration.toFixed(1)}s)...`,
          });
        }

        if (elapsed < safeDuration) {
          requestAnimationFrame(step);
        } else {
          onProgress({
            active: true,
            progress: 98,
            resolution,
            stage: 'finalizing',
            message: 'Empaquetando video final...',
          });
          setTimeout(() => {
            try {
              recorder.stop();
            } catch {
              // ignore
            }
            resolve();
          }, 180);
        }
      };

      requestAnimationFrame(step);
    });

    const finalBlob = await donePromise;
    const downloadUrl = URL.createObjectURL(finalBlob);
    const fileName = `capaclip_${orientation}_${resolution}_${Date.now()}.${extension}`;

    onProgress({
      active: true,
      progress: 100,
      resolution,
      stage: 'done',
      message: `Clip ${resolution.toUpperCase()} (${width}×${height}) listo para descargar.`,
      downloadUrl,
      fileName,
    });
  } finally {
    cleanup();
  }
}
