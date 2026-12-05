import {
  AspectOrientation,
  EditorLayer,
  ExportResolution,
  LibrarySettings,
  MediaKind,
  TempMediaItem,
} from '../types/editor';
import { apiUrl, formatApiErrorMessage, safeParseJson } from './api';

const DB_NAME = 'capaclip_temp_library_v1';
const DB_VERSION = 1;
const MEDIA_STORE = 'media_items';
const SETTINGS_STORE = 'settings';
const SETTINGS_KEY = 'library_settings';
const PROJECT_KEY = 'active_project_draft';
const LOCAL_STORAGE_PROJECT_KEY = 'capaclip_project_draft_v1';

export interface SavedProjectState {
  orientation: AspectOrientation;
  layers: EditorLayer[];
  selectedLayerId: string | null;
  keepTextOnTop: boolean;
  showSafeZones: boolean;
  exportResolution: ExportResolution;
  currentTime: number;
  updatedAt: number;
}

export const DEFAULT_LIBRARY_SETTINGS: LibrarySettings = {
  maxVideos: 4,
  autoEvictOldest: true,
};

let cachedDbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (cachedDbPromise) return cachedDbPromise;
  cachedDbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(MEDIA_STORE)) {
        db.createObjectStore(MEDIA_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(SETTINGS_STORE)) {
        db.createObjectStore(SETTINGS_STORE);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        cachedDbPromise = null;
      };
      db.onclose = () => {
        cachedDbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      cachedDbPromise = null;
      reject(request.error);
    };
  });
  return cachedDbPromise;
}

export function saveProjectDraftSync(state: SavedProjectState): void {
  const sanitized: SavedProjectState = {
    ...state,
    layers: state.layers.map((l) => ({
      ...l,
      mediaUrl: undefined,
    })),
    updatedAt: Date.now(),
  };
  try {
    localStorage.setItem(LOCAL_STORAGE_PROJECT_KEY, JSON.stringify(sanitized));
  } catch {
    // Ignore quota errors on localStorage; IndexedDB handles larger drafts
  }
}

export async function saveProjectDraft(state: SavedProjectState): Promise<void> {
  const sanitized: SavedProjectState = {
    ...state,
    layers: state.layers.map((l) => ({
      ...l,
      mediaUrl: undefined,
    })),
    updatedAt: Date.now(),
  };
  saveProjectDraftSync(sanitized);
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SETTINGS_STORE, 'readwrite');
      const store = tx.objectStore(SETTINGS_STORE);
      const req = store.put(sanitized, PROJECT_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // localStorage fallback already persisted
  }
}

export async function loadProjectDraft(): Promise<SavedProjectState | null> {
  let idbDraft: SavedProjectState | null = null;
  try {
    const db = await openDb();
    idbDraft = await new Promise((resolve) => {
      const tx = db.transaction(SETTINGS_STORE, 'readonly');
      const store = tx.objectStore(SETTINGS_STORE);
      const req = store.get(PROJECT_KEY);
      req.onsuccess = () => resolve((req.result as SavedProjectState) || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    idbDraft = null;
  }

  let lsDraft: SavedProjectState | null = null;
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_PROJECT_KEY);
    if (raw) {
      lsDraft = JSON.parse(raw) as SavedProjectState;
    }
  } catch {
    lsDraft = null;
  }

  if (idbDraft && lsDraft) {
    return (lsDraft.updatedAt || 0) > (idbDraft.updatedAt || 0) ? lsDraft : idbDraft;
  }
  return lsDraft || idbDraft;
}

export async function clearProjectDraft(): Promise<void> {
  try {
    localStorage.removeItem(LOCAL_STORAGE_PROJECT_KEY);
  } catch {
    // ignore
  }
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(SETTINGS_STORE, 'readwrite');
      const store = tx.objectStore(SETTINGS_STORE);
      const req = store.delete(PROJECT_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

export async function getLibrarySettings(): Promise<LibrarySettings> {
  const db = await openDb();
  return new Promise((resolve) => {
    const tx = db.transaction(SETTINGS_STORE, 'readonly');
    const store = tx.objectStore(SETTINGS_STORE);
    const req = store.get(SETTINGS_KEY);
    req.onsuccess = () => {
      resolve(req.result ? { ...DEFAULT_LIBRARY_SETTINGS, ...req.result } : DEFAULT_LIBRARY_SETTINGS);
    };
    req.onerror = () => resolve(DEFAULT_LIBRARY_SETTINGS);
  });
}

export async function saveLibrarySettings(settings: LibrarySettings): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SETTINGS_STORE, 'readwrite');
    const store = tx.objectStore(SETTINGS_STORE);
    const req = store.put(settings, SETTINGS_KEY);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function listTempMedia(): Promise<TempMediaItem[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(MEDIA_STORE, 'readonly');
    const store = tx.objectStore(MEDIA_STORE);
    const req = store.getAll();
    req.onsuccess = () => {
      const items = (req.result as TempMediaItem[]) || [];
      items.sort((a, b) => b.createdAt - a.createdAt);
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function putTempMedia(item: TempMediaItem): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(MEDIA_STORE, 'readwrite');
    const store = tx.objectStore(MEDIA_STORE);
    const toStore: TempMediaItem = {
      id: item.id,
      name: item.name,
      kind: item.kind,
      mimeType: item.mimeType,
      sizeBytes: item.sizeBytes,
      duration: item.duration,
      width: item.width,
      height: item.height,
      createdAt: item.createdAt,
      lastUsedAt: item.lastUsedAt,
      isCameraSource: item.isCameraSource,
      blob: item.blob,
    };
    const req = store.put(toStore);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function deleteTempMedia(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(MEDIA_STORE, 'readwrite');
    const store = tx.objectStore(MEDIA_STORE);
    const req = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function clearTempLibrary(): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(MEDIA_STORE, 'readwrite');
    const store = tx.objectStore(MEDIA_STORE);
    const req = store.clear();
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function probeMediaMetadata(
  blob: Blob,
  kind: MediaKind
): Promise<{ duration: number; width?: number; height?: number }> {
  const url = URL.createObjectURL(blob);
  try {
    if (kind === 'image') {
      return await new Promise((resolve) => {
        const img = new Image();
        const tid = window.setTimeout(() => resolve({ duration: 5 }), 2500);
        img.onload = () => {
          window.clearTimeout(tid);
          resolve({ duration: 5, width: img.naturalWidth, height: img.naturalHeight });
        };
        img.onerror = () => {
          window.clearTimeout(tid);
          resolve({ duration: 5 });
        };
        img.src = url;
      });
    }

    if (kind === 'audio') {
      return await new Promise((resolve) => {
        const audio = document.createElement('audio');
        audio.preload = 'metadata';
        const tid = window.setTimeout(() => resolve({ duration: 10 }), 2500);
        audio.onloadedmetadata = () => {
          window.clearTimeout(tid);
          const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 10;
          resolve({ duration: dur });
        };
        audio.onerror = () => {
          window.clearTimeout(tid);
          resolve({ duration: 10 });
        };
        audio.src = url;
        audio.load();
      });
    }

    return await new Promise((resolve) => {
      const video = document.createElement('video');
      video.preload = 'metadata';
      video.muted = true;
      video.playsInline = true;
      let resolved = false;
      let safetyTimer = 0;
      const finish = (dur: number) => {
        if (resolved) return;
        resolved = true;
        window.clearTimeout(safetyTimer);
        resolve({
          duration: Number.isFinite(dur) && dur > 0 ? dur : 6,
          width: video.videoWidth || undefined,
          height: video.videoHeight || undefined,
        });
      };
      safetyTimer = window.setTimeout(() => finish(6), 2500);
      video.onloadedmetadata = () => {
        if (Number.isFinite(video.duration) && video.duration > 0) {
          finish(video.duration);
        } else {
          // MediaRecorder WebM files report Infinity until sought to end
          video.ontimeupdate = () => {
            video.ontimeupdate = null;
            finish(video.duration);
          };
          video.currentTime = 1e7;
          window.setTimeout(() => finish(6), 600);
        }
      };
      video.onerror = () => finish(6);
      video.src = url;
      video.load();
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

const NON_WEB_VIDEO_EXTS = new Set([
  'mkv',
  'avi',
  'wmv',
  'flv',
  'ts',
  'm2ts',
  'mts',
  '3gp',
  '3g2',
  'mpg',
  'mpeg',
  'vob',
  'asf',
  'rmvb',
  'ogv',
  'divx',
  'xvid',
]);

const NON_WEB_AUDIO_EXTS = new Set(['wma', 'amr', 'ac3', 'dts', 'aiff', 'aif']);

function getFileExtension(name: string): string {
  const idx = name.lastIndexOf('.');
  if (idx === -1) return '';
  return name.slice(idx + 1).toLowerCase().trim();
}

export function detectMediaKind(file: File, preferredKind?: MediaKind): MediaKind {
  if (preferredKind) return preferredKind;
  if (file.type.startsWith('image/')) return 'image';
  if (file.type.startsWith('audio/')) return 'audio';
  if (file.type.startsWith('video/')) return 'video';

  const ext = getFileExtension(file.name);
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'svg'].includes(ext)) {
    return 'image';
  }
  if (
    ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'wma', 'amr', 'aiff', 'aif', 'ac3'].includes(ext)
  ) {
    return 'audio';
  }
  return 'video';
}

export async function checkBrowserPlayability(
  blob: Blob,
  name: string,
  kind: MediaKind
): Promise<boolean> {
  if (kind === 'image') return true;
  const ext = getFileExtension(name);

  if (kind === 'video' && NON_WEB_VIDEO_EXTS.has(ext)) {
    return false;
  }
  if (kind === 'audio' && NON_WEB_AUDIO_EXTS.has(ext)) {
    return false;
  }

  const url = URL.createObjectURL(blob);
  try {
    if (kind === 'audio') {
      return await new Promise<boolean>((resolve) => {
        const audio = document.createElement('audio');
        audio.preload = 'auto';
        let settled = false;
        const done = (ok: boolean) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(tid);
          audio.onloadeddata = null;
          audio.oncanplay = null;
          audio.onerror = null;
          audio.pause();
          audio.removeAttribute('src');
          audio.load();
          resolve(ok);
        };
        const tid = window.setTimeout(() => done(false), 3500);
        audio.onloadeddata = () => done(true);
        audio.oncanplay = () => done(true);
        audio.onerror = () => done(false);
        audio.src = url;
        audio.load();
      });
    }

    return await new Promise<boolean>((resolve) => {
      const video = document.createElement('video');
      video.preload = 'auto';
      video.muted = true;
      video.playsInline = true;
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(tid);
        video.onloadeddata = null;
        video.oncanplay = null;
        video.onerror = null;
        video.pause();
        video.removeAttribute('src');
        video.load();
        resolve(ok);
      };
      const tid = window.setTimeout(() => {
        done(video.readyState >= 1 && video.videoWidth > 0 && video.videoHeight > 0);
      }, 6500);

      const checkFrame = () => {
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          done(true);
        } else {
          // Audio-only decode happens when browser lacks the video codec (e.g. HEVC/AV1)
          done(false);
        }
      };

      video.onloadeddata = checkFrame;
      video.oncanplay = checkFrame;
      video.onerror = () => done(false);
      video.src = url;
      video.load();
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function transcodeMediaOnServer(
  blob: Blob,
  fileName: string,
  kind: 'video' | 'audio'
): Promise<{ blob: Blob; fileName: string; mimeType: string }> {
  const safeEncodedName = encodeURIComponent(fileName || 'video.bin');
  const CHUNK_THRESHOLD = 16 * 1024 * 1024;
  const CHUNK_SIZE = 12 * 1024 * 1024;

  let res: Response;
  if (blob.size > CHUNK_THRESHOLD) {
    const uploadId = `up-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    for (let offset = 0; offset < blob.size; offset += CHUNK_SIZE) {
      const slice = blob.slice(offset, offset + CHUNK_SIZE);
      const chunkRes = await fetch(apiUrl('/api/convert-media-chunk'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Upload-Id': uploadId,
          'X-File-Name': safeEncodedName,
        },
        body: slice,
      });
      if (!chunkRes.ok) {
        throw new Error('Error al subir el video por partes para conversión.');
      }
    }
    res = await fetch(apiUrl('/api/convert-media'), {
      method: 'POST',
      headers: {
        'X-Upload-Id': uploadId,
        'X-File-Name': safeEncodedName,
        'X-Media-Kind': kind,
      },
    });
  } else {
    res = await fetch(apiUrl('/api/convert-media'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': safeEncodedName,
        'X-Media-Kind': kind,
      },
      body: blob,
    });
  }

  if (!res.ok) {
    const parsed = await safeParseJson<{ error?: string }>(res);
    throw new Error(formatApiErrorMessage(res, parsed, 'No se pudo convertir el formato del archivo'));
  }

  const outArrayBuffer = await res.arrayBuffer();
  const mimeType = kind === 'audio' ? 'audio/mp4' : 'video/mp4';
  const outBlob = new Blob([outArrayBuffer], { type: mimeType });
  if (outBlob.size === 0) {
    throw new Error('El archivo convertido está vacío.');
  }
  const baseName = fileName.replace(/\.[^/.]+$/, '') || 'media';
  const outExt = kind === 'audio' ? 'm4a' : 'mp4';
  return {
    blob: outBlob,
    fileName: `${baseName}.${outExt}`,
    mimeType,
  };
}

export async function prepareCompatibleMedia(
  file: Blob,
  name: string,
  kind: MediaKind,
  onStatus?: (message: string) => void
): Promise<{ blob: Blob; name: string; converted: boolean }> {
  if (kind === 'image') {
    return { blob: file, name, converted: false };
  }

  const isPlayable = await checkBrowserPlayability(file, name, kind);
  if (isPlayable) {
    return { blob: file, name, converted: false };
  }

  onStatus?.(`Convirtiendo "${name}" a formato compatible...`);
  const converted = await transcodeMediaOnServer(file, name, kind);
  return {
    blob: converted.blob,
    name: converted.fileName,
    converted: true,
  };
}

export async function addMediaWithLimit(
  file: Blob,
  name: string,
  kind: MediaKind,
  settings: LibrarySettings,
  activeMediaIds: Set<string>,
  isCameraSource = false
): Promise<{
  item: TempMediaItem;
  evictedNames: string[];
  evictedIds: string[];
  persisted: boolean;
}> {
  let existing: TempMediaItem[] = [];
  try {
    existing = await listTempMedia();
  } catch {
    existing = [];
  }
  const evictedNames: string[] = [];
  const evictedIds: string[] = [];

  if (kind === 'video') {
    const videos = existing.filter((m) => m.kind === 'video');
    if (videos.length >= settings.maxVideos) {
      if (!settings.autoEvictOldest) {
        throw new Error(
          `Límite alcanzado (${settings.maxVideos} videos). Elimina uno o activa la limpieza automática.`
        );
      }
      const sorted = [...videos].sort((a, b) => {
        const aInUse = activeMediaIds.has(a.id) ? 1 : 0;
        const bInUse = activeMediaIds.has(b.id) ? 1 : 0;
        if (aInUse !== bInUse) return aInUse - bInUse;
        return a.lastUsedAt - b.lastUsedAt;
      });
      const toEvictCount = videos.length - settings.maxVideos + 1;
      for (let i = 0; i < toEvictCount; i++) {
        const victim = sorted[i];
        if (victim) {
          await deleteTempMedia(victim.id).catch(() => {});
          evictedNames.push(victim.name);
          evictedIds.push(victim.id);
        }
      }
    }
  }

  const meta = await probeMediaMetadata(file, kind);
  const now = Date.now();
  const item: TempMediaItem = {
    id: `media-${now}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    kind,
    mimeType: file.type || (kind === 'video' ? 'video/mp4' : kind === 'audio' ? 'audio/mpeg' : 'image/png'),
    sizeBytes: file.size,
    duration: meta.duration,
    width: meta.width,
    height: meta.height,
    createdAt: now,
    lastUsedAt: now,
    isCameraSource,
    blob: file,
  };

  let persisted = true;
  try {
    await putTempMedia(item);
  } catch {
    persisted = false;
  }
  return { item, evictedNames, evictedIds, persisted };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

/**
 * Generates real playable WebM clips in-browser (Gameplay + Facecam + Overlay)
 * so users can immediately test the multi-layer studio, reordering, and 1080p/4K export.
 */
async function renderCanvasToWebmBlob(
  width: number,
  height: number,
  durationSec: number,
  drawFrame: (ctx: CanvasRenderingContext2D, t: number, w: number, h: number) => void
): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const stream = canvas.captureStream(30);
  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
    ? 'video/webm;codecs=vp8'
    : 'video/webm';

  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: 2_500_000,
  });

  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  return new Promise((resolve) => {
    recorder.onstop = () => {
      resolve(new Blob(chunks, { type: 'video/webm' }));
    };

    recorder.start(100);
    const startMs = performance.now();
    const totalMs = durationSec * 1000;

    const tick = () => {
      const elapsed = performance.now() - startMs;
      const t = Math.min(durationSec, elapsed / 1000);
      drawFrame(ctx, t, width, height);
      if (elapsed < totalMs) {
        requestAnimationFrame(tick);
      } else {
        recorder.stop();
      }
    };
    tick();
  });
}

export async function generateDemoClips(): Promise<{
  gameplayBlob: Blob;
  cameraBlob: Blob;
}> {
  const gameplayBlob = await renderCanvasToWebmBlob(960, 540, 6, (ctx, t, w, h) => {
    // Stylized tactical arena gameplay motion
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#0F172A');
    grad.addColorStop(0.5, '#1E1B4B');
    grad.addColorStop(1, '#090D16');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Perspective horizon grid
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.22)';
    ctx.lineWidth = 2;
    const offset = (t * 140) % 60;
    for (let y = h * 0.45; y < h; y += 36) {
      ctx.beginPath();
      ctx.moveTo(0, y + (offset * (y / h)));
      ctx.lineTo(w, y + (offset * (y / h)));
      ctx.stroke();
    }
    for (let x = -w; x < w * 2; x += 90) {
      ctx.beginPath();
      ctx.moveTo(w / 2, h * 0.38);
      ctx.lineTo(x, h);
      ctx.stroke();
    }

    // Moving target / action orb
    const cx = w * (0.25 + 0.5 * (0.5 + 0.5 * Math.sin(t * 2.1)));
    const cy = h * (0.48 + 0.14 * Math.cos(t * 3.4));
    ctx.fillStyle = '#F43F5E';
    ctx.beginPath();
    ctx.arc(cx, cy, 34, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#FDA4AF';
    ctx.lineWidth = 4;
    ctx.stroke();

    // Crosshair
    ctx.strokeStyle = '#34D399';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, 24, 0, Math.PI * 2);
    ctx.moveTo(w / 2 - 36, h / 2);
    ctx.lineTo(w / 2 - 12, h / 2);
    ctx.moveTo(w / 2 + 12, h / 2);
    ctx.lineTo(w / 2 + 36, h / 2);
    ctx.stroke();

    // HUD score bar
    ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
    ctx.fillRect(28, 24, 210, 44);
    ctx.fillStyle = '#F8FAFC';
    ctx.font = 'bold 20px sans-serif';
    ctx.fillText(`ARENA CLIP · ${(t * 120).toFixed(0)} PTS`, 42, 53);
  });

  const cameraBlob = await renderCanvasToWebmBlob(640, 480, 6, (ctx, t, w, h) => {
    // Warm studio facecam frame
    const bg = ctx.createRadialGradient(w * 0.5, h * 0.4, 30, w * 0.5, h * 0.5, w * 0.8);
    bg.addColorStop(0, '#312E81');
    bg.addColorStop(1, '#111827');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle studio rim light
    ctx.fillStyle = 'rgba(244, 63, 94, 0.18)';
    ctx.beginPath();
    ctx.arc(w * 0.82, h * 0.25, 130, 0, Math.PI * 2);
    ctx.fill();

    // Stylized streamer silhouette + animated head tilt
    const bob = Math.sin(t * 4) * 6;
    ctx.fillStyle = '#1F2937';
    ctx.beginPath();
    ctx.ellipse(w / 2, h * 0.92 + bob * 0.4, 155, 130, 0, Math.PI, 0);
    ctx.fill();

    // Headphones & head
    ctx.fillStyle = '#FBBF24';
    ctx.beginPath();
    ctx.arc(w / 2, h * 0.48 + bob, 72, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#F43F5E';
    ctx.lineWidth = 14;
    ctx.beginPath();
    ctx.arc(w / 2, h * 0.48 + bob, 82, Math.PI * 1.05, Math.PI * 1.95);
    ctx.stroke();

    // Mic icon / label
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(18, h - 48, 165, 32);
    ctx.fillStyle = '#F8FAFC';
    ctx.font = 'bold 16px sans-serif';
    ctx.fillText('CAM STREAMER', 30, h - 26);
  });

  return { gameplayBlob, cameraBlob };
}
