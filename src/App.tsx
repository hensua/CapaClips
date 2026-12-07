import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { User } from 'firebase/auth';
import {
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Clock,
  Cloud,
  Cookie,
  Copy,
  Crop,
  Download,
  ExternalLink,
  Eye,
  Film,
  Flame,
  HardDrive,
  Hash,
  HelpCircle,
  Image as ImageIcon,
  Link2,
  Loader2,
  LogOut,
  Monitor,
  Pencil,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Share2,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  Users,
  Wand2,
  X,
  Youtube,
} from 'lucide-react';
import { AutoClipPlayer } from './components/AutoClipPlayer';
import { FastClipVideo } from './components/FastClipVideo';
import { FramingStudioModal } from './components/FramingStudioModal';
import {
  AspectOrientation,
  CamQuadrant,
  ClipCandidate,
  ClipSelectionCriteria,
  CreatorWatermark,
  DetectedLayoutResult,
  DualCamSplitMode,
  EditorLayer,
  ExportResolution,
  FacebookAccountInfo,
  GeneratedClipSession,
  GeneratorSourceMode,
  ResolveLinkResult,
  SavedFacebookMeta,
  SocialPlatform,
  SocialUploadRecord,
  SubtitleCue,
  TempMediaItem,
  TikTokAccountInfo,
  YouTubeChannelInfo,
  YouTubePrivacyStatus,
} from './types/editor';
import { generateSubtitlesFromBlob } from './utils/audioExtractor';
import {
  analyzeClipTitleAndReason,
  buildAutoClipLayers,
  detectLayoutFromServerClip,
  detectOptimalClipLayout,
  getDualCamPresetBoxes,
  getPresetBoxForQuadrant,
} from './utils/autoLayoutDetector';
import {
  downloadMediaChunked,
  fetchMediaBlobChunked,
  renderClipToMp4,
  restoreClipToServer,
} from './utils/exporter';
import {
  buildRawVaultKeys,
  buildRenderedVaultKeys,
  clearVaultClips,
  deleteVaultClipsForSession,
  getVaultClipBlob,
  getVaultStats,
  saveVaultClip,
  VaultStatsSummary,
} from './utils/clipVault';
import {
  clearAllUserClips,
  deleteUserClip,
  deleteUserWatermark,
  loadUserProfile,
  saveUserProfile,
  signInUserProfile,
  signOutUserProfile,
  StoredClipDoc,
  StoredWatermarkDoc,
  subscribeAuthUser,
  subscribeUserClips,
  subscribeUserWatermarks,
  upsertUserClip,
  upsertUserWatermark,
} from './utils/firebase';
import {
  clearSocialSessionToken,
  connectSocialPlatform,
  disconnectSocialPlatform,
  getSocialSessionToken,
} from './utils/socialAuth';
import { prepareCompatibleMedia, probeMediaMetadata } from './utils/tempLibrary';
import {
  clearYouTubeAccessToken,
  connectYouTubeChannel,
  disconnectYouTubeChannel,
  getYouTubeAccessToken,
  initYouTubeAuth,
} from './utils/youtubeAuth';
import { ENABLE_TIKTOK_AND_FACEBOOK } from './utils/featureFlags';
import {
  apiFetch,
  apiUrl,
  formatApiErrorMessage,
  isStaticOnlyHost,
  safeParseJson,
} from './utils/api';

function formatDurationBadge(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function formatStorageBytes(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

interface StorageStatsData {
  diskTotalBytes: number;
  diskFreeBytes: number;
  diskUsedBytes: number;
  appMediaUsedBytes: number;
  renderedClipsBytes: number;
  renderedClipsCount: number;
  sourceClipsBytes: number;
  sourceClipsCount: number;
  watermarksBytes: number;
  watermarksCount: number;
}

function formatTimeMark(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function formatRelativeClipDate(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffMin = Math.max(1, Math.round((Date.now() - ts) / 60000));
  if (diffMin < 60) return `hace ${diffMin} min`;
  const diffH = Math.round(diffMin / 60);
  if (diffH < 24) return `hace ${diffH} h`;
  const diffD = Math.round(diffH / 24);
  if (diffD < 30) return `hace ${diffD} d`;
  return new Date(ts).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
}

const ACCOUNT_SESSIONS_STORAGE_KEY = 'capaclip.sessions.v2';
const COMMUNITY_CLIP_STATUS_STORAGE_KEY = 'capaclip.community_clip_status.v1';
const PREFS_STORAGE_KEY = 'capaclip.prefs.v1';
const SOCIAL_META_STORAGE_KEY = 'capaclip.social_meta.v1';
const WATERMARKS_STORAGE_KEY = 'capaclip.watermarks.v1';
const SELECTED_WATERMARK_STORAGE_KEY = 'capaclip.selected_watermark.v1';

const DEFAULT_CUSTOM_HASHTAGS = '#Shorts #Clips';
const DEFAULT_WATERMARK_SCALE_PERCENT = 70;
const DEFAULT_WATERMARK_POS_X = 50;
const DEFAULT_WATERMARK_POS_Y = 1411;
const PAGE_WATERMARK_ID = 'page-watermark';
const DEFAULT_PAGE_WATERMARK_NAME = 'Mi página de clips';

interface SavedSocialMetaStore {
  youtube?: YouTubeChannelInfo | null;
  tiktok?: TikTokAccountInfo | null;
  facebook?: SavedFacebookMeta | null;
  selectedFbPageId?: string;
}

interface CommunityClipLocalStatus {
  viewedIds: Set<string>;
  dismissedIds: Set<string>;
}

function getCommunityClipStatusStorageKey(uid: string | null): string {
  return uid
    ? `${COMMUNITY_CLIP_STATUS_STORAGE_KEY}.${encodeURIComponent(uid)}`
    : `${COMMUNITY_CLIP_STATUS_STORAGE_KEY}.guest`;
}

function loadCommunityClipStatus(uid: string | null): CommunityClipLocalStatus {
  try {
    const raw = window.localStorage.getItem(getCommunityClipStatusStorageKey(uid));
    if (!raw) return { viewedIds: new Set(), dismissedIds: new Set() };
    const parsed = JSON.parse(raw) as {
      viewedIds?: unknown;
      dismissedIds?: unknown;
    };
    return {
      viewedIds: new Set(
        Array.isArray(parsed.viewedIds)
          ? parsed.viewedIds.filter((id): id is string => typeof id === 'string')
          : []
      ),
      dismissedIds: new Set(
        Array.isArray(parsed.dismissedIds)
          ? parsed.dismissedIds.filter((id): id is string => typeof id === 'string')
          : []
      ),
    };
  } catch {
    return { viewedIds: new Set(), dismissedIds: new Set() };
  }
}

function loadSavedSocialMeta(): SavedSocialMetaStore {
  try {
    const raw = window.localStorage.getItem(SOCIAL_META_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as SavedSocialMetaStore | null;
    if (!parsed || typeof parsed !== 'object') return {};
    return {
      youtube: parsed.youtube && parsed.youtube.id ? parsed.youtube : null,
      tiktok: parsed.tiktok && parsed.tiktok.openId ? parsed.tiktok : null,
      facebook: parsed.facebook && parsed.facebook.id ? parsed.facebook : null,
      selectedFbPageId: typeof parsed.selectedFbPageId === 'string' ? parsed.selectedFbPageId : '',
    };
  } catch {
    return {};
  }
}

function loadSavedWatermarks(): CreatorWatermark[] {
  try {
    const raw = window.localStorage.getItem(WATERMARKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (w): w is CreatorWatermark =>
          Boolean(
            w &&
              typeof w.id === 'string' &&
              typeof w.creatorName === 'string' &&
              typeof w.imageDataUrl === 'string' &&
              w.imageDataUrl.startsWith('data:image/')
          )
      )
      .slice(0, 100)
      .map((w) => {
        const isPage = w.kind === 'page' || w.id === PAGE_WATERMARK_ID;
        return {
          ...w,
          kind: isPage ? 'page' : 'creator',
          isActive: w.isActive !== false,
          scalePercent:
            typeof w.scalePercent === 'number' && Number.isFinite(w.scalePercent)
              ? w.scalePercent
              : DEFAULT_WATERMARK_SCALE_PERCENT,
          posX:
            typeof w.posX === 'number' && Number.isFinite(w.posX)
              ? Math.max(0, Math.min(100, w.posX))
              : DEFAULT_WATERMARK_POS_X,
          posY:
            typeof w.posY === 'number' && Number.isFinite(w.posY)
              ? w.posY
              : DEFAULT_WATERMARK_POS_Y,
          createdAt: typeof w.createdAt === 'number' ? w.createdAt : Date.now(),
        };
      });
  } catch {
    return [];
  }
}

function loadSelectedWatermarkId(): string {
  try {
    const saved = window.localStorage.getItem(SELECTED_WATERMARK_STORAGE_KEY) || '';
    return saved === PAGE_WATERMARK_ID ? '' : saved;
  } catch {
    return '';
  }
}

async function normalizeWatermarkImageFile(
  file: File
): Promise<{ dataUrl: string; width: number; height: number }> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('No se pudo leer la imagen de marca de agua.'));
      el.src = objectUrl;
    });

    const natW = Math.max(1, img.naturalWidth || 512);
    const natH = Math.max(1, img.naturalHeight || 512);
    const maxDims = [960, 720, 540, 380];

    for (const maxDim of maxDims) {
      const ratio = Math.min(1, maxDim / Math.max(natW, natH));
      const tw = Math.max(2, Math.round(natW * ratio));
      const th = Math.max(2, Math.round(natH * ratio));
      const canvas = document.createElement('canvas');
      canvas.width = tw;
      canvas.height = th;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('No se pudo procesar la imagen.');
      ctx.clearRect(0, 0, tw, th);
      ctx.drawImage(img, 0, 0, tw, th);

      const pngUrl = canvas.toDataURL('image/png');
      if (pngUrl.length <= 600_000) {
        return { dataUrl: pngUrl, width: tw, height: th };
      }

      const webpUrl = canvas.toDataURL('image/webp', 0.88);
      if (webpUrl.length <= 600_000) {
        return { dataUrl: webpUrl, width: tw, height: th };
      }
    }

    throw new Error('La imagen es demasiado pesada. Usa un PNG o WEBP más ligero.');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function buildWatermarkLayer(
  wm: CreatorWatermark,
  orientation: AspectOrientation,
  duration: number,
  roleOverride?: 'creator' | 'page'
): EditorLayer {
  const safeScale = Math.max(
    5,
    Math.min(200, Number(wm.scalePercent) || DEFAULT_WATERMARK_SCALE_PERCENT)
  );
  const rawPosX =
    typeof wm.posX === 'number' && Number.isFinite(wm.posX)
      ? wm.posX
      : DEFAULT_WATERMARK_POS_X;
  const safePosX = Math.max(0, Math.min(100, rawPosX));
  const safePosY = Math.max(
    0,
    Math.min(1920, Number.isFinite(wm.posY) ? wm.posY : DEFAULT_WATERMARK_POS_Y)
  );

  // Scale percentage is relative to the 1080p short-axis base (70% => 756px wide on 1080x1920)
  const widthPct =
    orientation === 'vertical'
      ? safeScale
      : Number(((safeScale * 1080) / 1920).toFixed(3));
  const canvasW = orientation === 'vertical' ? 1080 : 1920;
  const canvasH = orientation === 'vertical' ? 1920 : 1080;
  const natW = Math.max(1, wm.naturalWidth || 1080);
  const natH = Math.max(1, wm.naturalHeight || 320);
  const boxWPx = (widthPct / 100) * canvasW;
  const boxHPx = (boxWPx * natH) / natW;
  const heightPct = Number(Math.max(4, Math.min(80, (boxHPx / canvasH) * 100)).toFixed(3));
  const yPct = Number(((safePosY / 1920) * 100).toFixed(6));
  const role: 'creator' | 'page' =
    roleOverride || (wm.kind === 'page' || wm.id === PAGE_WATERMARK_ID ? 'page' : 'creator');

  return {
    id: `wm-${role}-${wm.id}-${orientation}`,
    name: role === 'page' ? `Página · ${wm.creatorName}` : `Marca · ${wm.creatorName}`,
    kind: 'image',
    mediaId: wm.id,
    mediaUrl: wm.imageDataUrl,
    watermarkId: wm.id,
    watermarkRole: role,
    startTime: 0,
    duration: Math.max(2, duration || 15),
    trimStart: 0,
    x: safePosX,
    y: yPct,
    width: widthPct,
    height: heightPct,
    rotation: 0,
    opacity: 1,
    objectFit: 'contain',
    borderRadius: 0,
    borderWidth: 0,
    borderColor: '#FFFFFF',
    volume: 0,
    muted: true,
    visible: true,
    locked: true,
  };
}

function insertWatermarksIntoLayers(
  layers: EditorLayer[],
  wmLayers: Array<EditorLayer | null | undefined>
): EditorLayer[] {
  const withoutExisting = layers.filter((l) => l.kind !== 'image');
  const validWm = wmLayers.filter((l): l is EditorLayer => Boolean(l));
  if (validWm.length === 0) return withoutExisting;
  const subs = withoutExisting.filter((l) => l.kind === 'subtitle');
  const rest = withoutExisting.filter((l) => l.kind !== 'subtitle');
  return [...subs, ...validWm, ...rest];
}

function buildCombinedWatermarkLayers(
  creatorWm: CreatorWatermark | null | undefined,
  pageWm: CreatorWatermark | null | undefined,
  orientation: AspectOrientation,
  duration: number
): EditorLayer[] {
  const out: EditorLayer[] = [];
  if (pageWm) out.push(buildWatermarkLayer(pageWm, orientation, duration, 'page'));
  if (creatorWm) out.push(buildWatermarkLayer(creatorWm, orientation, duration, 'creator'));
  return out;
}

interface SavedPrefs {
  orientation: AspectOrientation;
  exportResolution: ExportResolution;
  clipCount: 1 | 3 | 5;
  autoSubtitles: boolean;
  selectionCriteria: ClipSelectionCriteria;
  customHashtags: string;
  generatorMode: GeneratorSourceMode;
  lastSourceUrl: string;
  communitySort: 'date' | 'view';
  communityTime: 'day' | 'week' | 'month' | 'all';
}

interface ActiveClipJob {
  id: string;
  candidateId?: string;
  title: string;
  stage: string;
  startedAt: number;
}

interface JobTask {
  id: string;
  candidateId?: string;
  title: string;
  run: (onProgress: (stage: string) => void) => Promise<void>;
}

function canStreamDirectlyInBrowser(cand: ClipCandidate): boolean {
  if (!cand?.streamUrl) return false;
  if (!/^https?:\/\//i.test(cand.streamUrl) && !cand.streamUrl.startsWith('/api/')) {
    return false;
  }
  return (
    cand.sourceKind === 'kick-clip' ||
    cand.sourceKind === 'direct' ||
    (cand.sourceKind === 'kick-vod' && /\.m3u8(\?|$)/i.test(cand.streamUrl))
  );
}

function attachSubtitleCuesToLayers(
  mediaId: string,
  cues: SubtitleCue[],
  duration: number,
  layersVertical: EditorLayer[],
  layersHorizontal: EditorLayer[]
): void {
  if (!cues || cues.length === 0) return;
  const subDur = Math.max(cues[cues.length - 1]?.end || duration, duration);
  const makeSub = (yPct: number): EditorLayer => ({
    id: `sub-${mediaId}-${yPct}`,
    name: 'Subtítulos Auto',
    kind: 'subtitle',
    startTime: 0,
    duration: subDur,
    trimStart: 0,
    x: 50,
    y: yPct,
    width: 88,
    height: 18,
    rotation: 0,
    opacity: 1,
    objectFit: 'contain',
    borderRadius: 0,
    borderWidth: 0,
    borderColor: '#FFFFFF',
    volume: 0,
    muted: true,
    visible: true,
    locked: false,
    fontSize: 56,
    textColor: '#FACC15',
    subtitleStyle: 'tiktok-bold',
    subtitleHighlightColor: '#E11D48',
    subtitleCues: cues,
  });
  if (!layersVertical.some((l) => l.kind === 'subtitle')) {
    layersVertical.unshift(makeSub(77));
  }
  if (!layersHorizontal.some((l) => l.kind === 'subtitle')) {
    layersHorizontal.unshift(makeSub(83));
  }
}

function trimLayersToRange(
  layers: EditorLayer[],
  start: number,
  duration: number
): EditorLayer[] {
  const end = start + duration;
  return layers.flatMap((layer) => {
    const overlapStart = Math.max(start, layer.startTime);
    const overlapEnd = Math.min(end, layer.startTime + layer.duration);
    if (overlapEnd <= overlapStart) return [];

    const subtitleCues = layer.subtitleCues
      ?.map((cue) => ({
        ...cue,
        start: Math.max(0, cue.start - start),
        end: Math.min(duration, cue.end - start),
      }))
      .filter((cue) => cue.end > cue.start);

    return [{
      ...layer,
      startTime: overlapStart - start,
      duration: overlapEnd - overlapStart,
      trimStart: (layer.trimStart || 0) + overlapStart - layer.startTime,
      ...(subtitleCues ? { subtitleCues } : {}),
    }];
  });
}

function trimSubtitleCues(
  cues: SubtitleCue[] | undefined,
  start: number,
  duration: number
): SubtitleCue[] | undefined {
  if (!cues) return undefined;
  return cues
    .map((cue) => ({
      ...cue,
      start: Math.max(0, cue.start - start),
      end: Math.min(duration, cue.end - start),
    }))
    .filter((cue) => cue.end > cue.start);
}

function normalizeHashtagsList(raw: string): string[] {
  const tokens = raw
    .split(/[\s,;]+/)
    .map((t) => t.trim().replace(/^#+/, '').replace(/[^\p{L}\p{N}_]+/gu, ''))
    .filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tok of tokens) {
    const key = tok.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(`#${tok}`);
    if (out.length >= 15) break;
  }
  return out;
}

function formatHashtagsFooter(raw: string): string {
  const tags = normalizeHashtagsList(raw);
  return tags.length > 0 ? tags.join(' ') : DEFAULT_CUSTOM_HASHTAGS;
}

function appendCustomHashtags(description: string, customHashtagsRaw: string): string {
  const footer = formatHashtagsFooter(customHashtagsRaw);
  const customKeys = new Set(
    normalizeHashtagsList(footer).map((tag) => tag.toLowerCase())
  );

  const lines = description.replace(/\r\n/g, '\n').split('\n');
  while (lines.length > 0) {
    const last = lines[lines.length - 1].trim();
    if (!last) {
      lines.pop();
      continue;
    }
    const words = last.split(/\s+/);
    const allHashtags = words.every((w) => /^#[\p{L}\p{N}_]+$/u.test(w));
    const matchesCustom = words.some((w) => customKeys.has(w.toLowerCase()));
    if (allHashtags && matchesCustom) {
      lines.pop();
      continue;
    }
    break;
  }

  const body = lines.join('\n').trim();
  if (!body) return footer;
  return `${body}\n\n${footer}`.slice(0, 5000);
}

function loadSavedPrefs(): SavedPrefs {
  const defaults: SavedPrefs = {
    orientation: 'vertical',
    exportResolution: '1080p',
    clipCount: 3,
    autoSubtitles: false,
    selectionCriteria: 'auto',
    customHashtags: DEFAULT_CUSTOM_HASHTAGS,
    generatorMode: 'live-vod',
    lastSourceUrl: '',
    communitySort: 'date',
    communityTime: 'month',
  };
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<SavedPrefs>;
    const validCriteria =
      parsed.selectionCriteria === 'chat' ||
      parsed.selectionCriteria === 'reactions' ||
      parsed.selectionCriteria === 'action' ||
      parsed.selectionCriteria === 'talk'
        ? parsed.selectionCriteria
        : 'auto';
    const validTime =
      parsed.communityTime === 'day' ||
      parsed.communityTime === 'week' ||
      parsed.communityTime === 'all'
        ? parsed.communityTime
        : 'month';
    return {
      orientation: parsed.orientation === 'horizontal' ? 'horizontal' : 'vertical',
      exportResolution: parsed.exportResolution === '4k' ? '4k' : '1080p',
      clipCount: parsed.clipCount === 1 || parsed.clipCount === 5 ? parsed.clipCount : 3,
      autoSubtitles: Boolean(parsed.autoSubtitles),
      selectionCriteria: validCriteria,
      customHashtags:
        typeof parsed.customHashtags === 'string' && parsed.customHashtags.trim()
          ? parsed.customHashtags
          : DEFAULT_CUSTOM_HASHTAGS,
      generatorMode: parsed.generatorMode === 'community-clips' ? 'community-clips' : 'live-vod',
      lastSourceUrl: typeof parsed.lastSourceUrl === 'string' ? parsed.lastSourceUrl : '',
      communitySort: parsed.communitySort === 'view' ? 'view' : 'date',
      communityTime: validTime,
    };
  } catch {
    return defaults;
  }
}

function sanitizeSessionsForStorage(list: GeneratedClipSession[]): GeneratedClipSession[] {
  return list.slice(0, 200).map((s) => ({
    ...s,
    isRendering: false,
    renderError: null,
    renderedUrl: s.renderedUrl?.startsWith('blob:') ? undefined : s.renderedUrl,
    rawMediaUrl: s.rawMediaUrl?.startsWith('blob:') ? undefined : s.rawMediaUrl,
    layersVertical: (s.layersVertical || []).map((l) => ({
      ...l,
      mediaUrl: l.mediaUrl?.startsWith('blob:') ? undefined : l.mediaUrl,
    })),
    layersHorizontal: (s.layersHorizontal || []).map((l) => ({
      ...l,
      mediaUrl: l.mediaUrl?.startsWith('blob:') ? undefined : l.mediaUrl,
    })),
  }));
}

function getSessionsStorageKey(uid: string | null): string {
  return uid
    ? `${ACCOUNT_SESSIONS_STORAGE_KEY}.${encodeURIComponent(uid)}`
    : `${ACCOUNT_SESSIONS_STORAGE_KEY}.guest`;
}

function loadSavedSessions(uid: string | null): GeneratedClipSession[] {
  try {
    const raw = window.localStorage.getItem(getSessionsStorageKey(uid));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    return parsed
      .filter((item): item is GeneratedClipSession => Boolean(item && item.id && item.mediaId))
      .slice(0, 200)
      .map((s) => {
        const created = typeof s.createdAt === 'number' ? s.createdAt : now - 60_000;
        const uploads = { ...(s.uploads || {}) };
        if (!uploads.youtube && (s.youtubeVideoId || s.youtubeUploadUrl)) {
          uploads.youtube = {
            platform: 'youtube',
            uploadedAt: created,
            postId: s.youtubeVideoId,
            postUrl: s.youtubeUploadUrl,
            statusLabel: 'Subido a YouTube',
          };
        }
        return {
          ...s,
          createdAt: created,
          isRendering: false,
          mediaAvailable: undefined,
          renderedUrl: undefined,
          rawMediaUrl: undefined,
          layersVertical: (s.layersVertical || []).map((l) => ({
            ...l,
            mediaUrl:
              l.kind === 'image' && l.mediaUrl?.startsWith('data:image/')
                ? l.mediaUrl
                : undefined,
          })),
          layersHorizontal: (s.layersHorizontal || []).map((l) => ({
            ...l,
            mediaUrl:
              l.kind === 'image' && l.mediaUrl?.startsWith('data:image/')
                ? l.mediaUrl
                : undefined,
          })),
          uploads,
        };
      });
  } catch {
    return [];
  }
}

function formatCreatedLabel(createdAt: number, isFresh: boolean): string {
  const date = new Date(createdAt || Date.now());
  const timeStr = date.toLocaleTimeString('es-ES', {
    hour: '2-digit',
    minute: '2-digit',
  });
  if (isFresh) {
    return `Nuevo · ${timeStr}`;
  }
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return `Guardado hoy · ${timeStr}`;
  }
  const dayStr = date.toLocaleDateString('es-ES', {
    day: 'numeric',
    month: 'short',
  });
  return `Guardado ${dayStr} · ${timeStr}`;
}

function buildDefaultShortTitle(
  sess: GeneratedClipSession,
  platform: SocialPlatform = 'youtube'
): string {
  const base = (sess.title || 'Momento destacado').replace(/\s+/g, ' ').trim();
  if (platform !== 'youtube') {
    return base.replace(/#shorts?\b/gi, '').replace(/\s+/g, ' ').trim().slice(0, 100);
  }
  if (/#shorts?\b/i.test(base)) {
    return base.slice(0, 100).trim();
  }
  const suffix = ' #Shorts';
  const maxBase = 100 - suffix.length;
  const trimmedBase = base.length > maxBase ? base.slice(0, maxBase).trim() : base;
  return `${trimmedBase}${suffix}`;
}

function buildDefaultShortDescription(
  sess: GeneratedClipSession,
  customHashtagsRaw: string
): string {
  const mainBody = (
    sess.aiDescription ||
    sess.selectionReason ||
    sess.sourceCandidate?.reason ||
    sess.title ||
    'Momento destacado del directo.'
  ).trim();
  return appendCustomHashtags(mainBody, customHashtagsRaw);
}

function GoogleIconSvg() {
  return (
    <svg
      version="1.1"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 48 48"
      style={{ display: 'block', width: '16px', height: '16px' }}
      aria-hidden="true"
    >
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
      <path fill="none" d="M0 0h48v48H0z" />
    </svg>
  );
}

export default function App() {
  const [initialPrefs] = useState<SavedPrefs>(() => loadSavedPrefs());
  const [url, setUrl] = useState(initialPrefs.lastSourceUrl);
  const [orientation, setOrientation] = useState<AspectOrientation>(initialPrefs.orientation);
  const [exportResolution, setExportResolution] = useState<ExportResolution>(
    initialPrefs.exportResolution
  );
  const [clipCount, setClipCount] = useState<1 | 3 | 5>(initialPrefs.clipCount);
  const [autoSubtitles, setAutoSubtitles] = useState(initialPrefs.autoSubtitles);
  const [selectionCriteria, setSelectionCriteria] = useState<ClipSelectionCriteria>(
    initialPrefs.selectionCriteria
  );
  const [customHashtags, setCustomHashtags] = useState(initialPrefs.customHashtags);
  const [showTopConfig, setShowTopConfig] = useState(false);
  const [openSocialGuide, setOpenSocialGuide] = useState<'facebook' | 'tiktok' | null>(null);
  const [copiedCallback, setCopiedCallback] = useState<string | null>(null);
  const [youtubeCookies, setYoutubeCookies] = useState('');
  const [showCookiesInput, setShowCookiesInput] = useState(false);
  const [geminiConfigured, setGeminiConfigured] = useState(false);
  const [socialCaps, setSocialCaps] = useState<{
    tiktokConfigured: boolean;
    facebookConfigured: boolean;
    tiktokRedirectUri: string;
    facebookRedirectUri: string;
  }>({
    tiktokConfigured: false,
    facebookConfigured: false,
    tiktokRedirectUri: '',
    facebookRedirectUri: '',
  });
  const [checkingSocialCaps, setCheckingSocialCaps] = useState(false);
  const [socialCapsFeedback, setSocialCapsFeedback] = useState<string | null>(null);

  const [isAnalyzingLink, setIsAnalyzingLink] = useState(false);
  const [activeJobs, setActiveJobs] = useState<ActiveClipJob[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [backendUnavailable, setBackendUnavailable] = useState<boolean>(() => isStaticOnlyHost());
  const [dismissedStaticBanner, setDismissedStaticBanner] = useState(false);
  const [selectedMomentIds, setSelectedMomentIds] = useState<Set<string>>(() => new Set());
  const [selectedSessionIds, setSelectedSessionIds] = useState<Set<string>>(() => new Set());
  const [batchApplyingSessions, setBatchApplyingSessions] = useState(false);

  // Alternate Kick workflow state: Live/VOD AI vs Community-made Kick Clips
  const [generatorMode, setGeneratorMode] = useState<GeneratorSourceMode>(
    initialPrefs.generatorMode
  );
  const [communitySort, setCommunitySort] = useState<'date' | 'view'>(initialPrefs.communitySort);
  const [communityTime, setCommunityTime] = useState<'day' | 'week' | 'month' | 'all'>(
    initialPrefs.communityTime
  );
  const [communityLoading, setCommunityLoading] = useState(false);
  const [communityLoadingMore, setCommunityLoadingMore] = useState(false);
  const [communityChannelInfo, setCommunityChannelInfo] = useState<{
    channelSlug: string;
    channelName: string;
    channelAvatar?: string;
    isLive?: boolean;
    liveTitle?: string;
    appliedTime?: string;
  } | null>(null);
  const [communityClips, setCommunityClips] = useState<ClipCandidate[]>([]);
  const [communityNextCursor, setCommunityNextCursor] = useState<string | null>(null);
  const [selectedCommunityIds, setSelectedCommunityIds] = useState<Set<string>>(() => new Set());
  const [viewedCommunityClipIds, setViewedCommunityClipIds] = useState<Set<string>>(() => new Set());
  const [dismissedCommunityClipIds, setDismissedCommunityClipIds] = useState<Set<string>>(
    () => new Set()
  );
  const [showDismissedCommunityClips, setShowDismissedCommunityClips] = useState(false);
  const communityClipStatusUidRef = useRef<string | null>(null);

  // Firebase Auth & Cloud Profile state
  const [initialSocialMeta] = useState<SavedSocialMetaStore>(() => loadSavedSocialMeta());
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [profileSigningIn, setProfileSigningIn] = useState(false);
  const [profileSyncStatus, setProfileSyncStatus] = useState<'idle' | 'syncing' | 'synced'>('idle');
  const [savedYouTubeMeta, setSavedYouTubeMeta] = useState<YouTubeChannelInfo | null>(
    initialSocialMeta.youtube || null
  );
  const [savedTikTokMeta, setSavedTikTokMeta] = useState<TikTokAccountInfo | null>(
    initialSocialMeta.tiktok || null
  );
  const [savedFacebookMeta, setSavedFacebookMeta] = useState<SavedFacebookMeta | null>(
    initialSocialMeta.facebook || null
  );

  const [resolvedInfo, setResolvedInfo] = useState<ResolveLinkResult | null>(null);
  const [discoveredCandidates, setDiscoveredCandidates] = useState<ClipCandidate[]>([]);
  const [candidatePreview, setCandidatePreview] = useState<{
    cand: ClipCandidate;
    origin: 'community' | 'moment';
    loading: boolean;
    error: string | null;
    serverClipId?: string;
    mediaUrl?: string;
    sizeBytes?: number;
    duration?: number;
  } | null>(null);
  const [customCandidateLayouts, setCustomCandidateLayouts] = useState<
    Record<string, DetectedLayoutResult>
  >({});
  const [framingTarget, setFramingTarget] = useState<
    | {
        kind: 'candidate';
        cand: ClipCandidate;
        origin: 'community' | 'moment';
        loading: boolean;
        error: string | null;
        serverClipId?: string;
        mediaUrl?: string;
        duration: number;
        width?: number;
        height?: number;
      }
    | {
        kind: 'session';
        sessionId: string;
      }
    | null
  >(null);
  const [downloadingCandidateId, setDownloadingCandidateId] = useState<string | null>(null);
  const [candidateDownloadProgress, setCandidateDownloadProgress] = useState<number>(0);
  const [sessions, setSessions] = useState<GeneratedClipSession[]>(() => loadSavedSessions(null));
  const [freshSessionIds, setFreshSessionIds] = useState<Set<string>>(() => new Set());
  const [downloadingMap, setDownloadingMap] = useState<Record<string, number>>({});
  const [editingTitleId, setEditingTitleId] = useState<string | null>(null);
  const [editingTitleValue, setEditingTitleValue] = useState('');
  const [storageStats, setStorageStats] = useState<StorageStatsData | null>(null);
  const [vaultStats, setVaultStats] = useState<VaultStatsSummary | null>(null);
  const [recoveringSessionIds, setRecoveringSessionIds] = useState<Set<string>>(() => new Set());
  const [loadingStorageStats, setLoadingStorageStats] = useState(false);

  // Creator Watermarks + Clips-Page Watermark state (persisted locally + synced to Firestore profile)
  const [watermarks, setWatermarks] = useState<CreatorWatermark[]>(() => loadSavedWatermarks());
  const [selectedWatermarkId, setSelectedWatermarkId] = useState<string>(() =>
    loadSelectedWatermarkId()
  );
  const [showWatermarkSection, setShowWatermarkSection] = useState(false);
  const [wmCreatorNameInput, setWmCreatorNameInput] = useState('');
  const [wmScaleInput, setWmScaleInput] = useState(String(DEFAULT_WATERMARK_SCALE_PERCENT));
  const [wmPosYInput, setWmPosYInput] = useState('1411,0');
  const [wmPreviewFile, setWmPreviewFile] = useState<{
    dataUrl: string;
    width: number;
    height: number;
    fileName: string;
  } | null>(null);
  const [wmSaving, setWmSaving] = useState(false);
  const [wmError, setWmError] = useState<string | null>(null);
  const [editingWatermarkId, setEditingWatermarkId] = useState<string | null>(null);
  const [editWmCreatorNameInput, setEditWmCreatorNameInput] = useState('');
  const [editWmScaleInput, setEditWmScaleInput] = useState(
    String(DEFAULT_WATERMARK_SCALE_PERCENT)
  );
  const [editWmPosXInput, setEditWmPosXInput] = useState(
    String(DEFAULT_WATERMARK_POS_X).replace('.', ',')
  );
  const [editWmPosYInput, setEditWmPosYInput] = useState('1411,0');
  const [editWmSaving, setEditWmSaving] = useState(false);
  const [editWmError, setEditWmError] = useState<string | null>(null);

  // Own Clips-Page Watermark setup state
  const [pageWmNameInput, setPageWmNameInput] = useState(DEFAULT_PAGE_WATERMARK_NAME);
  const [pageWmScaleInput, setPageWmScaleInput] = useState(
    String(DEFAULT_WATERMARK_SCALE_PERCENT)
  );
  const [pageWmPosYInput, setPageWmPosYInput] = useState('1411,0');
  const [pageWmPreviewFile, setPageWmPreviewFile] = useState<{
    dataUrl: string;
    width: number;
    height: number;
    fileName: string;
  } | null>(null);
  const [pageWmSaving, setPageWmSaving] = useState(false);
  const [pageWmError, setPageWmError] = useState<string | null>(null);

  const creatorWatermarks = useMemo(
    () => watermarks.filter((w) => w.kind !== 'page' && w.id !== PAGE_WATERMARK_ID),
    [watermarks]
  );
  const pageWatermark = useMemo(
    () => watermarks.find((w) => w.kind === 'page' || w.id === PAGE_WATERMARK_ID) || null,
    [watermarks]
  );
  const activePageWatermark = useMemo(
    () => (pageWatermark && pageWatermark.isActive !== false ? pageWatermark : null),
    [pageWatermark]
  );

  // Linked social accounts (live OAuth tokens kept strictly in JS memory) & 3-platform publish modal state
  const [ytToken, setYtToken] = useState<string | null>(null);
  const [ytChannel, setYtChannel] = useState<YouTubeChannelInfo | null>(null);
  const [ytNeedsReconnect, setYtNeedsReconnect] = useState(false);
  const [ytConnecting, setYtConnecting] = useState(false);

  const [tiktokToken, setTiktokToken] = useState<string | null>(null);
  const [tiktokAccount, setTiktokAccount] = useState<TikTokAccountInfo | null>(null);
  const [tiktokConnecting, setTiktokConnecting] = useState(false);

  const [fbToken, setFbToken] = useState<string | null>(null);
  const [fbAccount, setFbAccount] = useState<FacebookAccountInfo | null>(null);
  const [selectedFbPageId, setSelectedFbPageId] = useState<string>(
    initialSocialMeta.selectedFbPageId || ''
  );
  const [fbConnecting, setFbConnecting] = useState(false);

  const [uploadModalSession, setUploadModalSession] = useState<GeneratedClipSession | null>(null);
  const [publishPlatform, setPublishPlatform] = useState<SocialPlatform>('youtube');
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadDescription, setUploadDescription] = useState('');
  const [uploadPrivacy, setUploadPrivacy] = useState<YouTubePrivacyStatus>('unlisted');
  const [tiktokPrivacy, setTiktokPrivacy] = useState<
    'SELF_ONLY' | 'MUTUAL_FOLLOW_FRIENDS' | 'PUBLIC_TO_EVERYONE'
  >('PUBLIC_TO_EVERYONE');
  const [tiktokPublishMode, setTiktokPublishMode] = useState<'direct' | 'inbox'>('direct');
  const [aiTone, setAiTone] = useState<'viral' | 'curiosity' | 'direct'>('viral');
  const [isOptimizingCopy, setIsOptimizingCopy] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishSuccess, setPublishSuccess] = useState<SocialUploadRecord | null>(null);

  // Store temporary media items and active render controllers
  const mediaRegistryRef = useRef<Map<string, TempMediaItem>>(new Map());
  const sessionsRef = useRef<GeneratedClipSession[]>(sessions);
  const sessionsStorageUidRef = useRef<string | null>(null);
  sessionsRef.current = sessions;
  const orientationRef = useRef<AspectOrientation>(orientation);
  orientationRef.current = orientation;
  const exportResolutionRef = useRef<ExportResolution>(exportResolution);
  exportResolutionRef.current = exportResolution;
  const clipCountRef = useRef<1 | 3 | 5>(clipCount);
  clipCountRef.current = clipCount;
  const autoSubtitlesRef = useRef<boolean>(autoSubtitles);
  autoSubtitlesRef.current = autoSubtitles;
  const selectionCriteriaRef = useRef<ClipSelectionCriteria>(selectionCriteria);
  selectionCriteriaRef.current = selectionCriteria;
  const customHashtagsRef = useRef<string>(customHashtags);
  customHashtagsRef.current = customHashtags;
  const urlRef = useRef<string>(url);
  urlRef.current = url;
  const generatorModeRef = useRef<GeneratorSourceMode>(generatorMode);
  generatorModeRef.current = generatorMode;
  const communitySortRef = useRef<'date' | 'view'>(communitySort);
  communitySortRef.current = communitySort;
  const communityTimeRef = useRef<'day' | 'week' | 'month' | 'all'>(communityTime);
  communityTimeRef.current = communityTime;

  const authUserRef = useRef<User | null>(authUser);
  authUserRef.current = authUser;
  const previousUidRef = useRef<string | null>(null);
  const autoLoadedCommunityRef = useRef<string | null>(null);
  const [profileBootstrappedUid, setProfileBootstrappedUid] = useState<string | null>(null);
  const profileBootstrappedUidRef = useRef<string | null>(null);
  const lastSyncedProfilePrefsRef = useRef<string | null>(null);
  const syncedLocalPendingIdsRef = useRef<Set<string>>(new Set());
  const savedYtMetaRef = useRef<YouTubeChannelInfo | null>(savedYouTubeMeta);
  savedYtMetaRef.current = savedYouTubeMeta;
  const savedTtMetaRef = useRef<TikTokAccountInfo | null>(savedTikTokMeta);
  savedTtMetaRef.current = savedTikTokMeta;
  const savedFbMetaRef = useRef<SavedFacebookMeta | null>(savedFacebookMeta);
  savedFbMetaRef.current = savedFacebookMeta;
  const ytChannelRef = useRef<YouTubeChannelInfo | null>(ytChannel);
  ytChannelRef.current = ytChannel;
  const tiktokAccountRef = useRef<TikTokAccountInfo | null>(tiktokAccount);
  tiktokAccountRef.current = tiktokAccount;
  const fbAccountRef = useRef<FacebookAccountInfo | null>(fbAccount);
  fbAccountRef.current = fbAccount;
  const selectedFbPageIdRef = useRef<string>(selectedFbPageId);
  selectedFbPageIdRef.current = selectedFbPageId;

  const renderedUrlsRef = useRef<Set<string>>(new Set());
  const sessionAbortMapRef = useRef<Map<string, AbortController>>(new Map());
  const batchRerenderAbortRef = useRef<AbortController | null>(null);
  const deletedSessionIdsRef = useRef<Set<string>>(new Set());
  const autoRecoveryAttemptedRef = useRef<Set<string>>(new Set());
  const autoRecoveryQueueRef = useRef<Promise<void>>(Promise.resolve());
  const watermarksRef = useRef<CreatorWatermark[]>(watermarks);
  watermarksRef.current = watermarks;
  const selectedWatermarkIdRef = useRef<string>(selectedWatermarkId);
  selectedWatermarkIdRef.current = selectedWatermarkId;
  const deletedWatermarkIdsRef = useRef<Set<string>>(new Set());
  const syncedWatermarkPendingIdsRef = useRef<Set<string>>(new Set());
  const cachedServerWatermarkIdsRef = useRef<Set<string>>(new Set());
  const jobQueueRef = useRef<JobTask[]>([]);
  const activeWorkersRef = useRef<number>(0);
  const fetchKickCommunityClipsRef = useRef<
    | ((opts?: {
        targetUrl?: string;
        sort?: 'date' | 'view';
        time?: 'day' | 'week' | 'month' | 'all';
        cursor?: string | null;
        append?: boolean;
      }) => Promise<void>)
    | null
  >(null);
  const wmFileInputRef = useRef<HTMLInputElement | null>(null);
  const pageWmFileInputRef = useRef<HTMLInputElement | null>(null);
  const watermarkSectionRef = useRef<HTMLElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const resultadosRef = useRef<HTMLElement | null>(null);
  const preparedCandidateCacheRef = useRef<
    Map<
      string,
      {
        serverClipId: string;
        sizeBytes: number;
        duration: number;
        width: number;
        height: number;
        mediaUrl: string;
      }
    >
  >(new Map());

  const pendingCandidateIds = useMemo(() => {
    const ids = new Set<string>();
    for (const j of activeJobs) {
      if (j.candidateId) ids.add(j.candidateId);
    }
    return ids;
  }, [activeJobs]);

  const drainJobQueue = useCallback(() => {
    while (activeWorkersRef.current < 2 && jobQueueRef.current.length > 0) {
      const task = jobQueueRef.current.shift()!;
      activeWorkersRef.current += 1;

      const updateStage = (stage: string) => {
        setActiveJobs((prev) =>
          prev.map((j) => (j.id === task.id ? { ...j, stage } : j))
        );
      };

      void task
        .run(updateStage)
        .catch((err) => {
          const rawMsg =
            err instanceof Error ? err.message : `No se pudo procesar "${task.title}".`;
          const msg = rawMsg.includes(task.title) ? rawMsg : `${task.title}: ${rawMsg}`;
          setErrorMsg((prev) => {
            if (!prev) return msg;
            return prev.includes(msg) ? prev : `${prev} · ${msg}`;
          });
        })
        .finally(() => {
          activeWorkersRef.current = Math.max(0, activeWorkersRef.current - 1);
          setActiveJobs((prev) => prev.filter((j) => j.id !== task.id));
          drainJobQueue();
        });
    }
  }, []);

  const enqueueClipJobs = useCallback(
    (tasks: JobTask[]) => {
      if (tasks.length === 0) return;
      const now = Date.now();
      setActiveJobs((prev) => [
        ...prev,
        ...tasks.map((t) => ({
          id: t.id,
          candidateId: t.candidateId,
          title: t.title,
          stage: 'En cola...',
          startedAt: now,
        })),
      ]);
      jobQueueRef.current.push(...tasks);
      drainJobQueue();
    },
    [drainJobQueue]
  );

  const syncWatermarksToServerCache = useCallback(async (list: CreatorWatermark[]) => {
    const candidates = list.filter(
      (w) =>
        w.id &&
        w.imageDataUrl?.startsWith('data:image/') &&
        !cachedServerWatermarkIdsRef.current.has(w.id)
    );
    if (candidates.length === 0) return;
    try {
      const checkResp = await apiFetch('/api/watermarks/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: candidates.map((w) => w.id) }),
      });
      const parsedCheck = checkResp.ok
        ? await safeParseJson<{ ok?: boolean; missing?: string[] }>(checkResp)
        : null;
      const checkData = parsedCheck?.data || null;
      const missingSet = new Set(checkData?.missing || candidates.map((w) => w.id));
      for (const w of candidates) {
        if (!missingSet.has(w.id)) {
          cachedServerWatermarkIdsRef.current.add(w.id);
          continue;
        }
        const saveResp = await apiFetch('/api/watermarks/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: w.id, imageDataUrl: w.imageDataUrl }),
        }).catch(() => null);
        if (saveResp && saveResp.ok) {
          cachedServerWatermarkIdsRef.current.add(w.id);
        }
      }
    } catch {
      // ignore transient server cache sync errors
    }
  }, []);

  const syncSessionToCloud = useCallback((sess: GeneratedClipSession) => {
    const user = authUserRef.current;
    if (!user || !user.emailVerified || profileBootstrappedUidRef.current !== user.uid) return;
    void upsertUserClip(user.uid, sess).catch(() => {});
  }, []);

  const buildCurrentFbMeta = useCallback(
    (
      liveFb = fbAccountRef.current,
      pageId = selectedFbPageIdRef.current,
      fallbackSaved = savedFbMetaRef.current
    ): SavedFacebookMeta | null => {
      if (liveFb) {
        const chosenPage =
          liveFb.pages.find((p) => p.id === pageId) || liveFb.pages[0] || undefined;
        return {
          id: liveFb.id,
          name: liveFb.name,
          pictureUrl: liveFb.pictureUrl,
          selectedPageId: chosenPage?.id,
          selectedPageName: chosenPage?.name,
        };
      }
      return fallbackSaved;
    },
    []
  );

  const refreshVaultStats = useCallback(async () => {
    try {
      const summary = await getVaultStats();
      setVaultStats(summary);
    } catch {
      // ignore IndexedDB errors
    }
  }, []);

  const persistRenderedInVault = useCallback(
    async (
      sessionId: string,
      renderedClipId: string | undefined,
      mediaUrlOrBlob: string | Blob,
      sizeBytes?: number
    ) => {
      try {
        const blob =
          typeof mediaUrlOrBlob === 'string'
            ? await fetchMediaBlobChunked(mediaUrlOrBlob, sizeBytes)
            : mediaUrlOrBlob;
        if (!blob || blob.size === 0) return;
        const ok = await saveVaultClip(
          buildRenderedVaultKeys({ sessionId, renderedClipId }),
          blob,
          { kind: 'rendered', sessionId }
        );
        if (ok) void refreshVaultStats();
      } catch {
        // ignore transient backup errors
      }
    },
    [refreshVaultStats]
  );

  const persistRawInVault = useCallback(
    async (
      sessionId: string,
      serverClipId: string | undefined,
      mediaId: string | undefined,
      mediaUrlOrBlob: string | Blob,
      sizeBytes?: number
    ) => {
      try {
        const blob =
          typeof mediaUrlOrBlob === 'string'
            ? await fetchMediaBlobChunked(mediaUrlOrBlob, sizeBytes)
            : mediaUrlOrBlob;
        if (!blob || blob.size === 0) return;
        if (mediaId) {
          const item = mediaRegistryRef.current.get(mediaId);
          if (item && (!item.blob || item.blob.size === 0)) {
            item.blob = blob;
          }
        }
        const ok = await saveVaultClip(
          buildRawVaultKeys({ sessionId, serverClipId, mediaId }),
          blob,
          { kind: 'raw', sessionId }
        );
        if (ok) void refreshVaultStats();
      } catch {
        // ignore transient backup errors
      }
    },
    [refreshVaultStats]
  );

  const fetchStorageStats = useCallback(async () => {
    setLoadingStorageStats(true);
    try {
      const [resp] = await Promise.all([
        apiFetch('/api/storage-stats', { cache: 'no-store' }),
        refreshVaultStats(),
      ]);
      if (!resp.ok) return;
      const parsed = await safeParseJson<Partial<StorageStatsData> & { ok?: boolean }>(resp);
      const data = parsed.data;
      if (!data?.ok) return;
      setStorageStats({
        diskTotalBytes: Number(data.diskTotalBytes) || 0,
        diskFreeBytes: Number(data.diskFreeBytes) || 0,
        diskUsedBytes: Number(data.diskUsedBytes) || 0,
        appMediaUsedBytes: Number(data.appMediaUsedBytes) || 0,
        renderedClipsBytes: Number(data.renderedClipsBytes) || 0,
        renderedClipsCount: Number(data.renderedClipsCount) || 0,
        sourceClipsBytes: Number(data.sourceClipsBytes) || 0,
        sourceClipsCount: Number(data.sourceClipsCount) || 0,
        watermarksBytes: Number(data.watermarksBytes) || 0,
        watermarksCount: Number(data.watermarksCount) || 0,
      });
    } catch {
      // ignore transient network errors
    } finally {
      setLoadingStorageStats(false);
    }
  }, [refreshVaultStats]);

  const recoverSessionQueueRef = useRef<((sessionsToRecover: GeneratedClipSession[]) => void) | null>(
    null
  );

  const checkMediaAvailabilityBatch = useCallback(
    async (targetSessions: GeneratedClipSession[], isMounted: () => boolean) => {
      if (targetSessions.length === 0) return;

      const clipIdsToCheck: string[] = [];
      for (const s of targetSessions) {
        if (s.renderedClipId) clipIdsToCheck.push(s.renderedClipId);
        if (s.serverClipId) clipIdsToCheck.push(s.serverClipId);
      }

      let avail: Record<string, boolean> = {};
      let sizes: Record<string, number> = {};
      let serverAvailabilityKnown = false;
      if (clipIdsToCheck.length > 0) {
        try {
          const resp = await apiFetch('/api/media-availability', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ clipIds: clipIdsToCheck }),
          });
          if (resp.ok) {
            const parsed = await safeParseJson<{
              ok?: boolean;
              available?: Record<string, boolean>;
              sizes?: Record<string, number>;
            }>(resp);
            const data = parsed.data;
            if (data?.ok && data.available) {
              avail = data.available;
              sizes = data.sizes || {};
              serverAvailabilityKnown = true;
            }
          }
        } catch {
          // Proceed with IndexedDB vault recovery even if server check fails
        }
      }

      if (!isMounted()) return;

      type HydratedPatch = {
        mediaAvailable: boolean;
        renderedUrl?: string;
        renderedSizeBytes?: number;
        rawMediaUrl?: string;
        rawSizeBytes?: number;
      };
      const patchById = new Map<string, HydratedPatch>();
      const stillMissingWithSource: GeneratedClipSession[] = [];

      await Promise.all(
        targetSessions.map(async (s) => {
          const renOk = s.renderedClipId
            ? serverAvailabilityKnown
              ? Boolean(avail[s.renderedClipId])
              : Boolean(s.renderedUrl)
            : false;
          const srcOk = s.serverClipId
            ? serverAvailabilityKnown
              ? Boolean(avail[s.serverClipId])
              : Boolean(s.rawMediaUrl)
            : false;
          const renSize = s.renderedClipId ? sizes[s.renderedClipId] : undefined;
          const srcSize = s.serverClipId ? sizes[s.serverClipId] : undefined;

          const expectedRenUrl = s.renderedClipId
            ? apiUrl(`/api/media/${encodeURIComponent(s.renderedClipId)}`)
            : undefined;
          const expectedRawUrl = s.serverClipId
            ? apiUrl(`/api/media/${encodeURIComponent(s.serverClipId)}`)
            : undefined;

          let finalRenderedUrl = s.renderedUrl?.startsWith('blob:')
            ? s.renderedUrl
            : renOk
              ? s.renderedUrl || expectedRenUrl
              : undefined;
          let finalRenderedSize = renSize || s.renderedSizeBytes;

          let finalRawUrl = s.rawMediaUrl?.startsWith('blob:')
            ? s.rawMediaUrl
            : srcOk
              ? s.rawMediaUrl || expectedRawUrl
              : undefined;
          let finalRawSize = srcSize || s.rawSizeBytes;

          // 1. Hydrate rendered MP4 from persistent IndexedDB vault if server cache expired
          if (!finalRenderedUrl) {
            const vaultRenBlob = await getVaultClipBlob(
              buildRenderedVaultKeys({
                sessionId: s.id,
                renderedClipId: s.renderedClipId,
              })
            );
            if (vaultRenBlob && vaultRenBlob.size > 0) {
              const objUrl = URL.createObjectURL(vaultRenBlob);
              renderedUrlsRef.current.add(objUrl);
              finalRenderedUrl = objUrl;
              finalRenderedSize = vaultRenBlob.size;
            }
          } else if (renOk && s.renderedClipId && expectedRenUrl) {
            // Backfill vault silently if clip is currently live on server but not vaulted yet
            const renKeys = buildRenderedVaultKeys({
              sessionId: s.id,
              renderedClipId: s.renderedClipId,
            });
            void getVaultClipBlob(renKeys).then((existing) => {
              if (!existing) {
                void persistRenderedInVault(
                  s.id,
                  s.renderedClipId,
                  expectedRenUrl,
                  renSize
                );
              }
            });
          }

          // 2. Hydrate raw source MP4 from persistent IndexedDB vault if server cache expired
          const existingMedia = mediaRegistryRef.current.get(s.mediaId);
          if (!finalRawUrl) {
            const vaultRawBlob = await getVaultClipBlob(
              buildRawVaultKeys({
                sessionId: s.id,
                serverClipId: s.serverClipId,
                mediaId: s.mediaId,
              })
            );
            if (vaultRawBlob && vaultRawBlob.size > 0) {
              const rawObjUrl = URL.createObjectURL(vaultRawBlob);
              if (existingMedia) {
                existingMedia.blob = vaultRawBlob;
                existingMedia.objectUrl = rawObjUrl;
                existingMedia.sizeBytes = vaultRawBlob.size;
              }
              finalRawUrl = rawObjUrl;
              finalRawSize = vaultRawBlob.size;
            }
          } else if (
            srcOk &&
            s.serverClipId &&
            expectedRawUrl &&
            (!existingMedia?.blob || existingMedia.blob.size === 0)
          ) {
            const rawKeys = buildRawVaultKeys({
              sessionId: s.id,
              serverClipId: s.serverClipId,
              mediaId: s.mediaId,
            });
            void getVaultClipBlob(rawKeys).then((existing) => {
              if (!existing) {
                void persistRawInVault(
                  s.id,
                  s.serverClipId,
                  s.mediaId,
                  expectedRawUrl,
                  srcSize
                );
              } else if (existingMedia) {
                existingMedia.blob = existing;
              }
            });
          }

          const hasAny = Boolean(finalRenderedUrl || finalRawUrl || renOk || srcOk);
          patchById.set(s.id, {
            mediaAvailable: hasAny,
            renderedUrl: finalRenderedUrl,
            renderedSizeBytes: finalRenderedSize,
            rawMediaUrl: finalRawUrl,
            rawSizeBytes: finalRawSize,
          });

          if (!hasAny && s.sourceCandidate && !autoRecoveryAttemptedRef.current.has(s.id)) {
            stillMissingWithSource.push(s);
          }
        })
      );

      if (!isMounted()) return;

      // Avoid replacing objects/arrays when playback URLs & availability are unchanged (prevents video reload flicker)
      setSessions((prev) => {
        let anyChanged = false;
        const next = prev.map((s) => {
          const patch = patchById.get(s.id);
          if (!patch) return s;
          const sameAvail = s.mediaAvailable === patch.mediaAvailable;
          const sameRenUrl = s.renderedUrl === patch.renderedUrl;
          const sameRawUrl = s.rawMediaUrl === patch.rawMediaUrl;
          const sameRenSize = s.renderedSizeBytes === patch.renderedSizeBytes;
          const sameRawSize = s.rawSizeBytes === patch.rawSizeBytes;
          if (sameAvail && sameRenUrl && sameRawUrl && sameRenSize && sameRawSize) {
            return s;
          }
          anyChanged = true;
          return {
            ...s,
            mediaAvailable: patch.mediaAvailable,
            renderedSizeBytes: patch.renderedSizeBytes,
            rawSizeBytes: patch.rawSizeBytes,
            renderedUrl: patch.renderedUrl,
            rawMediaUrl: patch.rawMediaUrl,
            layersVertical: sameRawUrl
              ? s.layersVertical
              : (s.layersVertical || []).map((l) =>
                  l.kind === 'video' || l.kind === 'camera'
                    ? { ...l, mediaUrl: patch.rawMediaUrl }
                    : l
                ),
            layersHorizontal: sameRawUrl
              ? s.layersHorizontal
              : (s.layersHorizontal || []).map((l) =>
                  l.kind === 'video' || l.kind === 'camera'
                    ? { ...l, mediaUrl: patch.rawMediaUrl }
                    : l
                ),
          };
        });
        return anyChanged ? next : prev;
      });

      if (stillMissingWithSource.length > 0 && recoverSessionQueueRef.current) {
        recoverSessionQueueRef.current(stillMissingWithSource);
      }
      void refreshVaultStats();
    },
    [persistRawInVault, persistRenderedInVault, refreshVaultStats]
  );

  const storedClipDocToSession = useCallback(
    (doc: StoredClipDoc, existing?: GeneratedClipSession): GeneratedClipSession => {
      const keepExistingRaw =
        existing?.rawMediaUrl?.startsWith('blob:') ||
        (Boolean(existing?.rawMediaUrl) &&
          existing?.serverClipId === doc.serverClipId &&
          existing?.mediaAvailable !== false);
      const verifiedRawUrl = existing?.rawMediaUrl?.startsWith('blob:')
        ? existing.rawMediaUrl
        : keepExistingRaw
          ? existing?.rawMediaUrl
          : existing?.mediaAvailable === true && doc.serverClipId
            ? apiUrl(`/api/media/${encodeURIComponent(doc.serverClipId)}`)
            : undefined;

      let mediaItem = mediaRegistryRef.current.get(doc.mediaId);
      if (!mediaItem) {
        mediaItem = {
          id: doc.mediaId,
          name: `${(doc.title || 'clip').slice(0, 40)}.mp4`,
          kind: 'video',
          mimeType: 'video/mp4',
          sizeBytes: existing?.rawSizeBytes || 0,
          duration: Math.max(2, doc.duration || 15),
          width: doc.sourceWidth || 1280,
          height: doc.sourceHeight || 720,
          createdAt: doc.clientCreatedAt || Date.now(),
          lastUsedAt: Date.now(),
          blob: new Blob(),
          objectUrl: verifiedRawUrl,
          serverClipId: doc.serverClipId,
        };
        mediaRegistryRef.current.set(doc.mediaId, mediaItem);
      }

      let layersVertical = existing?.layersVertical?.length
        ? existing.layersVertical
        : buildAutoClipLayers(mediaItem, doc.layout, 'vertical');
      let layersHorizontal = existing?.layersHorizontal?.length
        ? existing.layersHorizontal
        : buildAutoClipLayers(mediaItem, doc.layout, 'horizontal');

      const restoredCues = doc.subtitleCues?.length ? doc.subtitleCues : existing?.subtitleCues;
      if (restoredCues?.length) {
        layersVertical = [...layersVertical];
        layersHorizontal = [...layersHorizontal];
        attachSubtitleCuesToLayers(
          doc.mediaId,
          restoredCues,
          doc.duration || 15,
          layersVertical,
          layersHorizontal
        );
      }

      const matchedCreatorWm = doc.watermarkId
        ? watermarksRef.current.find(
            (w) => w.id === doc.watermarkId && w.kind !== 'page' && w.id !== PAGE_WATERMARK_ID
          ) || null
        : null;
      const matchedPageWm = doc.pageWatermarkId
        ? watermarksRef.current.find(
            (w) => w.id === doc.pageWatermarkId || w.kind === 'page'
          ) || null
        : null;

      if (matchedCreatorWm || matchedPageWm) {
        const hasCreatorImgV =
          !matchedCreatorWm ||
          layersVertical.some(
            (l) =>
              l.kind === 'image' &&
              l.watermarkRole !== 'page' &&
              l.watermarkId === matchedCreatorWm.id
          );
        const hasPageImgV =
          !matchedPageWm ||
          layersVertical.some(
            (l) =>
              l.kind === 'image' &&
              (l.watermarkRole === 'page' || l.watermarkId === matchedPageWm.id)
          );
        if (!hasCreatorImgV || !hasPageImgV) {
          layersVertical = insertWatermarksIntoLayers(
            layersVertical,
            buildCombinedWatermarkLayers(
              matchedCreatorWm,
              matchedPageWm,
              'vertical',
              doc.duration || 15
            )
          );
        }

        const hasCreatorImgH =
          !matchedCreatorWm ||
          layersHorizontal.some(
            (l) =>
              l.kind === 'image' &&
              l.watermarkRole !== 'page' &&
              l.watermarkId === matchedCreatorWm.id
          );
        const hasPageImgH =
          !matchedPageWm ||
          layersHorizontal.some(
            (l) =>
              l.kind === 'image' &&
              (l.watermarkRole === 'page' || l.watermarkId === matchedPageWm.id)
          );
        if (!hasCreatorImgH || !hasPageImgH) {
          layersHorizontal = insertWatermarksIntoLayers(
            layersHorizontal,
            buildCombinedWatermarkLayers(
              matchedCreatorWm,
              matchedPageWm,
              'horizontal',
              doc.duration || 15
            )
          );
        }
      }

      const keepExistingRendered =
        existing?.renderedUrl?.startsWith('blob:') ||
        (Boolean(existing?.renderedUrl) &&
          existing?.renderedClipId === doc.renderedClipId &&
          existing?.mediaAvailable !== false);
      const renderedUrl = existing?.renderedUrl?.startsWith('blob:')
        ? existing.renderedUrl
        : keepExistingRendered
          ? existing?.renderedUrl
          : existing?.mediaAvailable === true &&
              existing?.renderedClipId === doc.renderedClipId &&
              doc.renderedClipId
            ? apiUrl(`/api/media/${encodeURIComponent(doc.renderedClipId)}`)
            : undefined;

      const mediaAvailable =
        existing?.mediaAvailable !== undefined
          ? existing.mediaAvailable
          : renderedUrl?.startsWith('blob:') || verifiedRawUrl?.startsWith('blob:')
            ? true
            : undefined;

      return {
        id: doc.id,
        title: doc.title,
        aiDescription: doc.aiDescription,
        selectionReason: doc.selectionReason,
        mediaId: doc.mediaId,
        duration: doc.duration,
        createdAt: doc.clientCreatedAt,
        sourceUrl: doc.sourceUrl,
        thumbnailUrl: doc.thumbnailUrl,
        sourceWidth: doc.sourceWidth,
        sourceHeight: doc.sourceHeight,
        mediaAvailable,
        layout: doc.layout,
        layersVertical,
        layersHorizontal,
        serverClipId: doc.serverClipId,
        renderedClipId: doc.renderedClipId,
        renderedOrientation: doc.renderedOrientation,
        renderedResolution: doc.renderedResolution,
        renderedUrl,
        renderedFileName: existing?.renderedFileName,
        renderedSizeBytes: existing?.renderedSizeBytes,
        rawMediaUrl: verifiedRawUrl,
        rawSizeBytes: existing?.rawSizeBytes,
        isRendering: existing?.isRendering ?? false,
        renderError: existing?.renderError ?? null,
        sourceCandidate: doc.sourceCandidate,
        uploads: doc.uploads,
        youtubeVideoId: doc.uploads?.youtube?.postId,
        youtubeUploadUrl: doc.uploads?.youtube?.postUrl,
        watermarkId: doc.watermarkId,
        watermarkCreatorName: doc.watermarkCreatorName,
        pageWatermarkId: doc.pageWatermarkId,
        pageWatermarkName: doc.pageWatermarkName,
        subtitleCues: restoredCues,
      };
    },
    []
  );

  // Persist user preferences & active workspace state to LocalStorage
  useEffect(() => {
    try {
      const prefs: SavedPrefs = {
        orientation,
        exportResolution,
        clipCount,
        autoSubtitles,
        selectionCriteria,
        customHashtags,
        generatorMode,
        lastSourceUrl: url.trim().slice(0, 500),
        communitySort,
        communityTime,
      };
      window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // ignore quota/private mode errors
    }
  }, [
    orientation,
    exportResolution,
    clipCount,
    autoSubtitles,
    selectionCriteria,
    customHashtags,
    generatorMode,
    url,
    communitySort,
    communityTime,
  ]);

  // Debounced cloud sync of user preferences, workspace mode, URL & active watermark when signed in
  useEffect(() => {
    const user = authUser;
    if (!user || !user.emailVerified) return;
    if (profileBootstrappedUidRef.current !== user.uid) return;

    const cleanLastUrl = url.trim().slice(0, 500);
    const currentSig = JSON.stringify({
      orientation,
      exportResolution,
      clipCount,
      autoSubtitles,
      selectionCriteria,
      customHashtags,
      selectedWatermarkId: selectedWatermarkId || '',
      generatorMode,
      lastSourceUrl: cleanLastUrl,
      communitySort,
      communityTime,
    });
    if (lastSyncedProfilePrefsRef.current === currentSig) {
      return;
    }

    const timer = window.setTimeout(() => {
      setProfileSyncStatus('syncing');
      void saveUserProfile(user, {
        orientation,
        exportResolution,
        clipCount,
        autoSubtitles,
        selectionCriteria,
        customHashtags,
        selectedWatermarkId: selectedWatermarkId || '',
        generatorMode,
        lastSourceUrl: cleanLastUrl,
        communitySort,
        communityTime,
      })
        .then(() => {
          lastSyncedProfilePrefsRef.current = currentSig;
          setProfileSyncStatus('synced');
        })
        .catch(() => setProfileSyncStatus('synced'));
    }, 650);

    return () => window.clearTimeout(timer);
  }, [
    authUser,
    orientation,
    exportResolution,
    clipCount,
    autoSubtitles,
    selectionCriteria,
    customHashtags,
    selectedWatermarkId,
    generatorMode,
    url,
    communitySort,
    communityTime,
  ]);

  // Persist generated clip sessions to LocalStorage
  useEffect(() => {
    if (authLoading) return;
    const uid = authUser?.uid || null;
    if (sessionsStorageUidRef.current !== uid) return;

    try {
      const sanitized = sanitizeSessionsForStorage(sessions);
      window.localStorage.setItem(getSessionsStorageKey(uid), JSON.stringify(sanitized));
    } catch (error) {
      console.error('No se pudieron guardar las sesiones de clips en Local Storage.', error);
      setErrorMsg('No hay espacio disponible para guardar los clips en este navegador.');
    }
  }, [authLoading, authUser?.uid, sessions]);

  // Persist non-sensitive social channel metadata locally so already-placed networks survive reloads & get saved on sign-in
  useEffect(() => {
    try {
      const payload: SavedSocialMetaStore = {
        youtube: savedYouTubeMeta || null,
        tiktok: savedTikTokMeta || null,
        facebook: savedFacebookMeta || null,
        selectedFbPageId: selectedFbPageId || '',
      };
      window.localStorage.setItem(SOCIAL_META_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignore quota/private mode errors
    }
  }, [savedYouTubeMeta, savedTikTokMeta, savedFacebookMeta, selectedFbPageId]);

  // Persist creator watermarks & active watermark selection to LocalStorage
  useEffect(() => {
    try {
      window.localStorage.setItem(WATERMARKS_STORAGE_KEY, JSON.stringify(watermarks));
    } catch {
      // ignore quota/private mode errors
    }
  }, [watermarks]);

  useEffect(() => {
    try {
      if (selectedWatermarkId) {
        window.localStorage.setItem(SELECTED_WATERMARK_STORAGE_KEY, selectedWatermarkId);
      } else {
        window.localStorage.removeItem(SELECTED_WATERMARK_STORAGE_KEY);
      }
    } catch {
      // ignore
    }
  }, [selectedWatermarkId]);

  useEffect(() => {
    if (authLoading) return;
    const uid = authUser?.uid ?? null;
    if (communityClipStatusUidRef.current !== uid) return;

    try {
      window.localStorage.setItem(
        getCommunityClipStatusStorageKey(uid),
        JSON.stringify({
          viewedIds: [...viewedCommunityClipIds],
          dismissedIds: [...dismissedCommunityClipIds],
        })
      );
    } catch (err) {
      console.error('No se pudo guardar el estado local de los clips de Kick.', err);
    }
  }, [authLoading, authUser?.uid, viewedCommunityClipIds, dismissedCommunityClipIds]);

  // Subscribe to Firebase Auth & sync Firestore profile + clips + creator watermarks
  useEffect(() => {
    let mounted = true;
    let clipsUnsub: (() => void) | null = null;
    let watermarksUnsub: (() => void) | null = null;
    let migratedForUid: string | null = null;
    let migratedWatermarksForUid: string | null = null;

    const unsubAuth = subscribeAuthUser((user) => {
      if (!mounted) return;
      if (clipsUnsub) {
        clipsUnsub();
        clipsUnsub = null;
      }
      if (watermarksUnsub) {
        watermarksUnsub();
        watermarksUnsub = null;
      }

      if (!user || !user.emailVerified) {
        const guestSessions = loadSavedSessions(null);
        const guestCommunityStatus = loadCommunityClipStatus(null);
        communityClipStatusUidRef.current = null;
        setViewedCommunityClipIds(guestCommunityStatus.viewedIds);
        setDismissedCommunityClipIds(guestCommunityStatus.dismissedIds);
        setShowDismissedCommunityClips(false);
        sessionsStorageUidRef.current = null;
        sessionsRef.current = guestSessions;
        setSessions(guestSessions);
        const wasSignedIn = Boolean(authUserRef.current);
        previousUidRef.current = null;
        autoLoadedCommunityRef.current = null;
        profileBootstrappedUidRef.current = null;
        setProfileBootstrappedUid(null);
        lastSyncedProfilePrefsRef.current = null;
        syncedLocalPendingIdsRef.current.clear();
        syncedWatermarkPendingIdsRef.current.clear();
        setAuthUser(null);
        setAuthLoading(false);
        setProfileSyncStatus('idle');
        if (wasSignedIn) {
          setSavedYouTubeMeta(null);
          setSavedTikTokMeta(null);
          setSavedFacebookMeta(null);
        }
        return;
      }

      const prevUid = previousUidRef.current;
      const switchedAccount = Boolean(prevUid && prevUid !== user.uid);
      previousUidRef.current = user.uid;
      const communityStatus = loadCommunityClipStatus(user.uid);
      communityClipStatusUidRef.current = user.uid;
      setViewedCommunityClipIds(communityStatus.viewedIds);
      setDismissedCommunityClipIds(communityStatus.dismissedIds);
      setShowDismissedCommunityClips(false);
      const accountSessions = loadSavedSessions(user.uid);
      sessionsStorageUidRef.current = user.uid;
      sessionsRef.current = accountSessions;
      setSessions(accountSessions);

      if (switchedAccount) {
        setWatermarks([]);
        setSelectedWatermarkId('');
        setFreshSessionIds(new Set());
        setSelectedSessionIds(new Set());
        setCommunityClips([]);
        setCommunityChannelInfo(null);
        setCommunityNextCursor(null);
        setSelectedCommunityIds(new Set());
        setDiscoveredCandidates([]);
        setSelectedMomentIds(new Set());
        setSavedYouTubeMeta(null);
        setSavedTikTokMeta(null);
        setSavedFacebookMeta(null);
        deletedSessionIdsRef.current.clear();
        deletedWatermarkIdsRef.current.clear();
        cachedServerWatermarkIdsRef.current.clear();
        autoLoadedCommunityRef.current = null;
      }

      syncedLocalPendingIdsRef.current.clear();
      syncedWatermarkPendingIdsRef.current.clear();

      setAuthUser(user);
      setAuthLoading(false);
      setProfileSyncStatus('syncing');

      const preLoginLocalSessions = accountSessions;
      const preLoginLocalWatermarks = switchedAccount ? [] : [...watermarksRef.current];

      void (async () => {
        try {
          const existingProfile = await loadUserProfile(user.uid);
          if (!mounted || authUserRef.current?.uid !== user.uid) return;

          if (existingProfile) {
            const loadedOrientation: AspectOrientation =
              existingProfile.orientation === 'horizontal' ? 'horizontal' : 'vertical';
            const loadedResolution: ExportResolution =
              existingProfile.exportResolution === '4k' ? '4k' : '1080p';
            const loadedClipCount: 1 | 3 | 5 =
              existingProfile.clipCount === 1 || existingProfile.clipCount === 5
                ? existingProfile.clipCount
                : 3;
            const loadedAutoSubtitles = Boolean(existingProfile.autoSubtitles);
            const loadedSelectionCriteria: ClipSelectionCriteria =
              existingProfile.selectionCriteria || 'auto';
            const loadedCustomHashtags =
              typeof existingProfile.customHashtags === 'string'
                ? existingProfile.customHashtags || DEFAULT_CUSTOM_HASHTAGS
                : customHashtagsRef.current;
            const loadedSelectedWm =
              typeof existingProfile.selectedWatermarkId === 'string' &&
              !deletedWatermarkIdsRef.current.has(existingProfile.selectedWatermarkId)
                ? existingProfile.selectedWatermarkId
                : selectedWatermarkIdRef.current;
            const loadedGeneratorMode: GeneratorSourceMode =
              existingProfile.generatorMode === 'community-clips' ? 'community-clips' : 'live-vod';
            const loadedLastUrl =
              typeof existingProfile.lastSourceUrl === 'string'
                ? existingProfile.lastSourceUrl
                : urlRef.current;
            const loadedCommunitySort: 'date' | 'view' =
              existingProfile.communitySort === 'view' ? 'view' : 'date';
            const loadedCommunityTime: 'day' | 'week' | 'month' | 'all' =
              existingProfile.communityTime === 'day' ||
              existingProfile.communityTime === 'week' ||
              existingProfile.communityTime === 'all'
                ? existingProfile.communityTime
                : 'month';

            lastSyncedProfilePrefsRef.current = JSON.stringify({
              orientation: loadedOrientation,
              exportResolution: loadedResolution,
              clipCount: loadedClipCount,
              autoSubtitles: loadedAutoSubtitles,
              selectionCriteria: loadedSelectionCriteria,
              customHashtags: loadedCustomHashtags,
              selectedWatermarkId: loadedSelectedWm || '',
              generatorMode: loadedGeneratorMode,
              lastSourceUrl: loadedLastUrl.trim().slice(0, 500),
              communitySort: loadedCommunitySort,
              communityTime: loadedCommunityTime,
            });

            setOrientation(loadedOrientation);
            setExportResolution(loadedResolution);
            setClipCount(loadedClipCount);
            setAutoSubtitles(loadedAutoSubtitles);
            setSelectionCriteria(loadedSelectionCriteria);
            if (typeof existingProfile.customHashtags === 'string') {
              setCustomHashtags(loadedCustomHashtags);
            }
            if (typeof existingProfile.selectedWatermarkId === 'string') {
              setSelectedWatermarkId(loadedSelectedWm);
            }
            if (existingProfile.generatorMode) {
              setGeneratorMode(loadedGeneratorMode);
            }
            if (typeof existingProfile.lastSourceUrl === 'string' && existingProfile.lastSourceUrl.trim()) {
              setUrl(existingProfile.lastSourceUrl);
            }
            if (existingProfile.communitySort) {
              setCommunitySort(loadedCommunitySort);
            }
            if (existingProfile.communityTime) {
              setCommunityTime(loadedCommunityTime);
            }

            if (
              loadedGeneratorMode === 'community-clips' &&
              loadedLastUrl.trim() &&
              autoLoadedCommunityRef.current !== user.uid
            ) {
              autoLoadedCommunityRef.current = user.uid;
              window.setTimeout(() => {
                void fetchKickCommunityClipsRef.current?.({
                  targetUrl: loadedLastUrl.trim(),
                  sort: loadedCommunitySort,
                  time: loadedCommunityTime,
                });
              }, 80);
            }

            // Preserve any networks already connected/placed in this session and save them into the signed-in profile
            const placedYt = switchedAccount
              ? ytChannelRef.current ?? null
              : ytChannelRef.current ?? savedYtMetaRef.current ?? null;
            const placedTt = switchedAccount
              ? tiktokAccountRef.current ?? null
              : tiktokAccountRef.current ?? savedTtMetaRef.current ?? null;
            const placedFb = switchedAccount
              ? buildCurrentFbMeta(fbAccountRef.current, selectedFbPageIdRef.current, null)
              : buildCurrentFbMeta(
                  fbAccountRef.current,
                  selectedFbPageIdRef.current,
                  savedFbMetaRef.current ?? null
                );

            const mergedYt = placedYt ?? existingProfile.linkedYouTube ?? null;
            const mergedTt = placedTt ?? existingProfile.linkedTikTok ?? null;
            const mergedFb = placedFb ?? existingProfile.linkedFacebook ?? null;

            setSavedYouTubeMeta(mergedYt);
            setSavedTikTokMeta(mergedTt);
            setSavedFacebookMeta(mergedFb);
            if (mergedFb?.selectedPageId && !selectedFbPageIdRef.current) {
              setSelectedFbPageId(mergedFb.selectedPageId);
            }

            const needsSocialMerge =
              (placedYt &&
                (placedYt.id !== existingProfile.linkedYouTube?.id ||
                  placedYt.title !== existingProfile.linkedYouTube?.title)) ||
              (placedTt &&
                (placedTt.openId !== existingProfile.linkedTikTok?.openId ||
                  placedTt.displayName !== existingProfile.linkedTikTok?.displayName)) ||
              (placedFb &&
                (placedFb.id !== existingProfile.linkedFacebook?.id ||
                  placedFb.selectedPageId !== existingProfile.linkedFacebook?.selectedPageId ||
                  placedFb.selectedPageName !== existingProfile.linkedFacebook?.selectedPageName));

            if (needsSocialMerge) {
              await saveUserProfile(user, {
                orientation: loadedOrientation,
                exportResolution: loadedResolution,
                clipCount: loadedClipCount,
                autoSubtitles: loadedAutoSubtitles,
                selectionCriteria: loadedSelectionCriteria,
                customHashtags: loadedCustomHashtags,
                selectedWatermarkId: loadedSelectedWm || '',
                generatorMode: loadedGeneratorMode,
                lastSourceUrl: loadedLastUrl.trim().slice(0, 500),
                communitySort: loadedCommunitySort,
                communityTime: loadedCommunityTime,
                linkedYouTube: mergedYt,
                linkedTikTok: mergedTt,
                linkedFacebook: mergedFb,
              });
            }
          } else {
            const initialYt = ytChannelRef.current ?? savedYtMetaRef.current ?? null;
            const initialTt = tiktokAccountRef.current ?? savedTtMetaRef.current ?? null;
            const initialFb = buildCurrentFbMeta(
              fbAccountRef.current,
              selectedFbPageIdRef.current,
              savedFbMetaRef.current ?? null
            );
            lastSyncedProfilePrefsRef.current = JSON.stringify({
              orientation: orientationRef.current,
              exportResolution: exportResolutionRef.current,
              clipCount: clipCountRef.current,
              autoSubtitles: autoSubtitlesRef.current,
              selectionCriteria: selectionCriteriaRef.current,
              customHashtags: customHashtagsRef.current,
              selectedWatermarkId: selectedWatermarkIdRef.current || '',
              generatorMode: generatorModeRef.current,
              lastSourceUrl: urlRef.current.trim().slice(0, 500),
              communitySort: communitySortRef.current,
              communityTime: communityTimeRef.current,
            });
            await saveUserProfile(user, {
              orientation: orientationRef.current,
              exportResolution: exportResolutionRef.current,
              clipCount: clipCountRef.current,
              autoSubtitles: autoSubtitlesRef.current,
              selectionCriteria: selectionCriteriaRef.current,
              customHashtags: customHashtagsRef.current,
              selectedWatermarkId: selectedWatermarkIdRef.current || '',
              generatorMode: generatorModeRef.current,
              lastSourceUrl: urlRef.current.trim().slice(0, 500),
              communitySort: communitySortRef.current,
              communityTime: communityTimeRef.current,
              linkedYouTube: initialYt,
              linkedTikTok: initialTt,
              linkedFacebook: initialFb,
            });
            if (initialYt) setSavedYouTubeMeta(initialYt);
            if (initialTt) setSavedTikTokMeta(initialTt);
            if (initialFb) setSavedFacebookMeta(initialFb);
          }

          if (!mounted || authUserRef.current?.uid !== user.uid) return;
          profileBootstrappedUidRef.current = user.uid;
          setProfileBootstrappedUid(user.uid);

          watermarksUnsub = subscribeUserWatermarks(
            user.uid,
            (cloudDocs: StoredWatermarkDoc[]) => {
              if (!mounted || authUserRef.current?.uid !== user.uid) return;

              if (
                migratedWatermarksForUid !== user.uid &&
                preLoginLocalWatermarks.length > 0
              ) {
                migratedWatermarksForUid = user.uid;
                const cloudWmIds = new Set(cloudDocs.map((d) => d.id));
                const toMigrateWm = preLoginLocalWatermarks.filter(
                  (w) => !cloudWmIds.has(w.id) && !deletedWatermarkIdsRef.current.has(w.id)
                );
                for (const localWm of toMigrateWm) {
                  syncedWatermarkPendingIdsRef.current.add(localWm.id);
                  void upsertUserWatermark(user.uid, localWm).catch(() => {});
                }
              }

              const visibleCloudWm: CreatorWatermark[] = cloudDocs
                .filter((d) => !deletedWatermarkIdsRef.current.has(d.id))
                .map((d) => {
                  const isPage = d.kind === 'page' || d.id === PAGE_WATERMARK_ID;
                  return {
                    id: d.id,
                    creatorName: d.creatorName,
                    imageDataUrl: d.imageDataUrl,
                    naturalWidth: d.naturalWidth,
                    naturalHeight: d.naturalHeight,
                    scalePercent: d.scalePercent ?? DEFAULT_WATERMARK_SCALE_PERCENT,
                    posX: d.posX ?? DEFAULT_WATERMARK_POS_X,
                    posY: d.posY ?? DEFAULT_WATERMARK_POS_Y,
                    kind: isPage ? 'page' : 'creator',
                    isActive: d.isActive !== false,
                    createdAt: d.clientCreatedAt || Date.now(),
                  };
                });
              const cloudWmIdSet = new Set(visibleCloudWm.map((w) => w.id));
              const localPendingWm = watermarksRef.current.filter(
                (w) => !cloudWmIdSet.has(w.id) && !deletedWatermarkIdsRef.current.has(w.id)
              );
              for (const pendingWm of localPendingWm) {
                if (!syncedWatermarkPendingIdsRef.current.has(pendingWm.id)) {
                  syncedWatermarkPendingIdsRef.current.add(pendingWm.id);
                  void upsertUserWatermark(user.uid, pendingWm).catch(() => {});
                }
              }
              const combinedWm = [...localPendingWm, ...visibleCloudWm].sort(
                (a, b) => (b.createdAt || 0) - (a.createdAt || 0)
              );
              watermarksRef.current = combinedWm;
              setWatermarks(combinedWm);
              void syncWatermarksToServerCache(combinedWm);

              // Re-hydrate any clip session that loaded before its watermark doc arrived
              if (combinedWm.length > 0 && sessionsRef.current.length > 0) {
                setSessions((prev) => {
                  let changed = false;
                  const next = prev.map((s) => {
                    const cWm = s.watermarkId
                      ? combinedWm.find(
                          (w) => w.id === s.watermarkId && w.kind !== 'page' && w.id !== PAGE_WATERMARK_ID
                        ) || null
                      : null;
                    const pWm = s.pageWatermarkId
                      ? combinedWm.find(
                          (w) => w.id === s.pageWatermarkId || w.kind === 'page'
                        ) || null
                      : null;
                    if (!cWm && !pWm) return s;

                    const hasCV =
                      !cWm ||
                      s.layersVertical.some(
                        (l) => l.kind === 'image' && l.watermarkRole !== 'page' && l.watermarkId === cWm.id
                      );
                    const hasPV =
                      !pWm ||
                      s.layersVertical.some(
                        (l) => l.kind === 'image' && (l.watermarkRole === 'page' || l.watermarkId === pWm.id)
                      );
                    if (hasCV && hasPV) return s;

                    changed = true;
                    return {
                      ...s,
                      layersVertical: insertWatermarksIntoLayers(
                        s.layersVertical,
                        buildCombinedWatermarkLayers(cWm, pWm, 'vertical', s.duration || 15)
                      ),
                      layersHorizontal: insertWatermarksIntoLayers(
                        s.layersHorizontal,
                        buildCombinedWatermarkLayers(cWm, pWm, 'horizontal', s.duration || 15)
                      ),
                    };
                  });
                  return changed ? next : prev;
                });
              }
            },
            () => {
              if (mounted) setProfileSyncStatus('synced');
            }
          );

          clipsUnsub = subscribeUserClips(
            user.uid,
            (cloudDocs) => {
              if (!mounted || authUserRef.current?.uid !== user.uid) return;

              if (migratedForUid !== user.uid && preLoginLocalSessions.length > 0) {
                migratedForUid = user.uid;
                const cloudIds = new Set(cloudDocs.map((d) => d.id));
                const toMigrate = preLoginLocalSessions.filter(
                  (s) => !cloudIds.has(s.id) && !deletedSessionIdsRef.current.has(s.id)
                );
                for (const localSess of toMigrate) {
                  syncedLocalPendingIdsRef.current.add(localSess.id);
                  void upsertUserClip(user.uid, localSess).catch(() => {});
                }
              }

              const existingById = new Map<string, GeneratedClipSession>(
                sessionsRef.current.map((s) => [s.id, s])
              );
              const visibleCloudDocs = cloudDocs.filter(
                (d) => !deletedSessionIdsRef.current.has(d.id)
              );
              const cloudIdSet = new Set(visibleCloudDocs.map((d) => d.id));
              const mergedFromCloud = visibleCloudDocs.map((d) =>
                storedClipDocToSession(d, existingById.get(d.id))
              );
              // Keep any locally created or migrating sessions until synced or explicitly deleted by the user
              const localPending = sessionsRef.current.filter(
                (s) => !cloudIdSet.has(s.id) && !deletedSessionIdsRef.current.has(s.id)
              );
              for (const pendingSess of localPending) {
                if (!syncedLocalPendingIdsRef.current.has(pendingSess.id)) {
                  syncedLocalPendingIdsRef.current.add(pendingSess.id);
                  void upsertUserClip(user.uid, pendingSess).catch(() => {});
                }
              }
              const combined = [...localPending, ...mergedFromCloud].sort(
                (a, b) => (b.createdAt || 0) - (a.createdAt || 0)
              );
              setSessions(combined);
              setProfileSyncStatus('synced');
              const needCheck = combined.filter(
                (s) => s.mediaAvailable !== true || (!s.renderedUrl && !s.rawMediaUrl)
              );
              if (needCheck.length > 0) {
                void checkMediaAvailabilityBatch(needCheck, () => mounted);
              }
            },
            () => {
              if (mounted) setProfileSyncStatus('synced');
            }
          );
        } catch {
          if (mounted) setProfileSyncStatus('idle');
        }
      })();
    });

    return () => {
      mounted = false;
      unsubAuth();
      if (clipsUnsub) clipsUnsub();
      if (watermarksUnsub) watermarksUnsub();
    };
  }, [
    buildCurrentFbMeta,
    checkMediaAvailabilityBatch,
    storedClipDocToSession,
    syncWatermarksToServerCache,
  ]);

  const refreshSocialCapabilities = useCallback(
    async (notifyPlatform?: 'tiktok' | 'facebook') => {
      if (notifyPlatform && ENABLE_TIKTOK_AND_FACEBOOK) {
        setCheckingSocialCaps(true);
        setSocialCapsFeedback(null);
      }
      try {
        const r = await fetch(apiUrl('/api/capabilities'), { cache: 'no-store' });
        const parsed = await safeParseJson<{
          geminiConfigured?: boolean;
          tiktokConfigured?: boolean;
          facebookConfigured?: boolean;
          tiktokRedirectUri?: string;
          facebookRedirectUri?: string;
        }>(r);
        if (!r.ok || parsed.isHtml || !parsed.data) {
          if (parsed.isHtml || isStaticOnlyHost()) {
            setBackendUnavailable(true);
          }
          return;
        }
        setBackendUnavailable(false);
        const data = parsed.data;
        setGeminiConfigured(Boolean(data.geminiConfigured));
        setSocialCaps({
          tiktokConfigured: Boolean(data.tiktokConfigured),
          facebookConfigured: Boolean(data.facebookConfigured),
          tiktokRedirectUri: data.tiktokRedirectUri || '',
          facebookRedirectUri: data.facebookRedirectUri || '',
        });
        if (ENABLE_TIKTOK_AND_FACEBOOK && notifyPlatform === 'tiktok') {
          setSocialCapsFeedback(
            data.tiktokConfigured
              ? 'Claves de TikTok detectadas correctamente. Ya puedes pulsar "Conectar TikTok".'
              : 'El servidor aún no detecta TIKTOK_CLIENT_KEY y TIKTOK_CLIENT_SECRET. Guárdalas en Settings > Secrets y recarga la vista previa.'
          );
        } else if (ENABLE_TIKTOK_AND_FACEBOOK && notifyPlatform === 'facebook') {
          setSocialCapsFeedback(
            data.facebookConfigured
              ? 'Claves de Facebook detectadas correctamente. Ya puedes pulsar "Conectar Facebook".'
              : 'El servidor aún no detecta FACEBOOK_APP_ID y FACEBOOK_APP_SECRET. Guárdalas en Settings > Secrets y recarga la vista previa.'
          );
        }
      } catch {
        if (isStaticOnlyHost()) {
          setBackendUnavailable(true);
        }
        if (notifyPlatform && ENABLE_TIKTOK_AND_FACEBOOK) {
          setSocialCapsFeedback('No se pudo consultar el estado de credenciales en el servidor.');
        }
      } finally {
        if (notifyPlatform && ENABLE_TIKTOK_AND_FACEBOOK) {
          setCheckingSocialCaps(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    let mounted = true;
    void refreshSocialCapabilities();
    void fetchStorageStats();

    // Re-hydrate in-memory registry and verify server-side media files for LocalStorage sessions
    const initialSessions = sessionsRef.current;
    if (initialSessions.length > 0) {
      for (const s of initialSessions) {
        if (!mediaRegistryRef.current.has(s.mediaId)) {
          mediaRegistryRef.current.set(s.mediaId, {
            id: s.mediaId,
            name: `${s.title.slice(0, 40)}.mp4`,
            kind: 'video',
            mimeType: 'video/mp4',
            sizeBytes: s.rawSizeBytes || 0,
            duration: Math.max(2, s.duration || 15),
            width: s.sourceWidth || 1280,
            height: s.sourceHeight || 720,
            createdAt: s.createdAt || Date.now(),
            lastUsedAt: Date.now(),
            blob: new Blob(),
            objectUrl: s.rawMediaUrl,
            serverClipId: s.serverClipId,
          });
        }
      }
      void checkMediaAvailabilityBatch(initialSessions, () => mounted);
    }

    const registry = mediaRegistryRef.current;
    const renderedUrls = renderedUrlsRef.current;
    const abortMap = sessionAbortMapRef.current;

    const unsubscribeYtAuth = initYouTubeAuth(
      (_user, token) => {
        if (!mounted) return;
        setYtToken(token);
        setYtNeedsReconnect(false);
      },
      (user) => {
        if (!mounted) return;
        setYtToken(null);
        setYtChannel(null);
        setYtNeedsReconnect(Boolean(user));
      }
    );

    return () => {
      mounted = false;
      unsubscribeYtAuth();
      batchRerenderAbortRef.current?.abort();
      abortMap.forEach((ctrl) => ctrl.abort());
      abortMap.clear();
      registry.forEach((m) => {
        if (m.objectUrl?.startsWith('blob:')) URL.revokeObjectURL(m.objectUrl);
      });
      registry.clear();
      renderedUrls.forEach((u) => {
        if (u.startsWith('blob:')) URL.revokeObjectURL(u);
      });
      renderedUrls.clear();
    };
  }, [checkMediaAvailabilityBatch, fetchStorageStats, refreshSocialCapabilities]);

  const renderSessionMp4 = useCallback(
    async (
      sessionSnapshot: GeneratedClipSession,
      targetOrientation: AspectOrientation,
      targetResolution: ExportResolution,
      externalSignal?: AbortSignal
    ) => {
      const mediaItem = mediaRegistryRef.current.get(sessionSnapshot.mediaId);
      const effectiveServerClipId = sessionSnapshot.serverClipId || mediaItem?.serverClipId;
      let sourceBlob = mediaItem?.blob && mediaItem.blob.size > 0 ? mediaItem.blob : undefined;
      if (!sourceBlob) {
        const vaultedRaw = await getVaultClipBlob(
          buildRawVaultKeys({
            sessionId: sessionSnapshot.id,
            serverClipId: effectiveServerClipId,
            mediaId: sessionSnapshot.mediaId,
          })
        );
        if (vaultedRaw && vaultedRaw.size > 0) {
          sourceBlob = vaultedRaw;
          if (mediaItem) {
            mediaItem.blob = vaultedRaw;
            if (!mediaItem.objectUrl?.startsWith('blob:')) {
              mediaItem.objectUrl = URL.createObjectURL(vaultedRaw);
            }
          }
        }
      }
      if (!effectiveServerClipId && !sourceBlob) return;

      // Cancel any previous render running for this specific session card
      const prevCtrl = sessionAbortMapRef.current.get(sessionSnapshot.id);
      if (prevCtrl) prevCtrl.abort();

      const ctrl = new AbortController();
      sessionAbortMapRef.current.set(sessionSnapshot.id, ctrl);

      const onExternalAbort = () => ctrl.abort();
      if (externalSignal) {
        if (externalSignal.aborted) {
          ctrl.abort();
          return;
        }
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }

      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionSnapshot.id
            ? { ...s, isRendering: true, renderError: null }
            : s
        )
      );

      const layers =
        targetOrientation === 'vertical'
          ? sessionSnapshot.layersVertical
          : sessionSnapshot.layersHorizontal;

      try {
        const rendered = await renderClipToMp4({
          sourceBlob,
          layers,
          orientation: targetOrientation,
          resolution: targetResolution,
          title: sessionSnapshot.title,
          serverClipId: effectiveServerClipId,
          signal: ctrl.signal,
        });

        const base =
          sessionsRef.current.find((s) => s.id === sessionSnapshot.id) || sessionSnapshot;
        const updatedForCloud: GeneratedClipSession = {
          ...base,
          mediaAvailable: true,
          renderedUrl: rendered.mediaUrl,
          renderedFileName: rendered.fileName,
          renderedClipId: rendered.renderedClipId,
          renderedSizeBytes: rendered.sizeBytes,
          renderedOrientation: targetOrientation,
          renderedResolution: targetResolution,
          isRendering: false,
          renderError: null,
        };

        setSessions((prev) =>
          prev.map((s) => {
            if (s.id !== sessionSnapshot.id) return s;
            if (s.renderedUrl && s.renderedUrl.startsWith('blob:') && s.renderedUrl !== rendered.mediaUrl) {
              URL.revokeObjectURL(s.renderedUrl);
              renderedUrlsRef.current.delete(s.renderedUrl);
            }
            return {
              ...s,
              mediaAvailable: true,
              renderedUrl: rendered.mediaUrl,
              renderedFileName: rendered.fileName,
              renderedClipId: rendered.renderedClipId,
              renderedSizeBytes: rendered.sizeBytes,
              renderedOrientation: targetOrientation,
              renderedResolution: targetResolution,
              isRendering: false,
              renderError: null,
            };
          })
        );
        syncSessionToCloud(updatedForCloud);
        void persistRenderedInVault(
          sessionSnapshot.id,
          rendered.renderedClipId,
          rendered.mediaUrl,
          rendered.sizeBytes
        );
        void fetchStorageStats();
      } catch (err) {
        if (ctrl.signal.aborted) {
          setSessions((prev) =>
            prev.map((s) =>
              s.id === sessionSnapshot.id ? { ...s, isRendering: false } : s
            )
          );
          return;
        }
        const msg = err instanceof Error ? err.message : 'No se pudo renderizar el MP4.';
        setSessions((prev) =>
          prev.map((s) =>
            s.id === sessionSnapshot.id
              ? { ...s, isRendering: false, renderError: msg }
              : s
          )
        );
      } finally {
        if (externalSignal) {
          externalSignal.removeEventListener('abort', onExternalAbort);
        }
        if (sessionAbortMapRef.current.get(sessionSnapshot.id) === ctrl) {
          sessionAbortMapRef.current.delete(sessionSnapshot.id);
        }
      }
    },
    [fetchStorageStats, persistRenderedInVault, syncSessionToCloud]
  );

  // Only render clips that do not have a saved rendered MP4 yet; already-saved clips remain viewable without re-rendering
  useEffect(() => {
    const unrendered = sessionsRef.current.filter(
      (s) =>
        !s.isRendering &&
        !s.renderError &&
        s.mediaAvailable === true &&
        !s.renderedClipId &&
        !s.renderedUrl
    );
    if (unrendered.length === 0) return;

    batchRerenderAbortRef.current?.abort();
    const batchCtrl = new AbortController();
    batchRerenderAbortRef.current = batchCtrl;

    (async () => {
      for (const s of unrendered) {
        if (batchCtrl.signal.aborted) break;
        const latest = sessionsRef.current.find((item) => item.id === s.id) || s;
        await renderSessionMp4(latest, orientation, exportResolution, batchCtrl.signal);
      }
    })();

    return () => {
      batchCtrl.abort();
    };
  }, [orientation, exportResolution, renderSessionMp4]);

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) setUrl(text.trim());
    } catch {
      // Clipboard read not granted
    }
  };

  const buildSessionFromServerClip = async (params: {
    serverClipId: string;
    mediaUrl: string;
    sizeBytes: number;
    duration: number;
    width: number;
    height: number;
    title: string;
    selectionReason?: string;
    sourceTitle?: string;
    thumbnailUrl?: string;
    sourceUrl?: string;
    sourceCandidate?: ClipCandidate;
    withSubtitles: boolean;
    renderProgressPrefix?: string;
    watermarkOverride?: CreatorWatermark | null;
    pageWatermarkOverride?: CreatorWatermark | null;
    layoutOverride?: DetectedLayoutResult;
    onProgress?: (stage: string) => void;
  }): Promise<GeneratedClipSession> => {
    const {
      serverClipId,
      mediaUrl,
      sizeBytes,
      duration,
      width,
      height,
      title,
      selectionReason,
      sourceTitle,
      thumbnailUrl,
      sourceUrl,
      sourceCandidate,
      withSubtitles,
      renderProgressPrefix,
      watermarkOverride,
      pageWatermarkOverride,
      layoutOverride,
      onProgress,
    } = params;
    const mediaId = `srv-${serverClipId}`;
    const safeDur = Math.max(2, duration || 15);
    const srcW = width || 1280;
    const srcH = height || 720;
    const mediaItem: TempMediaItem = {
      id: mediaId,
      name: `${title.slice(0, 40)}.mp4`,
      kind: 'video',
      mimeType: 'video/mp4',
      sizeBytes,
      duration: safeDur,
      width: srcW,
      height: srcH,
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
      blob: new Blob(),
      objectUrl: mediaUrl,
      serverClipId,
    };
    mediaRegistryRef.current.set(mediaId, mediaItem);

    onProgress?.(`Analizando contenido y encuadre...`);
    const [layout, titleInfo] = await Promise.all([
      layoutOverride
        ? Promise.resolve(layoutOverride)
        : detectLayoutFromServerClip(serverClipId, geminiConfigured),
      analyzeClipTitleAndReason({
        serverClipId,
        fallbackTitle: title,
        selectionReason: selectionReason || sourceCandidate?.reason,
        sourceTitle,
        criteria: selectionCriteriaRef.current,
      }),
    ]);

    const finalTitle = titleInfo.title || title;
    const finalDescription = titleInfo.description || undefined;
    const finalSelectionReason =
      titleInfo.reason || selectionReason || sourceCandidate?.reason;

    let layersVertical = buildAutoClipLayers(mediaItem, layout, 'vertical');
    let layersHorizontal = buildAutoClipLayers(mediaItem, layout, 'horizontal');

    const activeWatermark =
      watermarkOverride !== undefined
        ? watermarkOverride
        : watermarksRef.current.find(
            (w) =>
              w.id === selectedWatermarkIdRef.current &&
              w.kind !== 'page' &&
              w.id !== PAGE_WATERMARK_ID
          ) || null;
    const activePageWm =
      pageWatermarkOverride !== undefined
        ? pageWatermarkOverride
        : (() => {
            const pw = watermarksRef.current.find(
              (w) => w.kind === 'page' || w.id === PAGE_WATERMARK_ID
            );
            return pw && pw.isActive !== false ? pw : null;
          })();

    if (activeWatermark || activePageWm) {
      layersVertical = insertWatermarksIntoLayers(
        layersVertical,
        buildCombinedWatermarkLayers(activeWatermark, activePageWm, 'vertical', safeDur)
      );
      layersHorizontal = insertWatermarksIntoLayers(
        layersHorizontal,
        buildCombinedWatermarkLayers(activeWatermark, activePageWm, 'horizontal', safeDur)
      );
    }

    let extractedCues: SubtitleCue[] | undefined;
    if (withSubtitles && geminiConfigured) {
      onProgress?.(`Generando subtítulos...`);
      try {
        const audioResp = await apiFetch(`/api/clip-audio/${encodeURIComponent(serverClipId)}`);
        if (audioResp.ok) {
          const audioBlob = await audioResp.blob();
          const { cues } = await generateSubtitlesFromBlob(audioBlob, safeDur);
          if (cues.length > 0) {
            extractedCues = cues;
            attachSubtitleCuesToLayers(mediaId, cues, safeDur, layersVertical, layersHorizontal);
          }
        }
      } catch {
        // Optional subtitle generation failed; continue with framed video
      }
    }

    const activeOrientation = orientationRef.current;
    const activeResolution = exportResolutionRef.current;
    const targetLayers = activeOrientation === 'vertical' ? layersVertical : layersHorizontal;

    onProgress?.(
      renderProgressPrefix
        ? `${renderProgressPrefix} en ${activeResolution.toUpperCase()}...`
        : `Renderizando MP4 (${activeResolution.toUpperCase()})...`
    );

    let renderedUrl: string | undefined;
    let renderedFileName: string | undefined;
    let renderedClipId: string | undefined;
    let renderedSizeBytes: number | undefined;
    let renderError: string | null = null;

    try {
      const rendered = await renderClipToMp4({
        layers: targetLayers,
        orientation: activeOrientation,
        resolution: activeResolution,
        title: finalTitle,
        serverClipId,
      });
      renderedUrl = rendered.mediaUrl;
      renderedFileName = rendered.fileName;
      renderedClipId = rendered.renderedClipId;
      renderedSizeBytes = rendered.sizeBytes;
    } catch (err) {
      renderError = err instanceof Error ? err.message : 'No se pudo generar el MP4.';
    }

    const sessionObj: GeneratedClipSession = {
      id: `sess-${mediaId}`,
      title: finalTitle,
      aiDescription: finalDescription,
      mediaId,
      duration: safeDur,
      createdAt: Date.now(),
      sourceUrl,
      sourceCandidate,
      selectionReason: finalSelectionReason,
      sourceWidth: srcW,
      sourceHeight: srcH,
      mediaAvailable: true,
      thumbnailUrl,
      layout,
      layersVertical,
      layersHorizontal,
      renderedUrl,
      renderedFileName,
      renderedClipId,
      renderedSizeBytes,
      renderedOrientation: renderedUrl ? activeOrientation : undefined,
      renderedResolution: renderedUrl ? activeResolution : undefined,
      isRendering: false,
      renderError,
      serverClipId,
      rawMediaUrl: mediaUrl,
      rawSizeBytes: sizeBytes,
      watermarkId: activeWatermark?.id,
      watermarkCreatorName: activeWatermark?.creatorName,
      pageWatermarkId: activePageWm?.id,
      pageWatermarkName: activePageWm?.creatorName,
      subtitleCues: extractedCues,
    };

    if (renderedUrl) {
      void persistRenderedInVault(sessionObj.id, renderedClipId, renderedUrl, renderedSizeBytes);
    }
    void persistRawInVault(sessionObj.id, serverClipId, mediaId, mediaUrl, sizeBytes);

    return sessionObj;
  };

  const buildSessionFromBlob = async (
    blob: Blob,
    title: string,
    thumbnailUrl?: string,
    withSubtitles = false,
    renderProgressPrefix?: string,
    onProgress?: (stage: string) => void
  ): Promise<GeneratedClipSession> => {
    const meta = await probeMediaMetadata(blob, 'video');
    const objectUrl = URL.createObjectURL(blob);
    const mediaId = `auto-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const mediaItem: TempMediaItem = {
      id: mediaId,
      name: `${title.slice(0, 40)}.mp4`,
      kind: 'video',
      mimeType: blob.type || 'video/mp4',
      sizeBytes: blob.size,
      duration: Math.max(2, meta.duration || 15),
      width: meta.width || 1280,
      height: meta.height || 720,
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
      blob,
      objectUrl,
    };
    mediaRegistryRef.current.set(mediaId, mediaItem);

    onProgress?.(`Acomodando cámara y videojuego...`);
    const layout = await detectOptimalClipLayout(mediaItem, geminiConfigured);
    let layersVertical = buildAutoClipLayers(mediaItem, layout, 'vertical');
    let layersHorizontal = buildAutoClipLayers(mediaItem, layout, 'horizontal');

    const activeWatermark =
      watermarksRef.current.find(
        (w) =>
          w.id === selectedWatermarkIdRef.current &&
          w.kind !== 'page' &&
          w.id !== PAGE_WATERMARK_ID
      ) || null;
    const activePageWm = (() => {
      const pw = watermarksRef.current.find(
        (w) => w.kind === 'page' || w.id === PAGE_WATERMARK_ID
      );
      return pw && pw.isActive !== false ? pw : null;
    })();
    if (activeWatermark || activePageWm) {
      layersVertical = insertWatermarksIntoLayers(
        layersVertical,
        buildCombinedWatermarkLayers(activeWatermark, activePageWm, 'vertical', mediaItem.duration)
      );
      layersHorizontal = insertWatermarksIntoLayers(
        layersHorizontal,
        buildCombinedWatermarkLayers(
          activeWatermark,
          activePageWm,
          'horizontal',
          mediaItem.duration
        )
      );
    }

    let extractedCues: SubtitleCue[] | undefined;
    if (withSubtitles && geminiConfigured) {
      onProgress?.(`Generando subtítulos automáticos...`);
      try {
        const { cues } = await generateSubtitlesFromBlob(blob, mediaItem.duration);
        if (cues.length > 0) {
          extractedCues = cues;
          attachSubtitleCuesToLayers(
            mediaId,
            cues,
            mediaItem.duration,
            layersVertical,
            layersHorizontal
          );
        }
      } catch {
        // Optional speech subtitle generation failed; continue with framed video
      }
    }

    const activeOrientation = orientationRef.current;
    const activeResolution = exportResolutionRef.current;
    const targetLayers = activeOrientation === 'vertical' ? layersVertical : layersHorizontal;

    onProgress?.(
      renderProgressPrefix
        ? `${renderProgressPrefix} en ${activeResolution.toUpperCase()}...`
        : `Renderizando MP4 (${activeResolution.toUpperCase()})...`
    );

    let renderedUrl: string | undefined;
    let renderedFileName: string | undefined;
    let renderedClipId: string | undefined;
    let renderedSizeBytes: number | undefined;
    let renderError: string | null = null;

    try {
      const rendered = await renderClipToMp4({
        sourceBlob: blob,
        layers: targetLayers,
        orientation: activeOrientation,
        resolution: activeResolution,
        title,
      });
      renderedUrl = rendered.mediaUrl;
      renderedFileName = rendered.fileName;
      renderedClipId = rendered.renderedClipId;
      renderedSizeBytes = rendered.sizeBytes;
    } catch (err) {
      renderError = err instanceof Error ? err.message : 'No se pudo generar el MP4.';
    }

    const sessionObj: GeneratedClipSession = {
      id: `sess-${mediaId}`,
      title,
      mediaId,
      duration: mediaItem.duration,
      createdAt: Date.now(),
      selectionReason: 'Video subido · encuadre automático',
      sourceWidth: mediaItem.width,
      sourceHeight: mediaItem.height,
      mediaAvailable: true,
      thumbnailUrl,
      layout,
      layersVertical,
      layersHorizontal,
      renderedUrl,
      renderedFileName,
      renderedClipId,
      renderedSizeBytes,
      renderedOrientation: renderedUrl ? activeOrientation : undefined,
      renderedResolution: renderedUrl ? activeResolution : undefined,
      isRendering: false,
      renderError,
      rawMediaUrl: objectUrl,
      rawSizeBytes: blob.size,
      watermarkId: activeWatermark?.id,
      watermarkCreatorName: activeWatermark?.creatorName,
      pageWatermarkId: activePageWm?.id,
      pageWatermarkName: activePageWm?.creatorName,
      subtitleCues: extractedCues,
    };

    if (renderedUrl) {
      void persistRenderedInVault(sessionObj.id, renderedClipId, renderedUrl, renderedSizeBytes);
    }
    void persistRawInVault(sessionObj.id, undefined, mediaId, blob, blob.size);

    return sessionObj;
  };

  const isCandidateAlreadyGenerated = (cand: ClipCandidate, existing: GeneratedClipSession[]) => {
    return existing.some((s) => {
      const prev = s.sourceCandidate;
      if (!prev) return false;
      if (prev.id && cand.id && prev.id === cand.id && prev.streamUrl === cand.streamUrl) {
        return true;
      }
      if (
        typeof cand.startTime === 'number' &&
        typeof prev.startTime === 'number' &&
        prev.streamUrl === cand.streamUrl
      ) {
        const cEnd = cand.startTime + (cand.duration || 30);
        const pEnd = prev.startTime + (prev.duration || s.duration || 30);
        const overlap = Math.min(cEnd, pEnd) - Math.max(cand.startTime, prev.startTime);
        if (overlap > 10) return true;
      }
      if (
        typeof cand.startTime !== 'number' &&
        typeof prev.startTime !== 'number' &&
        prev.streamUrl === cand.streamUrl
      ) {
        return true;
      }
      return false;
    });
  };

  const getCandidateCacheKey = (cand: ClipCandidate) =>
    `${cand.sourceKind}::${cand.streamUrl}::${
      typeof cand.startTime === 'number' && cand.startTime > 0 ? cand.startTime.toFixed(1) : 'full'
    }::${Math.round(cand.duration || 40)}`;

  const prepareCandidateSourceMedia = async (
    cand: ClipCandidate,
    cookiesValue?: string
  ): Promise<{
    serverClipId: string;
    sizeBytes: number;
    duration: number;
    width: number;
    height: number;
    mediaUrl: string;
  }> => {
    const cacheKey = getCandidateCacheKey(cand);
    const cached = preparedCandidateCacheRef.current.get(cacheKey);
    if (cached) {
      try {
        const avResp = await apiFetch('/api/media-availability', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clipIds: [cached.serverClipId] }),
        });
        if (avResp.ok) {
          const avParsed = await safeParseJson<{ available?: Record<string, boolean> }>(avResp);
          if (avParsed.data?.available?.[cached.serverClipId]) {
            return cached;
          }
        }
      } catch {
        // Re-extract below if availability check fails
      }
      preparedCandidateCacheRef.current.delete(cacheKey);
    }

    let lastErr: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const resp = await apiFetch('/api/extract-clip', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            streamUrl: cand.streamUrl,
            sourceKind: cand.sourceKind,
            startTime: cand.startTime,
            duration: cand.duration,
            youtubeCookies: cookiesValue,
            returnMeta: true,
          }),
        });
        const parsed = await safeParseJson<{
          ok?: boolean;
          serverClipId?: string;
          sizeBytes?: number;
          duration?: number;
          width?: number;
          height?: number;
          mediaUrl?: string;
          error?: string;
        }>(resp);

        if (!resp.ok || !parsed.data) {
          if (parsed.isHtml) {
            setBackendUnavailable(true);
          }
          const msg = formatApiErrorMessage(resp, parsed, `No se pudo extraer "${cand.title}"`);
          if (attempt === 0 && !parsed.isHtml && resp.status >= 500) {
            await new Promise((r) => setTimeout(r, 600));
            continue;
          }
          throw new Error(msg);
        }

        const meta = parsed.data;
        if (!meta.ok || !meta.serverClipId || !meta.mediaUrl) {
          throw new Error(meta.error || `El clip "${cand.title}" no devolvió un video válido.`);
        }

        const resolvedMediaUrl = apiUrl(meta.mediaUrl);
        const prepared = {
          serverClipId: meta.serverClipId,
          sizeBytes: meta.sizeBytes || 0,
          duration: meta.duration || cand.duration || 30,
          width: meta.width || 1280,
          height: meta.height || 720,
          mediaUrl: resolvedMediaUrl,
        };
        preparedCandidateCacheRef.current.set(cacheKey, prepared);
        void fetchStorageStats();
        return prepared;
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(`No se pudo extraer "${cand.title}".`);
        if (attempt === 0 && !lastErr.message.includes('servidor de procesamiento')) {
          await new Promise((r) => setTimeout(r, 500));
          continue;
        }
        throw lastErr;
      }
    }
    throw lastErr || new Error(`No se pudo extraer "${cand.title}".`);
  };

  const fallbackExtractForPreview = async (cand: ClipCandidate) => {
    setCandidatePreview((prev) =>
      prev && prev.cand.id === cand.id ? { ...prev, loading: true, error: null } : prev
    );
    try {
      const prepared = await prepareCandidateSourceMedia(
        cand,
        youtubeCookies.trim() || undefined
      );
      setCandidatePreview((prev) =>
        prev && prev.cand.id === cand.id
          ? {
              ...prev,
              loading: false,
              error: null,
              serverClipId: prepared.serverClipId,
              mediaUrl: prepared.mediaUrl,
              sizeBytes: prepared.sizeBytes,
              duration: prepared.duration,
            }
          : prev
      );
    } catch (err) {
      setCandidatePreview((prev) =>
        prev && prev.cand.id === cand.id
          ? {
              ...prev,
              loading: false,
              error:
                err instanceof Error
                  ? err.message
                  : 'No se pudo cargar la vista previa de este clip.',
            }
          : prev
      );
    }
  };

  const markCommunityClipViewed = (clipId: string) => {
    setViewedCommunityClipIds((prev) => (prev.has(clipId) ? prev : new Set(prev).add(clipId)));
  };

  const markCommunityClipDismissed = (clipId: string) => {
    markCommunityClipViewed(clipId);
    setDismissedCommunityClipIds((prev) => (prev.has(clipId) ? prev : new Set(prev).add(clipId)));
    setSelectedCommunityIds((prev) => {
      if (!prev.has(clipId)) return prev;
      const next = new Set(prev);
      next.delete(clipId);
      return next;
    });
  };

  const restoreCommunityClip = (clipId: string) => {
    setDismissedCommunityClipIds((prev) => {
      if (!prev.has(clipId)) return prev;
      const next = new Set(prev);
      next.delete(clipId);
      return next;
    });
  };

  const activeCommunityClips = communityClips.filter(
    (clip) => !dismissedCommunityClipIds.has(clip.id)
  );
  const displayedCommunityClips = showDismissedCommunityClips
    ? communityClips
    : activeCommunityClips;
  const dismissedCommunityClipCount = communityClips.filter((clip) =>
    dismissedCommunityClipIds.has(clip.id)
  ).length;
  const viewedCommunityClipCount = communityClips.filter((clip) =>
    viewedCommunityClipIds.has(clip.id)
  ).length;

  const handlePreviewCandidate = async (
    cand: ClipCandidate,
    origin: 'community' | 'moment'
  ) => {
    if (origin === 'community') markCommunityClipViewed(cand.id);
    const cacheKey = getCandidateCacheKey(cand);
    const cached = preparedCandidateCacheRef.current.get(cacheKey);
    if (cached) {
      setCandidatePreview({
        cand,
        origin,
        loading: false,
        error: null,
        serverClipId: cached.serverClipId,
        mediaUrl: cached.mediaUrl,
        sizeBytes: cached.sizeBytes,
        duration: cached.duration,
      });
      return;
    }

    if (canStreamDirectlyInBrowser(cand)) {
      setCandidatePreview({
        cand,
        origin,
        loading: false,
        error: null,
        mediaUrl: cand.streamUrl,
        duration: cand.duration,
      });
      // Silently warm server cache in background for instant Framing/Edit/Download
      void prepareCandidateSourceMedia(cand, youtubeCookies.trim() || undefined)
        .then((prepared) => {
          setCandidatePreview((prev) =>
            prev && prev.cand.id === cand.id
              ? {
                  ...prev,
                  serverClipId: prepared.serverClipId,
                  sizeBytes: prepared.sizeBytes,
                  duration: prepared.duration || prev.duration,
                }
              : prev
          );
        })
        .catch(() => {});
      return;
    }

    await fallbackExtractForPreview(cand);
  };

  const handleDownloadCandidateOriginal = async (cand: ClipCandidate) => {
    setDownloadingCandidateId(cand.id);
    setCandidateDownloadProgress(0);
    setErrorMsg(null);
    try {
      const prepared = await prepareCandidateSourceMedia(
        cand,
        youtubeCookies.trim() || undefined
      );
      const safeName =
        (cand.title || 'clip-original')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^\p{L}\p{N}\s_-]+/gu, '')
          .trim()
          .replace(/\s+/g, '-')
          .slice(0, 42) || 'clip-original';
      await downloadMediaChunked(
        prepared.mediaUrl,
        prepared.sizeBytes,
        `${safeName}-original.mp4`,
        (pct) => setCandidateDownloadProgress(pct)
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'No se pudo descargar el clip original.';
      if (candidatePreview && candidatePreview.cand.id === cand.id) {
        setCandidatePreview((prev) => (prev ? { ...prev, error: msg } : prev));
      } else {
        setErrorMsg(msg);
      }
    } finally {
      setDownloadingCandidateId(null);
      setCandidateDownloadProgress(0);
    }
  };

  const fallbackExtractForFraming = async (cand: ClipCandidate, origin: 'community' | 'moment') => {
    setFramingTarget({
      kind: 'candidate',
      cand,
      origin,
      loading: true,
      error: null,
      duration: cand.duration || 30,
    });
    try {
      const prepared = await prepareCandidateSourceMedia(
        cand,
        youtubeCookies.trim() || undefined
      );
      setFramingTarget((prev) =>
        prev && prev.kind === 'candidate' && prev.cand.id === cand.id
          ? {
              ...prev,
              loading: false,
              error: null,
              serverClipId: prepared.serverClipId,
              mediaUrl: prepared.mediaUrl,
              duration: prepared.duration,
              width: prepared.width,
              height: prepared.height,
            }
          : prev
      );
    } catch (err) {
      setFramingTarget((prev) =>
        prev && prev.kind === 'candidate' && prev.cand.id === cand.id
          ? {
              ...prev,
              loading: false,
              error:
                err instanceof Error
                  ? err.message
                  : 'No se pudo cargar el clip para encuadrarlo.',
            }
          : prev
      );
    }
  };

  const handleOpenCandidateFraming = async (
    cand: ClipCandidate,
    origin: 'community' | 'moment',
    prefetched?: {
      serverClipId?: string;
      mediaUrl?: string;
      duration?: number;
      width?: number;
      height?: number;
    }
  ) => {
    if (origin === 'community') markCommunityClipViewed(cand.id);
    if (prefetched?.mediaUrl) {
      setFramingTarget({
        kind: 'candidate',
        cand,
        origin,
        loading: false,
        error: null,
        serverClipId: prefetched.serverClipId,
        mediaUrl: prefetched.mediaUrl,
        duration: prefetched.duration || cand.duration || 30,
        width: prefetched.width,
        height: prefetched.height,
      });
      return;
    }

    const cached = preparedCandidateCacheRef.current.get(getCandidateCacheKey(cand));
    if (cached) {
      setFramingTarget({
        kind: 'candidate',
        cand,
        origin,
        loading: false,
        error: null,
        serverClipId: cached.serverClipId,
        mediaUrl: cached.mediaUrl,
        duration: cached.duration || cand.duration || 30,
        width: cached.width,
        height: cached.height,
      });
      return;
    }

    if (canStreamDirectlyInBrowser(cand)) {
      setFramingTarget({
        kind: 'candidate',
        cand,
        origin,
        loading: false,
        error: null,
        mediaUrl: cand.streamUrl,
        duration: cand.duration || 30,
      });
      void prepareCandidateSourceMedia(cand, youtubeCookies.trim() || undefined)
        .then((prepared) => {
          setFramingTarget((prev) =>
            prev && prev.kind === 'candidate' && prev.cand.id === cand.id
              ? {
                  ...prev,
                  serverClipId: prepared.serverClipId,
                  duration: prepared.duration || prev.duration,
                  width: prepared.width,
                  height: prepared.height,
                }
              : prev
          );
        })
        .catch(() => {});
      return;
    }

    await fallbackExtractForFraming(cand, origin);
  };

  const handleOpenSessionFraming = (sessionId: string) => {
    setFramingTarget({ kind: 'session', sessionId });
  };

  const extractCandidatesToSessions = (
    targets: ClipCandidate[],
    cookiesValue?: string,
    sourceUrl?: string,
    sourceTitle?: string,
    layoutOverridesMap?: Record<string, DetectedLayoutResult>
  ) => {
    const activeOverrides = { ...(layoutOverridesMap ?? customCandidateLayouts) };
    const useSubtitles = autoSubtitlesRef.current;
    let scrolledToResults = false;

    const tasks: JobTask[] = targets.map((cand, idx) => ({
      id: `job-${cand.id}-${Date.now()}-${idx}`,
      candidateId: cand.id,
      title: cand.title,
      run: async (onProgress) => {
        onProgress('Descargando fuente del clip...');
        const meta = await prepareCandidateSourceMedia(cand, cookiesValue);

        const sess = await buildSessionFromServerClip({
          serverClipId: meta.serverClipId,
          mediaUrl: meta.mediaUrl,
          sizeBytes: meta.sizeBytes,
          duration: meta.duration,
          width: meta.width,
          height: meta.height,
          title: cand.title,
          selectionReason: cand.reason,
          sourceTitle,
          thumbnailUrl: cand.thumbnailUrl,
          sourceUrl,
          sourceCandidate: cand,
          withSubtitles: useSubtitles,
          renderProgressPrefix: targets.length > 1 ? `Renderizando (${idx + 1}/${targets.length})` : undefined,
          layoutOverride: activeOverrides[cand.id],
          onProgress,
        });

        setFreshSessionIds((prev) => new Set(prev).add(sess.id));
        setSessions((prev) => {
          const withoutDup = prev.filter((item) => item.id !== sess.id);
          return [sess, ...withoutDup];
        });
        setDiscoveredCandidates((prev) => prev.filter((c) => c.id !== cand.id));
        setSelectedMomentIds((prev) => {
          if (!prev.has(cand.id)) return prev;
          const next = new Set(prev);
          next.delete(cand.id);
          return next;
        });
        syncSessionToCloud(sess);
        void fetchStorageStats();

        if (!scrolledToResults) {
          scrolledToResults = true;
          window.setTimeout(() => {
            resultadosRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 80);
        }
      },
    }));

    enqueueClipJobs(tasks);
  };

  const fetchKickCommunityClips = async (opts?: {
    targetUrl?: string;
    sort?: 'date' | 'view';
    time?: 'day' | 'week' | 'month' | 'all';
    cursor?: string | null;
    append?: boolean;
  }) => {
    const rawTarget = (opts?.targetUrl ?? url).trim();
    if (!rawTarget) {
      setErrorMsg('Pega el link de un canal de Kick (ej: https://kick.com/westcol) o escribe su nombre.');
      return;
    }

    const useSort = opts?.sort ?? communitySort;
    const useTime = opts?.time ?? communityTime;
    const append = Boolean(opts?.append && opts?.cursor);

    setErrorMsg(null);
    if (append) {
      setCommunityLoadingMore(true);
    } else {
      setCommunityLoading(true);
      setSelectedCommunityIds(new Set());
    }

    try {
      const resp = await apiFetch('/api/kick/clips', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: rawTarget,
          sort: useSort,
          time: useTime,
          cursor: opts?.cursor || undefined,
        }),
      });
      const parsed = await safeParseJson<{
        ok?: boolean;
        error?: string;
        channelSlug?: string;
        channelName?: string;
        channelAvatar?: string;
        isLive?: boolean;
        liveTitle?: string;
        appliedTime?: string;
        nextCursor?: string | null;
        clips?: ClipCandidate[];
      }>(resp);
      const data = parsed.data;

      if (!resp.ok || !data?.ok) {
        if (parsed.isHtml) setBackendUnavailable(true);
        throw new Error(
          formatApiErrorMessage(resp, parsed, 'No se pudieron cargar los clips de ese canal de Kick')
        );
      }

      const incoming = data.clips || [];
      setCommunityChannelInfo({
        channelSlug: data.channelSlug || rawTarget,
        channelName: data.channelName || data.channelSlug || rawTarget,
        channelAvatar: data.channelAvatar,
        isLive: data.isLive,
        liveTitle: data.liveTitle,
        appliedTime: data.appliedTime,
      });
      setCommunityNextCursor(data.nextCursor || null);

      if (append) {
        setCommunityClips((prev) => {
          const seen = new Set(prev.map((c) => c.id));
          const merged = [...prev];
          for (const item of incoming) {
            if (!seen.has(item.id)) {
              seen.add(item.id);
              merged.push(item);
            }
          }
          return merged;
        });
      } else {
        setCommunityClips(incoming);
        if (incoming.length === 0) {
          setErrorMsg(
            `El canal "${data.channelName || data.channelSlug}" aún no tiene clips públicos guardados en ese rango.`
          );
        }
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'No se pudieron consultar los clips de Kick.'
      );
    } finally {
      setCommunityLoading(false);
      setCommunityLoadingMore(false);
    }
  };
  fetchKickCommunityClipsRef.current = fetchKickCommunityClips;

  const toggleSelectCommunityClip = (clipId: string) => {
    setSelectedCommunityIds((prev) => {
      const next = new Set(prev);
      if (next.has(clipId)) next.delete(clipId);
      else next.add(clipId);
      return next;
    });
  };

  const handleSelectAllCommunityClips = () => {
    if (displayedCommunityClips.length === 0) return;
    setSelectedCommunityIds((prev) => {
      const allDisplayedSelected = displayedCommunityClips.every((clip) => prev.has(clip.id));
      const next = new Set(prev);
      for (const clip of displayedCommunityClips) {
        if (allDisplayedSelected) next.delete(clip.id);
        else next.add(clip.id);
      }
      return next;
    });
  };

  const handleEditCommunityClipsBatch = (
    targets: ClipCandidate[],
    layoutOverridesMap?: Record<string, DetectedLayoutResult>
  ) => {
    if (targets.length === 0) return;
    setErrorMsg(null);
    setViewedCommunityClipIds((prev) => new Set([...prev, ...targets.map((target) => target.id)]));
    setDismissedCommunityClipIds((prev) => {
      const next = new Set(prev);
      for (const target of targets) next.delete(target.id);
      return next;
    });
    const chName = communityChannelInfo?.channelName
      ? `Clips de ${communityChannelInfo.channelName}`
      : 'Clips de Kick';
    extractCandidatesToSessions(
      targets,
      undefined,
      url.trim() || `https://kick.com/${communityChannelInfo?.channelSlug || ''}`,
      chName,
      layoutOverridesMap
    );
    setSelectedCommunityIds((prev) => {
      const next = new Set(prev);
      for (const t of targets) next.delete(t.id);
      return next;
    });
  };

  const handleGenerateFromLink = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (generatorMode === 'community-clips') {
      await fetchKickCommunityClips();
      return;
    }

    const trimmed = url.trim();
    if (!trimmed) {
      setErrorMsg('Pega un enlace de Kick, YouTube, Twitch o un video directo.');
      return;
    }

    setIsAnalyzingLink(true);
    setErrorMsg(null);

    try {
      const existingForLink = sessionsRef.current.filter(
        (s) => s.sourceUrl === trimmed && typeof s.sourceCandidate?.startTime === 'number'
      );
      const excludeRanges = existingForLink.map((s) => ({
        start: s.sourceCandidate!.startTime!,
        end: s.sourceCandidate!.startTime! + (s.sourceCandidate!.duration || s.duration || 32),
      }));

      const resolveResp = await apiFetch('/api/resolve-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: trimmed,
          youtubeCookies: youtubeCookies.trim() || undefined,
          excludeRanges,
          seed: Date.now(),
        }),
      });
      const parsedResolved = await safeParseJson<ResolveLinkResult>(resolveResp);
      const resolved = parsedResolved.data;
      if (!resolveResp.ok || !resolved || !resolved.ok) {
        if (parsedResolved.isHtml) setBackendUnavailable(true);
        if (resolved?.needsYouTubeCookies) setShowCookiesInput(true);
        throw new Error(
          formatApiErrorMessage(resolveResp, parsedResolved, 'No se pudo obtener el video desde este enlace')
        );
      }

      setResolvedInfo(resolved);
      const vodCandidates: ClipCandidate[] = [];
      const fallbackCandidates = [...(resolved.candidates || [])];

      // Always scan VOD / chat replay for genuinely NEW clips when VOD/live stream or YouTube live chat exists
      if (
        (resolved.vodStreamUrl && resolved.vodDuration) ||
        (resolved.vodChatContext?.platform === 'youtube' && resolved.vodDuration)
      ) {
        try {
          const targetStreamRef = resolved.vodStreamUrl || resolved.vodChatContext?.youtubeUrl || trimmed;
          const vodExclude = [
            ...excludeRanges,
            ...sessionsRef.current
              .filter(
                (s) =>
                  s.sourceCandidate?.streamUrl === targetStreamRef &&
                  typeof s.sourceCandidate?.startTime === 'number'
              )
              .map((s) => ({
                start: s.sourceCandidate!.startTime!,
                end: s.sourceCandidate!.startTime! + (s.sourceCandidate!.duration || s.duration || 32),
              })),
          ];

          const scanResp = await apiFetch('/api/scan-highlights', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              streamUrl: resolved.vodStreamUrl,
              sourceKind:
                resolved.platform === 'youtube'
                  ? 'youtube'
                  : resolved.platform === 'direct'
                    ? 'direct'
                    : 'kick-vod',
              duration: resolved.vodDuration,
              count: Math.max(4, clipCount + 1),
              clipLength: 32,
              thumbnailUrl: resolved.thumbnailUrl,
              sourceTitle: resolved.sourceTitle,
              excludeRanges: vodExclude,
              seed: Date.now(),
              criteria: selectionCriteria,
              vodChatContext: resolved.vodChatContext,
              youtubeCookies: youtubeCookies.trim() || undefined,
            }),
          });
          const scanParsed = await safeParseJson<{
            ok?: boolean;
            candidates?: ClipCandidate[];
          }>(scanResp);
          if (scanResp.ok && scanParsed.data?.ok && scanParsed.data.candidates?.length) {
            vodCandidates.push(...scanParsed.data.candidates);
          }
        } catch {
          // Non-fatal: still use fallbackCandidates resolved from the link
        }
      }

      // Put freshly scanned VOD clips FIRST, then unseen existing clips
      const combinedPool: ClipCandidate[] = [];
      const seenIds = new Set<string>();
      for (const c of [...vodCandidates, ...fallbackCandidates]) {
        if (seenIds.has(c.id)) continue;
        seenIds.add(c.id);
        combinedPool.push(c);
      }

      const freshOnly = combinedPool.filter(
        (c) => !isCandidateAlreadyGenerated(c, sessionsRef.current)
      );

      if (freshOnly.length === 0) {
        if (combinedPool.length > 0) {
          throw new Error(
            'Ya generaste todos los clips disponibles de este enlace. Prueba con otro VOD/video o elimina sesiones anteriores si deseas extraerlos de nuevo.'
          );
        }
        throw new Error('No se encontraron momentos o clips disponibles en este enlace.');
      }

      setDiscoveredCandidates(freshOnly);
      setSelectedMomentIds(new Set());
      const selected = freshOnly.slice(0, clipCount);
      extractCandidatesToSessions(
        selected,
        youtubeCookies.trim() || undefined,
        trimmed,
        resolved.sourceTitle
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Ocurrió un error procesando el link.');
    } finally {
      setIsAnalyzingLink(false);
    }
  };

  const handleExtractSingleCandidate = (
    cand: ClipCandidate,
    layoutOverridesMap?: Record<string, DetectedLayoutResult>
  ) => {
    setErrorMsg(null);
    extractCandidatesToSessions(
      [cand],
      youtubeCookies.trim() || undefined,
      url.trim() || undefined,
      resolvedInfo?.sourceTitle,
      layoutOverridesMap
    );
  };

  const toggleSelectMoment = (candId: string) => {
    setSelectedMomentIds((prev) => {
      const next = new Set(prev);
      if (next.has(candId)) next.delete(candId);
      else next.add(candId);
      return next;
    });
  };

  const handleSelectAllMoments = () => {
    if (discoveredCandidates.length === 0) return;
    setSelectedMomentIds((prev) => {
      if (prev.size === discoveredCandidates.length) return new Set();
      return new Set(discoveredCandidates.map((c) => c.id));
    });
  };

  const handleEditSelectedMoments = () => {
    const chosen = discoveredCandidates.filter((c) => selectedMomentIds.has(c.id));
    if (chosen.length === 0) return;
    setErrorMsg(null);
    extractCandidatesToSessions(
      chosen,
      youtubeCookies.trim() || undefined,
      url.trim() || undefined,
      resolvedInfo?.sourceTitle
    );
    setSelectedMomentIds(new Set());
  };

  const recoverSessionFromCandidate = async (
    sess: GeneratedClipSession,
    opts?: { quiet?: boolean }
  ) => {
    if (!sess.sourceCandidate) return;
    const quiet = Boolean(opts?.quiet);
    setRecoveringSessionIds((prev) => new Set(prev).add(sess.id));
    if (!quiet) {
      setErrorMsg(null);
    }
    try {
      const resp = await apiFetch('/api/extract-clip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          streamUrl: sess.sourceCandidate.streamUrl,
          sourceKind: sess.sourceCandidate.sourceKind,
          startTime: sess.sourceCandidate.startTime,
          duration: sess.sourceCandidate.duration,
          youtubeCookies: youtubeCookies.trim() || undefined,
          returnMeta: true,
        }),
      });
      const parsed = await safeParseJson<{
        ok?: boolean;
        serverClipId?: string;
        sizeBytes?: number;
        duration?: number;
        width?: number;
        height?: number;
        mediaUrl?: string;
        error?: string;
      }>(resp);
      if (!resp.ok || !parsed.data) {
        throw new Error(
          formatApiErrorMessage(resp, parsed, 'No se pudo volver a extraer este clip desde el origen')
        );
      }
      const meta = parsed.data;
      if (!meta.ok || !meta.serverClipId || !meta.mediaUrl) {
        throw new Error(meta.error || 'No se recibió un video válido al regenerar.');
      }
      const resolvedMediaUrl = apiUrl(meta.mediaUrl);
      const sessWatermark = sess.watermarkId
        ? watermarksRef.current.find((w) => w.id === sess.watermarkId) || null
        : null;
      const sessPageWatermark = sess.pageWatermarkId
        ? watermarksRef.current.find(
            (w) => w.id === sess.pageWatermarkId || w.kind === 'page'
          ) || null
        : null;
      const rebuilt = await buildSessionFromServerClip({
        serverClipId: meta.serverClipId,
        mediaUrl: resolvedMediaUrl,
        sizeBytes: meta.sizeBytes || 0,
        duration: meta.duration || sess.duration || 30,
        width: meta.width || sess.sourceWidth || 1280,
        height: meta.height || sess.sourceHeight || 720,
        title: sess.title,
        selectionReason: sess.selectionReason || sess.sourceCandidate?.reason,
        sourceTitle: resolvedInfo?.sourceTitle,
        thumbnailUrl: sess.thumbnailUrl,
        sourceUrl: sess.sourceUrl,
        sourceCandidate: sess.sourceCandidate,
        withSubtitles: autoSubtitlesRef.current,
        watermarkOverride: sessWatermark,
        pageWatermarkOverride: sessPageWatermark,
        layoutOverride: sess.layout,
      });

      // Preserve the original session id, cues, and uploads
      const rebuiltPreserved: GeneratedClipSession = {
        ...rebuilt,
        id: sess.id,
        createdAt: sess.createdAt,
        uploads: sess.uploads,
        youtubeVideoId: sess.youtubeVideoId,
        youtubeUploadUrl: sess.youtubeUploadUrl,
        subtitleCues: rebuilt.subtitleCues || sess.subtitleCues,
      };
      if (rebuiltPreserved.renderedUrl) {
        void persistRenderedInVault(
          rebuiltPreserved.id,
          rebuiltPreserved.renderedClipId,
          rebuiltPreserved.renderedUrl,
          rebuiltPreserved.renderedSizeBytes
        );
      }
      void persistRawInVault(
        rebuiltPreserved.id,
        rebuiltPreserved.serverClipId,
        rebuiltPreserved.mediaId,
        meta.mediaUrl,
        meta.sizeBytes
      );
      if (!quiet) {
        setFreshSessionIds((prev) => new Set(prev).add(rebuiltPreserved.id));
      }
      setSessions((prev) =>
        prev.map((item) => (item.id === sess.id ? rebuiltPreserved : item))
      );
      syncSessionToCloud(rebuiltPreserved);
      void fetchStorageStats();
    } catch (err) {
      if (!quiet) {
        setErrorMsg(err instanceof Error ? err.message : 'Error al regenerar el clip.');
      }
    } finally {
      setRecoveringSessionIds((prev) => {
        const next = new Set(prev);
        next.delete(sess.id);
        return next;
      });
    }
  };

  recoverSessionQueueRef.current = (sessionsToRecover: GeneratedClipSession[]) => {
    const queued = sessionsToRecover.filter(
      (s) => s.sourceCandidate && !autoRecoveryAttemptedRef.current.has(s.id)
    );
    if (queued.length === 0) return;
    queued.forEach((s) => autoRecoveryAttemptedRef.current.add(s.id));
    autoRecoveryQueueRef.current = autoRecoveryQueueRef.current.then(async () => {
      for (const s of queued) {
        if (deletedSessionIdsRef.current.has(s.id)) continue;
        await recoverSessionFromCandidate(s, { quiet: true });
      }
    });
  };

  const handleRegenerateSession = async (sess: GeneratedClipSession) => {
    await recoverSessionFromCandidate(sess, { quiet: false });
  };

  const handleStartEditTitle = (sess: GeneratedClipSession) => {
    setEditingTitleId(sess.id);
    setEditingTitleValue(sess.title);
  };

  const handleCancelEditTitle = () => {
    setEditingTitleId(null);
    setEditingTitleValue('');
  };

  const handleSaveEditedTitle = (sessId: string) => {
    const cleaned = editingTitleValue.replace(/\s+/g, ' ').trim();
    if (!cleaned) {
      handleCancelEditTitle();
      return;
    }
    const safeBase =
      cleaned
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32) || 'clip';

    const existingTarget = sessionsRef.current.find((s) => s.id === sessId);
    setSessions((prev) =>
      prev.map((s) => {
        if (s.id !== sessId) return s;
        const suffix = s.renderedOrientation || orientation;
        return {
          ...s,
          title: cleaned,
          renderedFileName: `${safeBase}-${suffix}.mp4`,
        };
      })
    );
    if (existingTarget) {
      const suffix = existingTarget.renderedOrientation || orientation;
      syncSessionToCloud({
        ...existingTarget,
        title: cleaned,
        renderedFileName: `${safeBase}-${suffix}.mp4`,
      });
    }
    setEditingTitleId(null);
    setEditingTitleValue('');
  };

  const handleUploadLocalVideo = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files);
    if (fileInputRef.current) fileInputRef.current.value = '';
    setErrorMsg(null);
    const useSubtitles = autoSubtitlesRef.current;
    let scrolled = false;

    const tasks: JobTask[] = list.map((file, idx) => ({
      id: `upload-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      title: file.name.replace(/\.[^/.]+$/, '') || 'Clip subido',
      run: async (onProgress) => {
        onProgress(`Preparando "${file.name}"...`);
        const prepared = await prepareCompatibleMedia(file, file.name, 'video', onProgress);
        const cleanName = prepared.name.replace(/\.[^/.]+$/, '') || 'Clip subido';
        const sess = await buildSessionFromBlob(
          prepared.blob,
          cleanName,
          undefined,
          useSubtitles,
          list.length > 1 ? `Renderizando (${idx + 1}/${list.length})` : undefined,
          onProgress
        );
        setFreshSessionIds((prev) => new Set(prev).add(sess.id));
        setSessions((prev) => [sess, ...prev]);
        syncSessionToCloud(sess);
        void fetchStorageStats();
        if (!scrolled) {
          scrolled = true;
          window.setTimeout(() => {
            resultadosRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 80);
        }
      },
    }));

    enqueueClipJobs(tasks);
  };

  const applyLayoutModeToSession = async (
    sessionId: string,
    mode:
      | { kind: 'auto' }
      | { kind: 'quadrant'; quadrant: CamQuadrant }
      | { kind: 'full-cam' }
      | { kind: 'game-only' }
      | { kind: 'dual-cam'; splitMode?: DualCamSplitMode }
      | { kind: 'swap-dual-cam' }
      | {
          kind: 'custom-layout';
          layout: DetectedLayoutResult;
          trim?: { start: number; duration: number };
        }
  ) => {
    const targetSession = sessionsRef.current.find((s) => s.id === sessionId);
    if (!targetSession) return;
    const item = mediaRegistryRef.current.get(targetSession.mediaId);
    if (!item) return;

    const applyAndRender = async (
      layout: DetectedLayoutResult,
      trim?: { start: number; duration: number }
    ) => {
      const trimStart = Math.max(0, trim?.start || 0);
      const trimmedDuration = Math.max(2, Math.min(
        targetSession.duration,
        trim?.duration ?? targetSession.duration
      ));
      const previousMediaTrim =
        targetSession.layersVertical.find((layer) => layer.kind === 'video' || layer.kind === 'camera')
          ?.trimStart || 0;
      const newV = buildAutoClipLayers(item, layout, 'vertical').map((layer) =>
        layer.kind === 'video' || layer.kind === 'camera'
          ? { ...layer, trimStart: previousMediaTrim }
          : layer
      );
      const newH = buildAutoClipLayers(item, layout, 'horizontal').map((layer) =>
        layer.kind === 'video' || layer.kind === 'camera'
          ? { ...layer, trimStart: previousMediaTrim }
          : layer
      );
      const existingSubsV = targetSession.layersVertical.filter((l) => l.kind === 'subtitle');
      const existingSubsH = targetSession.layersHorizontal.filter((l) => l.kind === 'subtitle');
      const existingWmV = targetSession.layersVertical.filter((l) => l.kind === 'image');
      const existingWmH = targetSession.layersHorizontal.filter((l) => l.kind === 'image');
      const layersVertical = trimLayersToRange(
        [...existingSubsV, ...existingWmV, ...newV],
        trimStart,
        trimmedDuration
      );
      const layersHorizontal = trimLayersToRange(
        [...existingSubsH, ...existingWmH, ...newH],
        trimStart,
        trimmedDuration
      );
      const sourceCandidate = targetSession.sourceCandidate
        ? {
            ...targetSession.sourceCandidate,
            startTime:
              (targetSession.sourceCandidate.startTime || 0) + trimStart,
            endTime:
              (targetSession.sourceCandidate.startTime || 0) + trimStart + trimmedDuration,
            duration: trimmedDuration,
          }
        : undefined;
      const updatedSession: GeneratedClipSession = {
        ...targetSession,
        layout,
        duration: trimmedDuration,
        layersVertical,
        layersHorizontal,
        subtitleCues: trimSubtitleCues(targetSession.subtitleCues, trimStart, trimmedDuration),
        sourceCandidate,
        isRendering: true,
        renderError: null,
      };

      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? updatedSession : s))
      );

      await renderSessionMp4(updatedSession, orientationRef.current, exportResolutionRef.current);
    };

    if (mode.kind === 'custom-layout') {
      await applyAndRender(mode.layout, mode.trim);
      return;
    }

    if (mode.kind === 'auto') {
      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId ? { ...s, isRendering: true, renderError: null } : s
        )
      );
      const detected = targetSession.serverClipId
        ? await detectLayoutFromServerClip(targetSession.serverClipId, geminiConfigured)
        : await detectOptimalClipLayout(item, geminiConfigured);
      await applyAndRender(detected);
      return;
    }

    if (mode.kind === 'full-cam') {
      await applyAndRender({
        layoutType: 'full-cam',
        gameFocus: { x: 50, y: 50 },
        engine: 'local-cv',
        reason: 'Modo cámara completa',
      });
      return;
    }

    if (mode.kind === 'game-only') {
      await applyAndRender({
        layoutType: 'game-only',
        gameFocus: { x: 50, y: 50 },
        engine: 'local-cv',
        reason: 'Modo solo videojuego',
      });
      return;
    }

    if (mode.kind === 'dual-cam') {
      const dualPreset = getDualCamPresetBoxes(mode.splitMode || 'side-by-side');
      await applyAndRender({
        layoutType: 'dual-cam',
        cameraBox: dualPreset.primary,
        secondaryCameraBox: dualPreset.secondary,
        gameFocus: { x: 50, y: 50 },
        engine: 'local-cv',
        reason: dualPreset.reason,
      });
      return;
    }

    if (mode.kind === 'swap-dual-cam') {
      const defaults = getDualCamPresetBoxes('side-by-side');
      const curTop = targetSession.layout.cameraBox || defaults.primary;
      const curBot = targetSession.layout.secondaryCameraBox || defaults.secondary;
      await applyAndRender({
        layoutType: 'dual-cam',
        cameraBox: curBot,
        secondaryCameraBox: curTop,
        gameFocus: targetSession.layout.gameFocus || { x: 50, y: 50 },
        engine: targetSession.layout.engine || 'local-cv',
        reason: '2 personas (orden invertido arriba/abajo)',
      });
      return;
    }

    const quadLabels: Record<CamQuadrant, string> = {
      'top-left': 'arriba a la izquierda',
      'top-right': 'arriba a la derecha',
      'bottom-left': 'abajo a la izquierda',
      'bottom-right': 'abajo a la derecha',
    };
    await applyAndRender({
      layoutType: 'cam-corner',
      quadrant: mode.quadrant,
      cameraBox: getPresetBoxForQuadrant(mode.quadrant),
      gameFocus: { x: 50, y: 55 },
      engine: 'local-cv',
      reason: `Cámara ubicada ${quadLabels[mode.quadrant]}`,
    });
  };

  const handleRemoveSession = (id: string) => {
    deletedSessionIdsRef.current.add(id);
    setSelectedSessionIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    const ctrl = sessionAbortMapRef.current.get(id);
    if (ctrl) {
      ctrl.abort();
      sessionAbortMapRef.current.delete(id);
    }

    const removedTarget = sessionsRef.current.find((s) => s.id === id);
    const remaining = sessionsRef.current.filter((s) => s.id !== id);
    const remainingMediaIds = new Set<string>();
    for (const s of remaining) {
      if (s.renderedClipId) remainingMediaIds.add(s.renderedClipId);
      if (s.serverClipId) remainingMediaIds.add(s.serverClipId);
    }

    const mediaIdsToDelete: string[] = [];
    if (removedTarget?.renderedClipId && !remainingMediaIds.has(removedTarget.renderedClipId)) {
      mediaIdsToDelete.push(removedTarget.renderedClipId);
    }
    if (removedTarget?.serverClipId && !remainingMediaIds.has(removedTarget.serverClipId)) {
      mediaIdsToDelete.push(removedTarget.serverClipId);
    }

    setSessions((prev) => {
      const target = prev.find((s) => s.id === id);
      if (target) {
        const media = mediaRegistryRef.current.get(target.mediaId);
        if (media?.objectUrl?.startsWith('blob:')) URL.revokeObjectURL(media.objectUrl);
        mediaRegistryRef.current.delete(target.mediaId);
        if (target.renderedUrl?.startsWith('blob:')) {
          URL.revokeObjectURL(target.renderedUrl);
          renderedUrlsRef.current.delete(target.renderedUrl);
        }
      }
      return prev.filter((s) => s.id !== id);
    });

    void deleteVaultClipsForSession({
      sessionId: id,
      renderedClipId: removedTarget?.renderedClipId,
      serverClipId: removedTarget?.serverClipId,
      mediaId: removedTarget?.mediaId,
    }).then(() => refreshVaultStats());

    if (mediaIdsToDelete.length > 0) {
      void apiFetch('/api/media/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clipIds: mediaIdsToDelete }),
      })
        .catch(() => {})
        .finally(() => {
          void fetchStorageStats();
        });
    } else {
      void fetchStorageStats();
    }

    if (authUserRef.current && profileBootstrappedUidRef.current === authUserRef.current.uid) {
      void deleteUserClip(authUserRef.current.uid, id).catch(() => {});
    }
  };

  const handleDownloadSession = async (
    sess: GeneratedClipSession,
    idx: number,
    useRawFallback = false
  ) => {
    const targetUrl = useRawFallback ? sess.rawMediaUrl : sess.renderedUrl;
    if (!targetUrl) return;
    const sizeBytes = useRawFallback ? sess.rawSizeBytes : sess.renderedSizeBytes;
    const safeBase =
      sess.title.replace(/[^\p{L}\p{N}\s_-]+/gu, '').trim().slice(0, 38) || `clip-${idx + 1}`;
    const fileName = useRawFallback
      ? `${safeBase}.mp4`
      : sess.renderedFileName || `${safeBase}-${sess.renderedOrientation || orientation}.mp4`;

    setDownloadingMap((prev) => ({ ...prev, [sess.id]: 1 }));
    try {
      await downloadMediaChunked(targetUrl, sizeBytes, fileName, (pct) => {
        setDownloadingMap((prev) => ({ ...prev, [sess.id]: pct }));
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo descargar el archivo MP4.');
    } finally {
      setDownloadingMap((prev) => {
        const copy = { ...prev };
        delete copy[sess.id];
        return copy;
      });
    }
  };

  const handleClearSavedSessions = () => {
    const idsToDelete = sessionsRef.current.map((s) => s.id);
    idsToDelete.forEach((id) => deletedSessionIdsRef.current.add(id));
    setSelectedSessionIds(new Set());
    const mediaIdsToDelete: string[] = [];
    for (const s of sessionsRef.current) {
      if (s.renderedClipId) mediaIdsToDelete.push(s.renderedClipId);
      if (s.serverClipId) mediaIdsToDelete.push(s.serverClipId);
    }

    batchRerenderAbortRef.current?.abort();
    sessionAbortMapRef.current.forEach((ctrl) => ctrl.abort());
    sessionAbortMapRef.current.clear();

    sessionsRef.current.forEach((target) => {
      const media = mediaRegistryRef.current.get(target.mediaId);
      if (media?.objectUrl?.startsWith('blob:')) URL.revokeObjectURL(media.objectUrl);
      mediaRegistryRef.current.delete(target.mediaId);
      if (target.renderedUrl?.startsWith('blob:')) {
        URL.revokeObjectURL(target.renderedUrl);
        renderedUrlsRef.current.delete(target.renderedUrl);
      }
    });
    setFreshSessionIds(new Set());
    setSessions([]);
    try {
      window.localStorage.removeItem(getSessionsStorageKey(authUser?.uid || null));
    } catch {
      // ignore
    }
    void clearVaultClips().then(() => refreshVaultStats());

    if (mediaIdsToDelete.length > 0) {
      void apiFetch('/api/media/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clipIds: mediaIdsToDelete }),
      })
        .catch(() => {})
        .finally(() => {
          void fetchStorageStats();
        });
    } else {
      void fetchStorageStats();
    }
    if (
      idsToDelete.length > 0 &&
      authUserRef.current &&
      profileBootstrappedUidRef.current === authUserRef.current.uid
    ) {
      void clearAllUserClips(authUserRef.current.uid, idsToDelete).catch(() => {});
    }
  };

  const handleDownloadAllReady = async () => {
    const ready = sessions.filter(
      (s) => s.renderedUrl && !s.isRendering && s.mediaAvailable !== false
    );
    for (let i = 0; i < ready.length; i++) {
      await handleDownloadSession(ready[i], i, false);
    }
  };

  const toggleSelectSession = (sessionId: string) => {
    setSelectedSessionIds((prev) => {
      const next = new Set(prev);
      if (next.has(sessionId)) next.delete(sessionId);
      else next.add(sessionId);
      return next;
    });
  };

  const handleSelectAllSessions = () => {
    if (sessions.length === 0) return;
    setSelectedSessionIds((prev) => {
      if (prev.size === sessions.length) return new Set();
      return new Set(sessions.map((s) => s.id));
    });
  };

  const handleBatchDeleteSelected = () => {
    const ids = Array.from(selectedSessionIds);
    if (ids.length === 0) return;
    ids.forEach((id) => handleRemoveSession(id));
    setSelectedSessionIds(new Set());
  };

  const handleBatchDownloadSelected = async () => {
    const chosen = sessions.filter(
      (s) =>
        selectedSessionIds.has(s.id) &&
        s.renderedUrl &&
        !s.isRendering &&
        s.mediaAvailable !== false
    );
    for (let i = 0; i < chosen.length; i++) {
      await handleDownloadSession(chosen[i], i, false);
    }
  };

  const handleBatchApplyToSelectedSessions = async (
    action:
      | { type: 'creator-watermark'; watermarkId: string }
      | { type: 'page-watermark'; active: boolean }
      | { type: 'orientation'; targetOrientation: AspectOrientation }
      | {
          type: 'layout-preset';
          preset:
            | 'top-left'
            | 'top-right'
            | 'bottom-left'
            | 'bottom-right'
            | 'dual-cam'
            | 'game-only'
            | 'full-cam';
        }
  ) => {
    const targets = sessionsRef.current.filter(
      (s) => selectedSessionIds.has(s.id) && !s.isRendering && s.mediaAvailable !== false
    );
    if (targets.length === 0) return;

    setBatchApplyingSessions(true);
    try {
      const configuredPageWm =
        watermarksRef.current.find((w) => w.kind === 'page' || w.id === PAGE_WATERMARK_ID) || null;
      const tasks: Array<() => Promise<void>> = [];

      for (const targetSession of targets) {
        if (action.type === 'orientation') {
          tasks.push(async () => {
            await renderSessionMp4(
              targetSession,
              action.targetOrientation,
              exportResolutionRef.current
            );
          });
          continue;
        }

        if (action.type === 'layout-preset') {
          tasks.push(async () => {
            if (action.preset === 'dual-cam') {
              await applyLayoutModeToSession(targetSession.id, {
                kind: 'dual-cam',
                splitMode: 'side-by-side',
              });
            } else if (action.preset === 'game-only') {
              await applyLayoutModeToSession(targetSession.id, { kind: 'game-only' });
            } else if (action.preset === 'full-cam') {
              await applyLayoutModeToSession(targetSession.id, { kind: 'full-cam' });
            } else {
              await applyLayoutModeToSession(targetSession.id, {
                kind: 'quadrant',
                quadrant: action.preset,
              });
            }
          });
          continue;
        }

        const creatorWm =
          action.type === 'creator-watermark'
            ? action.watermarkId
              ? watermarksRef.current.find(
                  (w) =>
                    w.id === action.watermarkId && w.kind !== 'page' && w.id !== PAGE_WATERMARK_ID
                ) || null
              : null
            : targetSession.watermarkId
              ? watermarksRef.current.find((w) => w.id === targetSession.watermarkId) || null
              : null;

        const pageWm =
          action.type === 'page-watermark'
            ? action.active
              ? configuredPageWm
              : null
            : targetSession.pageWatermarkId
              ? watermarksRef.current.find(
                  (w) => w.id === targetSession.pageWatermarkId || w.kind === 'page'
                ) || null
              : null;

        if (action.type === 'page-watermark' && action.active && !pageWm) {
          continue;
        }

        const updatedVertical = insertWatermarksIntoLayers(
          targetSession.layersVertical,
          buildCombinedWatermarkLayers(creatorWm, pageWm, 'vertical', targetSession.duration)
        );
        const updatedHorizontal = insertWatermarksIntoLayers(
          targetSession.layersHorizontal,
          buildCombinedWatermarkLayers(creatorWm, pageWm, 'horizontal', targetSession.duration)
        );

        const nextSession: GeneratedClipSession = {
          ...targetSession,
          layersVertical: updatedVertical,
          layersHorizontal: updatedHorizontal,
          watermarkId: creatorWm?.id,
          watermarkCreatorName: creatorWm?.creatorName,
          pageWatermarkId: pageWm?.id,
          pageWatermarkName: pageWm?.creatorName,
          isRendering: true,
          renderError: null,
        };
        setSessions((prev) => prev.map((s) => (s.id === targetSession.id ? nextSession : s)));
        syncSessionToCloud(nextSession);
        tasks.push(async () => {
          await renderSessionMp4(
            nextSession,
            nextSession.renderedOrientation || orientationRef.current,
            exportResolutionRef.current
          );
        });
      }

      // Execute up to 2 concurrent renders at a time so server FFmpeg stays responsive
      const pool: Promise<void>[] = [];
      for (const task of tasks) {
        const p = task().finally(() => {
          const i = pool.indexOf(p);
          if (i >= 0) pool.splice(i, 1);
        });
        pool.push(p);
        if (pool.length >= 2) {
          await Promise.race(pool);
        }
      }
      await Promise.allSettled(pool);
    } finally {
      setBatchApplyingSessions(false);
    }
  };

  const handleCopyRedirectUri = async (key: string, value: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedCallback(key);
      window.setTimeout(() => setCopiedCallback(null), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleAppendPresetTag = (tag: string) => {
    const existing = normalizeHashtagsList(customHashtags);
    const cleanTag = `#${tag.replace(/^#+/, '')}`;
    if (existing.some((t) => t.toLowerCase() === cleanTag.toLowerCase())) return;
    setCustomHashtags([...existing, cleanTag].join(' '));
  };

  const persistLinkedAccountsToProfile = useCallback(
    async (
      targetUser: User | null,
      overrides: {
        linkedYouTube?: YouTubeChannelInfo | null;
        linkedTikTok?: TikTokAccountInfo | null;
        linkedFacebook?: SavedFacebookMeta | null;
      }
    ) => {
      if (!targetUser || !targetUser.emailVerified) return;
      setProfileSyncStatus('syncing');
      try {
        await saveUserProfile(targetUser, {
          orientation: orientationRef.current,
          exportResolution: exportResolutionRef.current,
          clipCount: clipCountRef.current,
          autoSubtitles: autoSubtitlesRef.current,
          selectionCriteria: selectionCriteriaRef.current,
          customHashtags: customHashtagsRef.current,
          ...overrides,
        });
        setProfileSyncStatus('synced');
      } catch {
        setProfileSyncStatus('synced');
      }
    },
    []
  );

  // Safeguard: auto-persist any live connected social network if connected before or during profile bootstrap
  useEffect(() => {
    if (!authUser || !authUser.emailVerified) return;
    if (profileBootstrappedUid !== authUser.uid) return;

    const overrides: {
      linkedYouTube?: YouTubeChannelInfo | null;
      linkedTikTok?: TikTokAccountInfo | null;
      linkedFacebook?: SavedFacebookMeta | null;
    } = {};

    if (
      ytChannel &&
      (ytChannel.id !== savedYouTubeMeta?.id || ytChannel.title !== savedYouTubeMeta?.title)
    ) {
      overrides.linkedYouTube = ytChannel;
      setSavedYouTubeMeta(ytChannel);
    }

    if (ENABLE_TIKTOK_AND_FACEBOOK) {
      if (
        tiktokAccount &&
        (tiktokAccount.openId !== savedTikTokMeta?.openId ||
          tiktokAccount.displayName !== savedTikTokMeta?.displayName)
      ) {
        overrides.linkedTikTok = tiktokAccount;
        setSavedTikTokMeta(tiktokAccount);
      }

      if (fbAccount) {
        const liveFbMeta = buildCurrentFbMeta(fbAccount, selectedFbPageId, null);
        if (
          liveFbMeta &&
          (liveFbMeta.id !== savedFacebookMeta?.id ||
            liveFbMeta.selectedPageId !== savedFacebookMeta?.selectedPageId ||
            liveFbMeta.selectedPageName !== savedFacebookMeta?.selectedPageName)
        ) {
          overrides.linkedFacebook = liveFbMeta;
          setSavedFacebookMeta(liveFbMeta);
        }
      }
    }

    if (Object.keys(overrides).length > 0) {
      void persistLinkedAccountsToProfile(authUser, overrides);
    }
  }, [
    authUser,
    profileBootstrappedUid,
    ytChannel,
    tiktokAccount,
    fbAccount,
    selectedFbPageId,
    savedYouTubeMeta,
    savedTikTokMeta,
    savedFacebookMeta,
    buildCurrentFbMeta,
    persistLinkedAccountsToProfile,
  ]);

  const handleSelectWatermarkFile = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    setWmError(null);
    try {
      const normalized = await normalizeWatermarkImageFile(file);
      setWmPreviewFile({
        dataUrl: normalized.dataUrl,
        width: normalized.width,
        height: normalized.height,
        fileName: file.name,
      });
      if (!wmCreatorNameInput.trim()) {
        const guessedName = file.name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ').trim();
        if (guessedName) setWmCreatorNameInput(guessedName.slice(0, 60));
      }
    } catch (err) {
      setWmError(err instanceof Error ? err.message : 'No se pudo cargar la imagen.');
    } finally {
      if (wmFileInputRef.current) wmFileInputRef.current.value = '';
    }
  };

  const handleSaveCreatorWatermark = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const creatorName = wmCreatorNameInput.trim();
    if (!creatorName) {
      setWmError('Escribe el nombre del creador para identificar esta marca de agua.');
      return;
    }
    if (!wmPreviewFile) {
      setWmError('Sube la imagen PNG/WEBP/JPG de la marca de agua.');
      return;
    }

    const parsedScale = Number(wmScaleInput.replace(',', '.'));
    const parsedPosY = Number(wmPosYInput.replace(',', '.'));
    const scalePercent = Number.isFinite(parsedScale)
      ? Math.max(5, Math.min(200, parsedScale))
      : DEFAULT_WATERMARK_SCALE_PERCENT;
    const posY = Number.isFinite(parsedPosY)
      ? Math.max(0, Math.min(1920, parsedPosY))
      : DEFAULT_WATERMARK_POS_Y;

    setWmSaving(true);
    setWmError(null);
    try {
      const wmId = `wm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const newWm: CreatorWatermark = {
        id: wmId,
        creatorName: creatorName.slice(0, 120),
        imageDataUrl: wmPreviewFile.dataUrl,
        naturalWidth: wmPreviewFile.width,
        naturalHeight: wmPreviewFile.height,
        scalePercent,
        posY,
        createdAt: Date.now(),
      };

      await apiFetch('/api/watermarks/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: newWm.id, imageDataUrl: newWm.imageDataUrl }),
      }).catch(() => {});

      setWatermarks((prev) => [newWm, ...prev]);
      setSelectedWatermarkId(newWm.id);

      if (authUserRef.current && profileBootstrappedUidRef.current === authUserRef.current.uid) {
        await upsertUserWatermark(authUserRef.current.uid, newWm);
      }

      setWmCreatorNameInput('');
      setWmPreviewFile(null);
      setWmScaleInput(String(DEFAULT_WATERMARK_SCALE_PERCENT));
      setWmPosYInput('1411,0');
      void fetchStorageStats();
    } catch (err) {
      setWmError(
        err instanceof Error ? err.message : 'No se pudo guardar la marca de agua.'
      );
    } finally {
      setWmSaving(false);
    }
  };

  const handleSelectPageWatermarkFile = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    setPageWmError(null);
    try {
      const normalized = await normalizeWatermarkImageFile(file);
      const existingPage = watermarksRef.current.find(
        (w) => w.kind === 'page' || w.id === PAGE_WATERMARK_ID
      );
      if (existingPage) {
        setPageWmSaving(true);
        const updatedPage: CreatorWatermark = {
          ...existingPage,
          imageDataUrl: normalized.dataUrl,
          naturalWidth: normalized.width,
          naturalHeight: normalized.height,
          kind: 'page',
          isActive: existingPage.isActive !== false,
        };
        await apiFetch('/api/watermarks/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: updatedPage.id, imageDataUrl: updatedPage.imageDataUrl }),
        }).catch(() => {});

        setWatermarks((prev) => prev.map((w) => (w.id === updatedPage.id ? updatedPage : w)));
        if (authUserRef.current && profileBootstrappedUidRef.current === authUserRef.current.uid) {
          await upsertUserWatermark(authUserRef.current.uid, updatedPage);
        }

        const affected = sessionsRef.current.filter((s) => s.pageWatermarkId === updatedPage.id);
        const toRerender: GeneratedClipSession[] = [];
        if (affected.length > 0) {
          const updatedMap = new Map<string, GeneratedClipSession>();
          for (const sess of affected) {
            const creatorWm = sess.watermarkId
              ? watermarksRef.current.find((w) => w.id === sess.watermarkId) || null
              : null;
            const updatedVertical = insertWatermarksIntoLayers(
              sess.layersVertical,
              buildCombinedWatermarkLayers(creatorWm, updatedPage, 'vertical', sess.duration)
            );
            const updatedHorizontal = insertWatermarksIntoLayers(
              sess.layersHorizontal,
              buildCombinedWatermarkLayers(creatorWm, updatedPage, 'horizontal', sess.duration)
            );
            const canRerender = sess.mediaAvailable !== false && !sess.isRendering;
            const nextSess: GeneratedClipSession = {
              ...sess,
              layersVertical: updatedVertical,
              layersHorizontal: updatedHorizontal,
              pageWatermarkName: updatedPage.creatorName,
              isRendering: canRerender ? true : sess.isRendering,
              renderError: canRerender ? null : sess.renderError,
            };
            updatedMap.set(sess.id, nextSess);
            syncSessionToCloud(nextSess);
            if (canRerender) toRerender.push(nextSess);
          }
          setSessions((prev) => prev.map((s) => updatedMap.get(s.id) || s));
          if (toRerender.length > 0) {
            void (async () => {
              for (const target of toRerender) {
                await renderSessionMp4(
                  target,
                  orientationRef.current,
                  exportResolutionRef.current
                );
              }
            })();
          }
        }
        void fetchStorageStats();
      } else {
        setPageWmPreviewFile({
          dataUrl: normalized.dataUrl,
          width: normalized.width,
          height: normalized.height,
          fileName: file.name,
        });
      }
    } catch (err) {
      setPageWmError(err instanceof Error ? err.message : 'No se pudo cargar la imagen.');
    } finally {
      setPageWmSaving(false);
      if (pageWmFileInputRef.current) pageWmFileInputRef.current.value = '';
    }
  };

  const handleSavePageWatermark = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!pageWmPreviewFile) {
      setPageWmError('Sube la imagen PNG/WEBP/JPG de tu página de clips.');
      return;
    }

    const parsedScale = Number(pageWmScaleInput.replace(',', '.'));
    const parsedPosY = Number(pageWmPosYInput.replace(',', '.'));
    if (!Number.isFinite(parsedScale) || parsedScale < 5 || parsedScale > 200) {
      setPageWmError('La escala debe estar entre 5% y 200%.');
      return;
    }
    if (!Number.isFinite(parsedPosY) || parsedPosY < 0 || parsedPosY > 1920) {
      setPageWmError('La posición Y debe estar entre 0 y 1920.');
      return;
    }

    const scalePercent = Number(parsedScale.toFixed(2));
    const posY = Number(parsedPosY.toFixed(1));
    const cleanName = pageWmNameInput.trim().slice(0, 120) || DEFAULT_PAGE_WATERMARK_NAME;

    setPageWmSaving(true);
    setPageWmError(null);
    try {
      deletedWatermarkIdsRef.current.delete(PAGE_WATERMARK_ID);
      const newPageWm: CreatorWatermark = {
        id: PAGE_WATERMARK_ID,
        creatorName: cleanName,
        imageDataUrl: pageWmPreviewFile.dataUrl,
        naturalWidth: pageWmPreviewFile.width,
        naturalHeight: pageWmPreviewFile.height,
        scalePercent,
        posY,
        kind: 'page',
        isActive: true,
        createdAt: Date.now(),
      };

      await apiFetch('/api/watermarks/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: newPageWm.id, imageDataUrl: newPageWm.imageDataUrl }),
      }).catch(() => {});

      setWatermarks((prev) => [
        newPageWm,
        ...prev.filter((w) => w.id !== PAGE_WATERMARK_ID && w.kind !== 'page'),
      ]);

      if (authUserRef.current && profileBootstrappedUidRef.current === authUserRef.current.uid) {
        await upsertUserWatermark(authUserRef.current.uid, newPageWm);
      }

      setPageWmPreviewFile(null);
      void fetchStorageStats();
    } catch (err) {
      setPageWmError(
        err instanceof Error ? err.message : 'No se pudo guardar la marca de agua de tu página.'
      );
    } finally {
      setPageWmSaving(false);
    }
  };

  const handleTogglePageWatermarkActive = async () => {
    const existingPage = watermarksRef.current.find(
      (w) => w.kind === 'page' || w.id === PAGE_WATERMARK_ID
    );
    if (!existingPage) return;
    const nextActive = existingPage.isActive === false;
    const updatedPage: CreatorWatermark = {
      ...existingPage,
      kind: 'page',
      isActive: nextActive,
    };
    setWatermarks((prev) => prev.map((w) => (w.id === existingPage.id ? updatedPage : w)));
    if (authUserRef.current && profileBootstrappedUidRef.current === authUserRef.current.uid) {
      await upsertUserWatermark(authUserRef.current.uid, updatedPage).catch(() => {});
    }
  };

  const handleDeleteCreatorWatermark = (wmId: string) => {
    deletedWatermarkIdsRef.current.add(wmId);
    if (editingWatermarkId === wmId) {
      setEditingWatermarkId(null);
      setEditWmError(null);
    }
    setWatermarks((prev) => prev.filter((w) => w.id !== wmId));
    if (selectedWatermarkIdRef.current === wmId) {
      setSelectedWatermarkId('');
    }
    void apiFetch('/api/watermarks/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: wmId }),
    })
      .catch(() => {})
      .finally(() => {
        void fetchStorageStats();
      });
    if (authUserRef.current && profileBootstrappedUidRef.current === authUserRef.current.uid) {
      void deleteUserWatermark(authUserRef.current.uid, wmId).catch(() => {});
    }
  };

  const handleStartEditWatermark = (wm: CreatorWatermark) => {
    setEditingWatermarkId(wm.id);
    setEditWmCreatorNameInput(wm.creatorName);
    setEditWmScaleInput(String(wm.scalePercent).replace('.', ','));
    setEditWmPosXInput(String(wm.posX ?? DEFAULT_WATERMARK_POS_X).replace('.', ','));
    setEditWmPosYInput(
      Number.isInteger(wm.posY) ? `${wm.posY},0` : String(wm.posY).replace('.', ',')
    );
    setEditWmError(null);
  };

  const handleCancelEditWatermark = () => {
    setEditingWatermarkId(null);
    setEditWmError(null);
  };

  const handleSaveEditedWatermark = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!editingWatermarkId) return;
    const existing = watermarksRef.current.find((w) => w.id === editingWatermarkId);
    if (!existing) {
      setEditingWatermarkId(null);
      return;
    }

    const parsedScale = Number(editWmScaleInput.trim().replace(',', '.'));
    const parsedPosX = Number(editWmPosXInput.trim().replace(',', '.'));
    const parsedPosY = Number(editWmPosYInput.trim().replace(',', '.'));
    if (!Number.isFinite(parsedScale) || parsedScale < 5 || parsedScale > 200) {
      setEditWmError('La escala debe estar entre 5% y 200%.');
      return;
    }
    if (!Number.isFinite(parsedPosY) || parsedPosY < 0 || parsedPosY > 1920) {
      setEditWmError('La posición Y debe estar entre 0 y 1920.');
      return;
    }
    if (!Number.isFinite(parsedPosX) || parsedPosX < 0 || parsedPosX > 100) {
      setEditWmError('La posición X debe estar entre 0% y 100%.');
      return;
    }

    const cleanCreator = editWmCreatorNameInput.trim().slice(0, 120) || existing.creatorName;
    const scalePercent = Number(parsedScale.toFixed(2));
    const posX = Number(parsedPosX.toFixed(2));
    const posY = Number(parsedPosY.toFixed(1));
    const isPageWm = existing.kind === 'page' || existing.id === PAGE_WATERMARK_ID;
    const updatedWm: CreatorWatermark = {
      ...existing,
      creatorName: cleanCreator,
      scalePercent,
      posX,
      posY,
      kind: isPageWm ? 'page' : 'creator',
      isActive: existing.isActive !== false,
    };

    setEditWmSaving(true);
    setEditWmError(null);
    try {
      void apiFetch('/api/watermarks/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: updatedWm.id, imageDataUrl: updatedWm.imageDataUrl }),
      }).catch(() => {});

      setWatermarks((prev) => prev.map((w) => (w.id === updatedWm.id ? updatedWm : w)));

      if (authUserRef.current && profileBootstrappedUidRef.current === authUserRef.current.uid) {
        await upsertUserWatermark(authUserRef.current.uid, updatedWm);
      }

      // Refresh any existing clip sessions currently using this watermark (creator OR page)
      const affected = sessionsRef.current.filter(
        (s) => s.watermarkId === updatedWm.id || s.pageWatermarkId === updatedWm.id
      );
      const toRerender: GeneratedClipSession[] = [];
      if (affected.length > 0) {
        const updatedSessionsMap = new Map<string, GeneratedClipSession>();
        for (const sess of affected) {
          const creatorWm =
            sess.watermarkId === updatedWm.id
              ? updatedWm
              : sess.watermarkId
                ? watermarksRef.current.find((w) => w.id === sess.watermarkId) || null
                : null;
          const pageWm =
            sess.pageWatermarkId === updatedWm.id
              ? updatedWm
              : sess.pageWatermarkId
                ? watermarksRef.current.find(
                    (w) => w.id === sess.pageWatermarkId || w.kind === 'page'
                  ) || null
                : null;
          const updatedVertical = insertWatermarksIntoLayers(
            sess.layersVertical,
            buildCombinedWatermarkLayers(creatorWm, pageWm, 'vertical', sess.duration)
          );
          const updatedHorizontal = insertWatermarksIntoLayers(
            sess.layersHorizontal,
            buildCombinedWatermarkLayers(creatorWm, pageWm, 'horizontal', sess.duration)
          );
          const canRerender = sess.mediaAvailable !== false && !sess.isRendering;
          const nextSess: GeneratedClipSession = {
            ...sess,
            layersVertical: updatedVertical,
            layersHorizontal: updatedHorizontal,
            watermarkCreatorName: creatorWm?.creatorName ?? sess.watermarkCreatorName,
            pageWatermarkName: pageWm?.creatorName ?? sess.pageWatermarkName,
            isRendering: canRerender ? true : sess.isRendering,
            renderError: canRerender ? null : sess.renderError,
          };
          updatedSessionsMap.set(sess.id, nextSess);
          syncSessionToCloud(nextSess);
          if (canRerender) toRerender.push(nextSess);
        }

        setSessions((prev) => prev.map((s) => updatedSessionsMap.get(s.id) || s));
      }

      setEditingWatermarkId(null);

      // Re-render affected active clips sequentially without blocking the UI
      if (toRerender.length > 0) {
        void (async () => {
          for (const target of toRerender) {
            await renderSessionMp4(
              target,
              orientationRef.current,
              exportResolutionRef.current
            );
          }
        })();
      }
    } catch (err) {
      setEditWmError(
        err instanceof Error ? err.message : 'No se pudo actualizar la marca de agua.'
      );
    } finally {
      setEditWmSaving(false);
    }
  };

  const handleApplyWatermarkToSession = async (sessionId: string, wmId: string) => {
    const targetSession = sessionsRef.current.find((s) => s.id === sessionId);
    if (!targetSession || targetSession.isRendering) return;
    const wm = wmId
      ? watermarksRef.current.find(
          (w) => w.id === wmId && w.kind !== 'page' && w.id !== PAGE_WATERMARK_ID
        ) || null
      : null;
    const pageWm = targetSession.pageWatermarkId
      ? watermarksRef.current.find(
          (w) => w.id === targetSession.pageWatermarkId || w.kind === 'page'
        ) || null
      : null;

    const updatedVertical = insertWatermarksIntoLayers(
      targetSession.layersVertical,
      buildCombinedWatermarkLayers(wm, pageWm, 'vertical', targetSession.duration)
    );
    const updatedHorizontal = insertWatermarksIntoLayers(
      targetSession.layersHorizontal,
      buildCombinedWatermarkLayers(wm, pageWm, 'horizontal', targetSession.duration)
    );

    const updatedSession: GeneratedClipSession = {
      ...targetSession,
      layersVertical: updatedVertical,
      layersHorizontal: updatedHorizontal,
      watermarkId: wm?.id,
      watermarkCreatorName: wm?.creatorName,
      isRendering: true,
      renderError: null,
    };
    setSessions((prev) => prev.map((s) => (s.id === sessionId ? updatedSession : s)));
    syncSessionToCloud(updatedSession);
    await renderSessionMp4(updatedSession, orientation, exportResolution);
  };

  const handleToggleSessionPageWatermark = async (sessionId: string) => {
    const targetSession = sessionsRef.current.find((s) => s.id === sessionId);
    if (!targetSession || targetSession.isRendering) return;
    const creatorWm = targetSession.watermarkId
      ? watermarksRef.current.find((w) => w.id === targetSession.watermarkId) || null
      : null;
    const configuredPageWm =
      watermarksRef.current.find((w) => w.kind === 'page' || w.id === PAGE_WATERMARK_ID) || null;
    const nextPageWm = targetSession.pageWatermarkId ? null : configuredPageWm;
    if (!targetSession.pageWatermarkId && !nextPageWm) return;

    const updatedVertical = insertWatermarksIntoLayers(
      targetSession.layersVertical,
      buildCombinedWatermarkLayers(creatorWm, nextPageWm, 'vertical', targetSession.duration)
    );
    const updatedHorizontal = insertWatermarksIntoLayers(
      targetSession.layersHorizontal,
      buildCombinedWatermarkLayers(creatorWm, nextPageWm, 'horizontal', targetSession.duration)
    );

    const updatedSession: GeneratedClipSession = {
      ...targetSession,
      layersVertical: updatedVertical,
      layersHorizontal: updatedHorizontal,
      pageWatermarkId: nextPageWm?.id,
      pageWatermarkName: nextPageWm?.creatorName,
      isRendering: true,
      renderError: null,
    };
    setSessions((prev) => prev.map((s) => (s.id === sessionId ? updatedSession : s)));
    syncSessionToCloud(updatedSession);
    await renderSessionMp4(updatedSession, orientation, exportResolution);
  };

  const handleSignInProfile = async () => {
    setProfileSigningIn(true);
    setErrorMsg(null);
    try {
      await signInUserProfile();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'No se pudo iniciar sesión con tu cuenta de Google.'
      );
    } finally {
      setProfileSigningIn(false);
    }
  };

  const handleSignOutProfile = async () => {
    try {
      await disconnectYouTubeChannel();
    } catch {
      // ignore
    }
    try {
      await disconnectSocialPlatform('tiktok');
    } catch {
      // ignore
    }
    try {
      await disconnectSocialPlatform('facebook');
    } catch {
      // ignore
    }
    setYtToken(null);
    setYtChannel(null);
    setYtNeedsReconnect(false);
    setTiktokToken(null);
    setTiktokAccount(null);
    setFbToken(null);
    setFbAccount(null);
    setSelectedFbPageId('');
    setSavedYouTubeMeta(null);
    setSavedTikTokMeta(null);
    setSavedFacebookMeta(null);
    setFreshSessionIds(new Set());
    deletedSessionIdsRef.current.clear();
    deletedWatermarkIdsRef.current.clear();
    sessionsStorageUidRef.current = null;
    sessionsRef.current = [];
    setSessions([]);
    setWatermarks([]);
    setSelectedWatermarkId('');
    try {
      window.localStorage.removeItem(SOCIAL_META_STORAGE_KEY);
      window.localStorage.removeItem(WATERMARKS_STORAGE_KEY);
      window.localStorage.removeItem(SELECTED_WATERMARK_STORAGE_KEY);
    } catch {
      // ignore
    }
    try {
      await signOutUserProfile();
    } catch {
      // ignore
    }
  };

  const handleConnectYouTube = async () => {
    setYtConnecting(true);
    setErrorMsg(null);
    setPublishError(null);
    try {
      const { accessToken, channel } = await connectYouTubeChannel();
      setYtToken(accessToken);
      setYtChannel(channel);
      setSavedYouTubeMeta(channel);
      setYtNeedsReconnect(false);
      if (authUserRef.current) {
        void persistLinkedAccountsToProfile(authUserRef.current, { linkedYouTube: channel });
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'No se pudo conectar el canal de YouTube.';
      if (uploadModalSession) {
        setPublishError(msg);
      } else {
        setErrorMsg(msg);
      }
    } finally {
      setYtConnecting(false);
    }
  };

  const handleDisconnectYouTube = async () => {
    try {
      await disconnectYouTubeChannel();
    } catch {
      // ignore
    }
    setYtToken(null);
    setYtChannel(null);
    setSavedYouTubeMeta(null);
    setYtNeedsReconnect(false);
    if (authUserRef.current) {
      void persistLinkedAccountsToProfile(authUserRef.current, { linkedYouTube: null });
    }
  };

  const handleConnectTikTok = async (forceReauth = false) => {
    setTiktokConnecting(true);
    setErrorMsg(null);
    setPublishError(null);
    try {
      const { sessionToken, account } = await connectSocialPlatform('tiktok', {
        reauth: forceReauth || Boolean(tiktokToken && tiktokAccount),
      });
      setTiktokToken(sessionToken);
      setTiktokAccount(account);
      setSavedTikTokMeta(account);
      if (authUserRef.current) {
        void persistLinkedAccountsToProfile(authUserRef.current, { linkedTikTok: account });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo conectar TikTok.';
      if (uploadModalSession) setPublishError(msg);
      else setErrorMsg(msg);
    } finally {
      setTiktokConnecting(false);
    }
  };

  const handleDisconnectTikTok = async () => {
    try {
      await disconnectSocialPlatform('tiktok');
    } catch {
      // ignore
    }
    setTiktokToken(null);
    setTiktokAccount(null);
    setSavedTikTokMeta(null);
    if (authUserRef.current) {
      void persistLinkedAccountsToProfile(authUserRef.current, { linkedTikTok: null });
    }
  };

  const handleConnectFacebook = async () => {
    setFbConnecting(true);
    setErrorMsg(null);
    setPublishError(null);
    try {
      const { sessionToken, account } = await connectSocialPlatform('facebook');
      setFbToken(sessionToken);
      setFbAccount(account);
      const nextPageId = account.pages[0]?.id || '';
      if (nextPageId) {
        setSelectedFbPageId(nextPageId);
      }
      const fbMeta: SavedFacebookMeta = {
        id: account.id,
        name: account.name,
        pictureUrl: account.pictureUrl,
        selectedPageId: account.pages[0]?.id,
        selectedPageName: account.pages[0]?.name,
      };
      setSavedFacebookMeta(fbMeta);
      if (authUserRef.current) {
        void persistLinkedAccountsToProfile(authUserRef.current, { linkedFacebook: fbMeta });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo conectar Facebook.';
      if (uploadModalSession) setPublishError(msg);
      else setErrorMsg(msg);
    } finally {
      setFbConnecting(false);
    }
  };

  const handleSelectFacebookPage = (pageId: string) => {
    setSelectedFbPageId(pageId);
    if (fbAccount) {
      const page = fbAccount.pages.find((p) => p.id === pageId);
      const updatedMeta: SavedFacebookMeta = {
        id: fbAccount.id,
        name: fbAccount.name,
        pictureUrl: fbAccount.pictureUrl,
        selectedPageId: page?.id,
        selectedPageName: page?.name,
      };
      setSavedFacebookMeta(updatedMeta);
      if (authUserRef.current) {
        void persistLinkedAccountsToProfile(authUserRef.current, { linkedFacebook: updatedMeta });
      }
    }
  };

  const handleDisconnectFacebook = async () => {
    try {
      await disconnectSocialPlatform('facebook');
    } catch {
      // ignore
    }
    setFbToken(null);
    setFbAccount(null);
    setSavedFacebookMeta(null);
    setSelectedFbPageId('');
    if (authUserRef.current) {
      void persistLinkedAccountsToProfile(authUserRef.current, { linkedFacebook: null });
    }
  };

  const openPublishModal = (
    sess: GeneratedClipSession,
    initialPlatform: SocialPlatform = 'youtube'
  ) => {
    const effectivePlatform: SocialPlatform = ENABLE_TIKTOK_AND_FACEBOOK
      ? initialPlatform
      : 'youtube';
    setUploadModalSession(sess);
    setPublishPlatform(effectivePlatform);
    setUploadTitle(buildDefaultShortTitle(sess, effectivePlatform));
    setUploadDescription(buildDefaultShortDescription(sess, customHashtags));
    setPublishError(null);
    setPublishSuccess(null);
  };

  const closePublishModal = () => {
    if (isPublishing || isOptimizingCopy) return;
    setUploadModalSession(null);
    setPublishError(null);
    setPublishSuccess(null);
  };

  const handleSwitchModalPlatform = (nextPlatform: SocialPlatform) => {
    if (isPublishing || !uploadModalSession) return;
    setPublishPlatform(nextPlatform);
    setPublishError(null);
    setPublishSuccess(null);
    setUploadTitle((prev) => {
      const cleaned = prev.replace(/#shorts?\b/gi, '').replace(/\s+/g, ' ').trim();
      if (!cleaned) return buildDefaultShortTitle(uploadModalSession, nextPlatform);
      if (nextPlatform === 'youtube') {
        const suffix = ' #Shorts';
        return cleaned.slice(0, 100 - suffix.length).trim() + suffix;
      }
      return cleaned.slice(0, 100);
    });
  };

  const handleOptimizeCopyWithAi = async () => {
    if (!uploadModalSession || isOptimizingCopy || isPublishing) return;
    setIsOptimizingCopy(true);
    setPublishError(null);
    try {
      const resp = await apiFetch('/api/ai/optimize-copy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serverClipId: uploadModalSession.serverClipId,
          renderedClipId: uploadModalSession.renderedClipId,
          currentTitle: uploadTitle,
          currentDescription: uploadDescription,
          selectionReason:
            uploadModalSession.selectionReason || uploadModalSession.sourceCandidate?.reason,
          platform: publishPlatform,
          tone: aiTone,
        }),
      });
      const parsed = await safeParseJson<{
        ok?: boolean;
        title?: string;
        description?: string;
        error?: string;
      }>(resp);
      const data = parsed.data;
      if (!resp.ok || !data?.ok || !data.title) {
        if (parsed.isHtml) setBackendUnavailable(true);
        throw new Error(
          formatApiErrorMessage(resp, parsed, 'No se pudo mejorar el texto con IA.')
        );
      }

      const nextTitle =
        publishPlatform === 'youtube'
          ? buildDefaultShortTitle(
              { ...uploadModalSession, title: data.title },
              'youtube'
            )
          : data.title.slice(0, 100);
      const nextDesc = appendCustomHashtags(
        data.description || uploadDescription,
        customHashtags
      );

      setUploadTitle(nextTitle);
      setUploadDescription(nextDesc);

      // Persist latest AI-improved copy onto the clip session as well
      const targetForCloud = sessionsRef.current.find((s) => s.id === uploadModalSession.id);
      setSessions((prev) =>
        prev.map((s) =>
          s.id === uploadModalSession.id
            ? {
                ...s,
                title: data.title!,
                aiDescription: data.description || s.aiDescription,
              }
            : s
        )
      );
      if (targetForCloud) {
        syncSessionToCloud({
          ...targetForCloud,
          title: data.title!,
          aiDescription: data.description || targetForCloud.aiDescription,
        });
      }
    } catch (err) {
      setPublishError(
        err instanceof Error ? err.message : 'No se pudo mejorar con IA en este momento.'
      );
    } finally {
      setIsOptimizingCopy(false);
    }
  };

  const recordPlatformUpload = (sessionId: string, record: SocialUploadRecord) => {
    const existing = sessionsRef.current.find((s) => s.id === sessionId);
    setSessions((prev) =>
      prev.map((s) => {
        if (s.id !== sessionId) return s;
        return {
          ...s,
          ...(record.platform === 'youtube'
            ? {
                youtubeVideoId: record.postId,
                youtubeUploadUrl: record.postUrl,
              }
            : {}),
          uploads: {
            ...(s.uploads || {}),
            [record.platform]: record,
          },
        };
      })
    );
    if (existing) {
      syncSessionToCloud({
        ...existing,
        ...(record.platform === 'youtube'
          ? {
              youtubeVideoId: record.postId,
              youtubeUploadUrl: record.postUrl,
            }
          : {}),
        uploads: {
          ...(existing.uploads || {}),
          [record.platform]: record,
        },
      });
    }
  };

  const handleConfirmPublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadModalSession || !uploadModalSession.renderedClipId) {
      setPublishError('Este clip todavía no tiene un archivo MP4 listo para publicar.');
      return;
    }

    const cleanTitle = uploadTitle.replace(/\s+/g, ' ').trim();
    if (!cleanTitle) {
      setPublishError('Escribe un título antes de publicar.');
      return;
    }

    const finalDescription = appendCustomHashtags(uploadDescription, customHashtags);
    setUploadDescription(finalDescription);

    setIsPublishing(true);
    setPublishError(null);

    try {
      // Ensure the rendered MP4 exists on server before uploading (transparently restore from IndexedDB vault if server restarted)
      try {
        const avRes = await apiFetch('/api/media-availability', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clipIds: [uploadModalSession.renderedClipId] }),
        });
        const parsedAv = avRes.ok
          ? await safeParseJson<{ available?: Record<string, boolean> }>(avRes)
          : null;
        const avJson = parsedAv?.data || null;
        if (!avJson?.available?.[uploadModalSession.renderedClipId]) {
          const vaultedBlob = await getVaultClipBlob(
            buildRenderedVaultKeys({
              sessionId: uploadModalSession.id,
              renderedClipId: uploadModalSession.renderedClipId,
            })
          );
          if (vaultedBlob && vaultedBlob.size > 0) {
            const restored = await restoreClipToServer(
              uploadModalSession.renderedClipId,
              vaultedBlob
            );
            if (!restored) {
              throw new Error('No se pudo restaurar el MP4 en el servidor para publicar.');
            }
          }
        }
      } catch (restoreErr) {
        if (restoreErr instanceof Error && restoreErr.message.includes('No se pudo restaurar')) {
          throw restoreErr;
        }
      }

      if (publishPlatform === 'youtube') {
        const token = ytToken || getYouTubeAccessToken();
        if (!token) {
          throw new Error('Conecta tu canal de YouTube primero para autorizar la subida.');
        }

        const customTagNames = normalizeHashtagsList(customHashtags).map((t) =>
          t.replace(/^#/, '')
        );
        const resp = await apiFetch('/api/youtube/upload', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            renderedClipId: uploadModalSession.renderedClipId,
            title: cleanTitle.slice(0, 100),
            description: finalDescription.slice(0, 5000),
            privacyStatus: uploadPrivacy,
            tags: Array.from(new Set(['Shorts', 'Clips', 'CapaClip', ...customTagNames])).slice(
              0,
              20
            ),
          }),
        });

        const parsed = await safeParseJson<{
          ok?: boolean;
          videoId?: string;
          watchUrl?: string;
          privacyStatus?: YouTubePrivacyStatus;
          error?: string;
        }>(resp);
        const data = parsed.data;

        if (resp.status === 401) {
          clearYouTubeAccessToken();
          setYtToken(null);
          setYtChannel(null);
          setYtNeedsReconnect(true);
          throw new Error(data?.error || 'La sesión de YouTube expiró. Vuelve a conectar tu canal.');
        }

        if (!resp.ok || !data?.ok || !data.videoId || !data.watchUrl) {
          if (parsed.isHtml) setBackendUnavailable(true);
          throw new Error(
            formatApiErrorMessage(resp, parsed, 'No se pudo subir el Short a YouTube.')
          );
        }

        const record: SocialUploadRecord = {
          platform: 'youtube',
          uploadedAt: Date.now(),
          postId: data.videoId,
          postUrl: data.watchUrl,
          statusLabel: 'Subido a YouTube',
          privacy: data.privacyStatus || uploadPrivacy,
        };
        setPublishSuccess(record);
        recordPlatformUpload(uploadModalSession.id, record);
      } else if (publishPlatform === 'tiktok') {
        const token = tiktokToken || getSocialSessionToken('tiktok');
        if (!token) {
          throw new Error('Conecta tu cuenta de TikTok primero para poder subir el clip.');
        }
        const caption = `${cleanTitle}\n\n${finalDescription}`.trim().slice(0, 2200);
        const resp = await apiFetch('/api/tiktok/upload', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            renderedClipId: uploadModalSession.renderedClipId,
            caption,
            privacyLevel: tiktokPrivacy,
            publishMode: tiktokPublishMode,
          }),
        });
        const parsed = await safeParseJson<{
          ok?: boolean;
          publishId?: string;
          postUrl?: string;
          statusLabel?: string;
          error?: string;
        }>(resp);
        const data = parsed.data;

        if (resp.status === 401) {
          clearSocialSessionToken('tiktok');
          setTiktokToken(null);
          setTiktokAccount(null);
          throw new Error(data?.error || 'La sesión de TikTok expiró. Vuelve a conectar tu cuenta.');
        }

        if (!resp.ok || !data?.ok) {
          throw new Error(
            formatApiErrorMessage(resp, parsed, 'No se pudo publicar el clip en TikTok.')
          );
        }

        const record: SocialUploadRecord = {
          platform: 'tiktok',
          uploadedAt: Date.now(),
          postId: data.publishId,
          postUrl: data.postUrl || 'https://www.tiktok.com/creator-center/content',
          statusLabel: data.statusLabel || 'Subido a TikTok',
          privacy: tiktokPrivacy,
        };
        setPublishSuccess(record);
        recordPlatformUpload(uploadModalSession.id, record);
      } else {
        const token = fbToken || getSocialSessionToken('facebook');
        if (!token) {
          throw new Error('Conecta tu cuenta de Facebook primero para publicar el Reel.');
        }
        const pageId = selectedFbPageId || fbAccount?.pages[0]?.id;
        if (!pageId) {
          throw new Error('Selecciona una Página de Facebook válida para publicar Reels.');
        }
        const fbDesc = `${cleanTitle}\n\n${finalDescription}`.trim().slice(0, 2200);
        const resp = await apiFetch('/api/facebook/upload', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            renderedClipId: uploadModalSession.renderedClipId,
            pageId,
            description: fbDesc,
          }),
        });
        const parsed = await safeParseJson<{
          ok?: boolean;
          postId?: string;
          postUrl?: string;
          statusLabel?: string;
          error?: string;
        }>(resp);
        const data = parsed.data;

        if (resp.status === 401) {
          clearSocialSessionToken('facebook');
          setFbToken(null);
          setFbAccount(null);
          throw new Error(data?.error || 'La sesión de Facebook expiró. Vuelve a conectar tu cuenta.');
        }

        if (!resp.ok || !data?.ok || !data.postUrl) {
          throw new Error(
            formatApiErrorMessage(resp, parsed, 'No se pudo publicar el Reel en Facebook.')
          );
        }

        const record: SocialUploadRecord = {
          platform: 'facebook',
          uploadedAt: Date.now(),
          postId: data.postId,
          postUrl: data.postUrl,
          statusLabel: data.statusLabel || 'Publicado en Facebook',
        };
        setPublishSuccess(record);
        recordPlatformUpload(uploadModalSession.id, record);
      }
    } catch (err) {
      setPublishError(
        err instanceof Error ? err.message : 'Ocurrió un error al publicar el clip.'
      );
    } finally {
      setIsPublishing(false);
    }
  };

  const readyToDownloadCount = sessions.filter(
    (s) => s.renderedUrl && !s.isRendering && s.mediaAvailable !== false
  ).length;
  const anyRendering = sessions.some((s) => s.isRendering);
  const newSessions = sessions.filter((s) => freshSessionIds.has(s.id));
  const savedOlderSessions = sessions.filter((s) => !freshSessionIds.has(s.id));

  return (
    <div className="min-h-dvh flex flex-col bg-[#0B0D11] text-slate-100">
      {/* Clean 3-Zone Top Navigation Bar */}
      <header className="h-14 shrink-0 border-b border-[#1C222E] bg-[#10141C]">
        <div className="max-w-7xl mx-auto h-full px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-8">
          <a
            href="#generador"
            className="font-display text-base sm:text-lg font-extrabold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            CapaClip
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400">
            <a href="#configuracion" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Canales y Hashtags
            </a>
            <a href="#marcas-de-agua" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Marcas de agua{watermarks.length > 0 ? ` (${watermarks.length})` : ''}
            </a>
            <a href="#generador" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Generar desde link
            </a>
            {sessions.length > 0 && (
              <a href="#resultados" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
                Clips listos ({sessions.length})
              </a>
            )}
            {discoveredCandidates.length > 0 && (
              <a href="#momentos" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
                Momentos ({discoveredCandidates.length})
              </a>
            )}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            {authUser ? (
              <div
                className="min-h-[38px] px-2.5 py-1 rounded-lg bg-[#161D2B] border border-indigo-500/35 flex items-center gap-2 shrink-0"
                title={`Perfil conectado: ${authUser.email || ''}`}
              >
                {authUser.photoURL ? (
                  <img
                    src={authUser.photoURL}
                    alt={authUser.displayName || 'Perfil'}
                    referrerPolicy="no-referrer"
                    onError={(e) => {
                      e.currentTarget.style.display = 'none';
                    }}
                    className="w-5 h-5 rounded-full object-cover shrink-0"
                  />
                ) : (
                  <Cloud className="w-4 h-4 text-emerald-400 shrink-0" />
                )}
                <span className="text-xs font-semibold text-white max-w-[100px] truncate hidden sm:inline">
                  {authUser.displayName?.split(' ')[0] || 'Mi perfil'}
                </span>
                {profileSyncStatus === 'syncing' ? (
                  <Loader2 className="w-3 h-3 animate-spin text-indigo-300 shrink-0" />
                ) : (
                  <Cloud className="w-3.5 h-3.5 text-emerald-400 shrink-0 hidden md:inline" />
                )}
                <button
                  type="button"
                  onClick={() => void handleSignOutProfile()}
                  title="Cerrar sesión de tu perfil"
                  aria-label="Cerrar sesión de tu perfil"
                  className="p-1 rounded text-slate-400 hover:text-rose-300 transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={authLoading || profileSigningIn}
                onClick={() => void handleSignInProfile()}
                className="gsi-material-button shrink-0"
                title="Inicia sesión con Google para guardar tus redes, hashtags y clips en tu perfil (puede ser una cuenta distinta a tus canales)"
              >
                <div className="gsi-material-button-state" />
                <div className="gsi-material-button-content-wrapper">
                  <div className="gsi-material-button-icon">
                    {profileSigningIn ? (
                      <Loader2 className="w-4 h-4 animate-spin text-slate-700" />
                    ) : (
                      <GoogleIconSvg />
                    )}
                  </div>
                  <span className="gsi-material-button-contents">Iniciar sesión</span>
                </div>
              </button>
            )}

            {ytChannel && ytToken ? (
              <div className="min-h-[38px] px-2.5 py-1 rounded-lg bg-[#161D2B] border border-emerald-500/35 flex items-center gap-1.5 shrink-0">
                {ytChannel.thumbnailUrl ? (
                  <img
                    src={ytChannel.thumbnailUrl}
                    alt={ytChannel.title}
                    referrerPolicy="no-referrer"
                    onError={(e) => {
                      e.currentTarget.style.display = 'none';
                    }}
                    className="w-5 h-5 rounded-md object-cover shrink-0"
                  />
                ) : (
                  <Youtube className="w-4 h-4 text-red-500 shrink-0" />
                )}
                <span className="text-xs font-semibold text-white max-w-[110px] truncate hidden lg:inline">
                  {ytChannel.title}
                </span>
                <button
                  type="button"
                  onClick={() => void handleConnectYouTube()}
                  disabled={ytConnecting}
                  title="Cambiar canal de YouTube"
                  className="text-[11px] text-slate-300 hover:text-white px-1.5 py-0.5 rounded bg-[#1F293D] transition-colors whitespace-nowrap"
                >
                  YouTube
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={ytConnecting}
                onClick={() => void handleConnectYouTube()}
                className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#232D42] border border-[#2B354B] text-xs font-semibold text-white flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                title={
                  savedYouTubeMeta
                    ? `Canal guardado: ${savedYouTubeMeta.title}. Pulsa para confirmar acceso.`
                    : 'Vincular tu canal de YouTube'
                }
              >
                {ytConnecting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-red-400" />
                ) : (
                  <Youtube className="w-3.5 h-3.5 text-red-500" />
                )}
                <span className="hidden sm:inline">
                  {ytNeedsReconnect || savedYouTubeMeta ? 'Reconectar YT' : 'Conectar YT'}
                </span>
              </button>
            )}

            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="video/*,.mkv,.avi,.mov,.flv,.wmv,.webm,.mp4"
              onChange={(e) => handleUploadLocalVideo(e.target.files)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="Subir uno o varios videos locales"
              className="min-h-[38px] px-2.5 sm:px-3.5 py-2 rounded-lg bg-[#1A2130] hover:bg-[#232D42] border border-[#2B354B] text-xs font-semibold text-white flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5 text-rose-400" />
              <span className="hidden sm:inline">Subir videos</span>
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Quick Section Strip */}
      <nav
        aria-label="Navegación móvil"
        className="md:hidden border-b border-[#1C222E] bg-[#0E121A] px-3 py-2 flex items-center gap-2 overflow-x-auto no-scrollbar text-xs font-medium text-slate-300"
      >
        <a
          href="#generador"
          className="px-2.5 py-1 rounded-lg bg-[#161D2B] border border-[#242D40] text-white whitespace-nowrap shrink-0"
        >
          Generar
        </a>
        {sessions.length > 0 && (
          <a
            href="#resultados"
            className="px-2.5 py-1 rounded-lg bg-[#161D2B] border border-[#242D40] text-emerald-300 whitespace-nowrap shrink-0"
          >
            Clips ({sessions.length})
          </a>
        )}
        {discoveredCandidates.length > 0 && (
          <a
            href="#momentos"
            className="px-2.5 py-1 rounded-lg bg-[#161D2B] border border-[#242D40] text-amber-300 whitespace-nowrap shrink-0"
          >
            Momentos ({discoveredCandidates.length})
          </a>
        )}
        <a
          href="#marcas-de-agua"
          className="px-2.5 py-1 rounded-lg bg-[#161D2B] border border-[#242D40] whitespace-nowrap shrink-0"
        >
          Marcas{watermarks.length > 0 ? ` (${watermarks.length})` : ''}
        </a>
        <a
          href="#configuracion"
          className="px-2.5 py-1 rounded-lg bg-[#161D2B] border border-[#242D40] whitespace-nowrap shrink-0"
        >
          Cuentas
        </a>
      </nav>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        {/* Top Configuration Section: Profile Sync, Custom Hashtags, Linked Social Channels & Guides */}
        <section
          id="configuracion"
          className="rounded-2xl bg-[#121620] border border-[#222A3A] p-4 sm:p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[#1A2130] border border-[#2A3449] flex items-center justify-center shrink-0">
                <SlidersHorizontal className="w-4 h-4 text-rose-400" />
              </div>
              <div>
                <h2 className="font-display text-sm sm:text-base font-bold text-white">
                  Configuración de publicación, hashtags y {ENABLE_TIKTOK_AND_FACEBOOK ? 'cuentas' : 'YouTube'}
                </h2>
                <p className="text-xs text-slate-400 flex flex-wrap items-center gap-1.5">
                  {authUser ? (
                    <>
                      <Cloud className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span className="text-emerald-300 font-medium">
                        Perfil sincronizado ({authUser.email})
                      </span>
                      <span>
                        · Independiente de {ENABLE_TIKTOK_AND_FACEBOOK ? 'las cuentas que vincules en tus redes' : 'tu canal de YouTube'}.
                      </span>
                    </>
                  ) : (
                    <span>
                      Inicia sesión arriba para guardar {ENABLE_TIKTOK_AND_FACEBOOK ? 'tus redes, hashtags y clips' : 'tu canal de YouTube, hashtags y clips'} en tu perfil.
                    </span>
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <div className="hidden sm:flex items-center gap-2 text-[11px] font-medium">
                <span className={ytToken ? 'text-emerald-400' : savedYouTubeMeta ? 'text-amber-300' : 'text-slate-400'}>
                  YouTube {ytToken ? 'OK' : savedYouTubeMeta ? 'Guardado' : '·'}
                </span>
                {ENABLE_TIKTOK_AND_FACEBOOK && (
                  <>
                    <span className="text-slate-600">/</span>
                    <span className={tiktokToken ? 'text-emerald-400' : savedTikTokMeta ? 'text-amber-300' : 'text-slate-400'}>
                      TikTok {tiktokToken ? 'OK' : savedTikTokMeta ? 'Guardado' : '·'}
                    </span>
                    <span className="text-slate-600">/</span>
                    <span className={fbToken ? 'text-emerald-400' : savedFacebookMeta ? 'text-amber-300' : 'text-slate-400'}>
                      Facebook {fbToken ? 'OK' : savedFacebookMeta ? 'Guardado' : '·'}
                    </span>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowTopConfig((v) => !v)}
                className="min-h-[34px] px-3 py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#232D42] border border-[#2B354B] text-xs font-semibold text-slate-200 flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <span>{showTopConfig ? 'Ocultar' : 'Configurar'}</span>
                {showTopConfig ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>

          {showTopConfig && (
            <div className="space-y-4 pt-2 border-t border-[#1E2534]">
              {/* Custom Hashtags Editor */}
              <div className="p-3.5 rounded-xl bg-[#0B0D11] border border-[#222A3A] space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="custom-hashtags-input"
                    className="text-xs font-semibold text-white flex items-center gap-1.5"
                  >
                    <Hash className="w-3.5 h-3.5 text-rose-400" />
                    <span>Hashtags personalizados al final de la descripción</span>
                  </label>
                  <span className="text-[11px] text-slate-400">
                    {authUser
                      ? profileSyncStatus === 'syncing'
                        ? 'Guardando en tu perfil...'
                        : 'Guardado en tu perfil'
                      : 'Guardado en este navegador'}
                  </span>
                </div>

                <div className="flex flex-col md:flex-row gap-2.5">
                  <input
                    id="custom-hashtags-input"
                    type="text"
                    value={customHashtags}
                    onChange={(e) => setCustomHashtags(e.target.value)}
                    placeholder="#Shorts #Clips #Gaming #Kick #Viral"
                    className="flex-1 min-h-[40px] px-3 py-2 rounded-xl bg-[#121620] border border-[#293347] text-xs sm:text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#E11D48]"
                  />
                  <div className="flex flex-wrap items-center gap-1.5">
                    {['#Gaming', '#Viral', '#Clips', '#Kick', '#Stream'].map((presetTag) => (
                      <button
                        key={presetTag}
                        type="button"
                        onClick={() => handleAppendPresetTag(presetTag)}
                        className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#1A2130] hover:bg-[#232D42] border border-[#2B354B] text-[11px] font-medium text-slate-200 transition-colors whitespace-nowrap"
                      >
                        + {presetTag}
                      </button>
                    ))}
                  </div>
                </div>

                <p className="text-[11px] text-slate-400">
                  Se incluirá siempre al final:{' '}
                  <span className="text-emerald-300 font-mono-tabular">
                    {formatHashtagsFooter(customHashtags)}
                  </span>
                </p>
              </div>

              {/* Platform Account Connection Grid */}
              <div
                className={
                  ENABLE_TIKTOK_AND_FACEBOOK
                    ? 'grid grid-cols-1 md:grid-cols-3 gap-3'
                    : 'grid grid-cols-1 max-w-md gap-3'
                }
              >
                {/* YouTube */}
                {(() => {
                  const displayYt = ytChannel || savedYouTubeMeta;
                  const isLiveYt = Boolean(ytToken && ytChannel);
                  return (
                    <div
                      className={`p-3.5 rounded-xl border flex flex-col justify-between gap-3 ${
                        isLiveYt
                          ? 'bg-emerald-950/20 border-emerald-500/40'
                          : displayYt
                            ? 'bg-amber-950/10 border-amber-500/35'
                            : 'bg-[#0B0D11] border-[#222A3A]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          {displayYt?.thumbnailUrl ? (
                            <img
                              src={displayYt.thumbnailUrl}
                              alt={displayYt.title}
                              referrerPolicy="no-referrer"
                              onError={(e) => {
                                e.currentTarget.style.display = 'none';
                              }}
                              className="w-5 h-5 rounded object-cover shrink-0"
                            />
                          ) : (
                            <Youtube className="w-4 h-4 text-red-500 shrink-0" />
                          )}
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-white">YouTube Shorts</p>
                            <p className="text-[11px] text-slate-400 truncate">
                              {isLiveYt && displayYt
                                ? displayYt.title
                                : displayYt
                                  ? `${displayYt.title} (guardado)`
                                  : ytNeedsReconnect
                                    ? 'Sesión pendiente de confirmar'
                                    : 'Sin vincular'}
                            </p>
                          </div>
                        </div>
                        <span
                          className={`text-[10px] font-semibold uppercase tracking-wide shrink-0 ${
                            isLiveYt
                              ? 'text-emerald-400'
                              : displayYt
                                ? 'text-amber-300'
                                : 'text-slate-500'
                          }`}
                        >
                          {isLiveYt ? 'Listo' : displayYt ? 'Reconectar' : 'Desconectado'}
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={ytConnecting}
                          onClick={() => void handleConnectYouTube()}
                          className="flex-1 min-h-[34px] px-3 py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#232D42] border border-[#2B354B] text-xs font-semibold text-white flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                        >
                          {ytConnecting ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Youtube className="w-3.5 h-3.5 text-red-400" />
                          )}
                          <span>
                            {isLiveYt
                              ? 'Cambiar canal'
                              : displayYt || ytNeedsReconnect
                                ? 'Confirmar acceso'
                                : 'Conectar canal'}
                          </span>
                        </button>
                        {displayYt && (
                          <button
                            type="button"
                            onClick={() => void handleDisconnectYouTube()}
                            className="min-h-[34px] px-2.5 rounded-lg bg-[#181E2B] hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 transition-colors"
                            title="Desvincular YouTube de tu perfil"
                          >
                            <LogOut className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })()}

                {ENABLE_TIKTOK_AND_FACEBOOK && (
                  <>
                {/* TikTok */}
                {(() => {
                  const displayTt = tiktokAccount || savedTikTokMeta;
                  const isLiveTt = Boolean(tiktokToken && tiktokAccount);
                  return (
                    <div
                      className={`p-3.5 rounded-xl border flex flex-col justify-between gap-3 ${
                        isLiveTt
                          ? 'bg-emerald-950/20 border-emerald-500/40'
                          : displayTt
                            ? 'bg-amber-950/10 border-amber-500/35'
                            : 'bg-[#0B0D11] border-[#222A3A]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          {displayTt?.avatarUrl ? (
                            <img
                              src={displayTt.avatarUrl}
                              alt={displayTt.displayName}
                              referrerPolicy="no-referrer"
                              onError={(e) => {
                                e.currentTarget.style.display = 'none';
                              }}
                              className="w-5 h-5 rounded object-cover shrink-0"
                            />
                          ) : (
                            <span className="w-4 h-4 rounded bg-cyan-500/20 text-cyan-300 text-[10px] font-extrabold flex items-center justify-center shrink-0">
                              TT
                            </span>
                          )}
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-white">TikTok</p>
                            <p className="text-[11px] text-slate-400 truncate">
                              {isLiveTt && displayTt
                                ? displayTt.displayName
                                : displayTt
                                  ? `${displayTt.displayName} (guardado)`
                                  : socialCaps.tiktokConfigured
                                    ? 'Listo para conectar'
                                    : 'Requiere claves de TikTok Developers'}
                            </p>
                          </div>
                        </div>
                        <span
                          className={`text-[10px] font-semibold uppercase tracking-wide shrink-0 ${
                            isLiveTt
                              ? 'text-emerald-400'
                              : displayTt
                                ? 'text-amber-300'
                                : socialCaps.tiktokConfigured
                                  ? 'text-slate-400'
                                  : 'text-amber-400'
                          }`}
                        >
                          {isLiveTt
                            ? 'Listo'
                            : displayTt
                              ? 'Reconectar'
                              : socialCaps.tiktokConfigured
                                ? 'Desconectado'
                                : 'Configurar'}
                        </span>
                      </div>

                      {!socialCaps.tiktokConfigured ? (
                        <button
                          type="button"
                          onClick={() => {
                            setSocialCapsFeedback(null);
                            setOpenSocialGuide((prev) => (prev === 'tiktok' ? null : 'tiktok'));
                          }}
                          className={`w-full min-h-[34px] px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
                            openSocialGuide === 'tiktok'
                              ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-100'
                              : 'bg-[#151B27] hover:bg-[#1E2636] border-[#293347] text-cyan-200'
                          }`}
                        >
                          <HelpCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {openSocialGuide === 'tiktok'
                              ? 'Ocultar guía de TikTok'
                              : 'Configurar TikTok'}
                          </span>
                        </button>
                      ) : (
                        <div className="space-y-2">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={tiktokConnecting}
                              onClick={() => void handleConnectTikTok(Boolean(isLiveTt))}
                              className="flex-1 min-h-[34px] px-3 py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#232D42] border border-[#2B354B] text-xs font-semibold text-white flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                            >
                              {tiktokConnecting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                              <span>
                                {isLiveTt
                                  ? 'Cambiar cuenta'
                                  : displayTt
                                    ? 'Confirmar acceso'
                                    : 'Conectar TikTok'}
                              </span>
                            </button>
                            {displayTt && (
                              <button
                                type="button"
                                onClick={() => void handleDisconnectTikTok()}
                                className="min-h-[34px] px-2.5 rounded-lg bg-[#181E2B] hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 transition-colors"
                                title="Desvincular TikTok de tu perfil"
                              >
                                <LogOut className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setSocialCapsFeedback(null);
                              setOpenSocialGuide((prev) => (prev === 'tiktok' ? null : 'tiktok'));
                            }}
                            className="text-[11px] text-cyan-300/90 hover:text-cyan-200 inline-flex items-center gap-1 transition-colors"
                          >
                            <HelpCircle className="w-3 h-3 shrink-0" />
                            <span>
                              {openSocialGuide === 'tiktok'
                                ? 'Ocultar guía y URLs'
                                : 'Ver guía y URLs de callback'}
                            </span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Facebook Reels */}
                {(() => {
                  const isLiveFb = Boolean(fbToken && fbAccount);
                  const hasSavedFb = Boolean(savedFacebookMeta);
                  const activeFbPageName = isLiveFb && fbAccount
                    ? fbAccount.pages.find((p) => p.id === selectedFbPageId)?.name ||
                      fbAccount.pages[0]?.name ||
                      `${fbAccount.name} (sin Páginas)`
                    : savedFacebookMeta
                      ? `${savedFacebookMeta.selectedPageName || savedFacebookMeta.name} (guardado)`
                      : null;

                  return (
                    <div
                      className={`p-3.5 rounded-xl border flex flex-col justify-between gap-3 ${
                        isLiveFb
                          ? 'bg-emerald-950/20 border-emerald-500/40'
                          : hasSavedFb
                            ? 'bg-amber-950/10 border-amber-500/35'
                            : 'bg-[#0B0D11] border-[#222A3A]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          {(fbAccount?.pictureUrl || savedFacebookMeta?.pictureUrl) ? (
                            <img
                              src={fbAccount?.pictureUrl || savedFacebookMeta?.pictureUrl}
                              alt={fbAccount?.name || savedFacebookMeta?.name || 'Facebook'}
                              referrerPolicy="no-referrer"
                              onError={(e) => {
                                e.currentTarget.style.display = 'none';
                              }}
                              className="w-5 h-5 rounded object-cover shrink-0"
                            />
                          ) : (
                            <span className="w-4 h-4 rounded bg-blue-500/20 text-blue-400 text-[10px] font-extrabold flex items-center justify-center shrink-0">
                              f
                            </span>
                          )}
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-white">Facebook Reels</p>
                            <p className="text-[11px] text-slate-400 truncate">
                              {activeFbPageName
                                ? activeFbPageName
                                : socialCaps.facebookConfigured
                                  ? 'Listo para conectar'
                                  : 'Requiere App ID de Meta Developers'}
                            </p>
                          </div>
                        </div>
                        <span
                          className={`text-[10px] font-semibold uppercase tracking-wide shrink-0 ${
                            isLiveFb
                              ? 'text-emerald-400'
                              : hasSavedFb
                                ? 'text-amber-300'
                                : socialCaps.facebookConfigured
                                  ? 'text-slate-400'
                                  : 'text-amber-400'
                          }`}
                        >
                          {isLiveFb
                            ? 'Listo'
                            : hasSavedFb
                              ? 'Reconectar'
                              : socialCaps.facebookConfigured
                                ? 'Desconectado'
                                : 'Configurar'}
                        </span>
                      </div>

                      {!socialCaps.facebookConfigured ? (
                        <button
                          type="button"
                          onClick={() =>
                            setOpenSocialGuide((prev) =>
                              prev === 'facebook' ? null : 'facebook'
                            )
                          }
                          className={`w-full min-h-[34px] px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
                            openSocialGuide === 'facebook'
                              ? 'bg-blue-500/20 border-blue-400/50 text-blue-100'
                              : 'bg-[#151B27] hover:bg-[#1E2636] border-[#293347] text-blue-200'
                          }`}
                        >
                          <HelpCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {openSocialGuide === 'facebook'
                              ? 'Ocultar guía de Facebook'
                              : '¿Cómo configurar Facebook?'}
                          </span>
                        </button>
                      ) : (
                        <div className="space-y-2">
                          {fbAccount && fbAccount.pages.length > 1 && (
                            <select
                              value={selectedFbPageId}
                              onChange={(e) => handleSelectFacebookPage(e.target.value)}
                              className="w-full px-2.5 py-1 rounded-lg bg-[#121620] border border-[#293347] text-[11px] text-white focus:outline-none"
                            >
                              {fbAccount.pages.map((p) => (
                                <option key={p.id} value={p.id}>
                                  Página: {p.name}
                                </option>
                              ))}
                            </select>
                          )}
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={fbConnecting}
                              onClick={() => void handleConnectFacebook()}
                              className="flex-1 min-h-[34px] px-3 py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#232D42] border border-[#2B354B] text-xs font-semibold text-white flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                            >
                              {fbConnecting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                              <span>
                                {isLiveFb
                                  ? 'Reconectar Facebook'
                                  : hasSavedFb
                                    ? 'Confirmar acceso'
                                    : 'Conectar Facebook'}
                              </span>
                            </button>
                            {(isLiveFb || hasSavedFb) && (
                              <button
                                type="button"
                                onClick={() => void handleDisconnectFacebook()}
                                className="min-h-[34px] px-2.5 rounded-lg bg-[#181E2B] hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 transition-colors"
                                title="Desvincular Facebook de tu perfil"
                              >
                                <LogOut className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}
                  </>
                )}
              </div>

              {/* Beginner-friendly Expandable Step-by-Step Guide for Facebook / TikTok */}
              {ENABLE_TIKTOK_AND_FACEBOOK && openSocialGuide && (() => {
                const rawUri =
                  openSocialGuide === 'facebook'
                    ? socialCaps.facebookRedirectUri ||
                      `${window.location.origin}/auth/facebook/callback`
                    : socialCaps.tiktokRedirectUri ||
                      `${window.location.origin}/auth/tiktok/callback`;
                const devUri = rawUri.replace('://ais-pre-', '://ais-dev-');
                const sharedUri = rawUri.replace('://ais-dev-', '://ais-pre-');
                const isFb = openSocialGuide === 'facebook';

                return (
                  <div className="p-4 rounded-xl bg-[#0B0D11] border border-[#2A354B] space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-xs sm:text-sm font-bold text-white flex items-center gap-2">
                        <HelpCircle
                          className={`w-4 h-4 shrink-0 ${
                            isFb ? 'text-blue-400' : 'text-cyan-300'
                          }`}
                        />
                        <span>
                          {isFb
                            ? 'Guía paso a paso: conectar Facebook Reels'
                            : 'Guía paso a paso: conectar TikTok'}
                        </span>
                      </h3>
                      <button
                        type="button"
                        onClick={() => setOpenSocialGuide(null)}
                        className="p-1 rounded-md text-slate-400 hover:text-white"
                        aria-label="Cerrar guía"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    <p className="text-xs text-slate-300 leading-relaxed">
                      {isFb
                        ? 'YouTube funciona directo con Google, pero Meta (Facebook) pide crear una app gratuita en su portal y copiar dos claves aquí:'
                        : 'YouTube funciona directo con Google, pero TikTok pide crear una app gratuita en su portal de desarrolladores y copiar dos claves aquí:'}
                    </p>

                    <ol className="space-y-2.5 text-xs text-slate-300 list-decimal list-inside">
                      <li>
                        {isFb ? (
                          <>
                            Entra a{' '}
                            <span className="text-white font-semibold">
                              developers.facebook.com
                            </span>{' '}
                            con tu cuenta, pulsa <strong className="text-white">Mis apps &gt; Crear app</strong> y selecciona tipo <strong className="text-white">Negocios</strong> (o <strong className="text-white">Consumidor / Otro</strong>).
                          </>
                        ) : (
                          <>
                            Entra a{' '}
                            <span className="text-white font-semibold">
                              developers.tiktok.com
                            </span>
                            , inicia sesión y pulsa <strong className="text-white">Manage apps &gt; Create an app</strong>.
                          </>
                        )}
                      </li>
                      <li>
                        {isFb ? (
                          <>
                            Agrega el producto <strong className="text-white">Inicio de sesión con Facebook</strong>. En <strong className="text-white">Configuración &gt; URI de redireccionamiento de OAuth válidos</strong>, pega estas dos URLs:
                          </>
                        ) : (
                          <>
                            Dentro de tu app en TikTok Developers, agrega los productos{' '}
                            <strong className="text-white">Login Kit</strong> (permiso{' '}
                            <code className="px-1 py-0.5 rounded bg-[#141925] text-cyan-200">
                              user.info.basic
                            </code>
                            ) y <strong className="text-white">Content Posting API</strong> (permisos{' '}
                            <code className="px-1 py-0.5 rounded bg-[#141925] text-cyan-200">
                              video.upload
                            </code>{' '}
                            y{' '}
                            <code className="px-1 py-0.5 rounded bg-[#141925] text-cyan-200">
                              video.publish
                            </code>
                            ). En <strong className="text-white">Login Kit &gt; Web &gt; Redirect URI</strong>, pega estas dos URLs:
                          </>
                        )}
                        <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {[
                            { label: 'URL Desarrollo', uri: devUri, key: `${openSocialGuide}-dev` },
                            { label: 'URL Compartida', uri: sharedUri, key: `${openSocialGuide}-pre` },
                          ].map((item) => (
                            <button
                              key={item.key}
                              type="button"
                              onClick={() => void handleCopyRedirectUri(item.key, item.uri)}
                              className="p-2 rounded-lg bg-[#141925] hover:bg-[#1C2436] border border-[#283349] text-left flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <span className="block text-[10px] text-slate-400">
                                  {item.label}
                                </span>
                                <span className="block text-[11px] font-mono-tabular text-slate-200 truncate">
                                  {item.uri}
                                </span>
                              </div>
                              <span
                                className={`text-[11px] font-semibold shrink-0 inline-flex items-center gap-1 ${
                                  isFb ? 'text-blue-300' : 'text-cyan-300'
                                }`}
                              >
                                <Copy className="w-3 h-3" />
                                {copiedCallback === item.key ? 'Copiado' : 'Copiar'}
                              </span>
                            </button>
                          ))}
                        </div>
                      </li>
                      <li>
                        {isFb ? (
                          <>
                            Ve a <strong className="text-white">Configuración de la app &gt; Básica</strong> y copia tu <strong className="text-white">Identificador de la app</strong> y <strong className="text-white">Clave secreta</strong>. (Además asegúrate de administrar al menos 1 Página de Facebook).
                          </>
                        ) : (
                          <>
                            Copia tu <strong className="text-white">Client Key</strong> y <strong className="text-white">Client Secret</strong> desde el panel de tu app. Si tu app está en{' '}
                            <strong className="text-white">Sandbox</strong> (sin revisión aprobada aún), agrega tu usuario de TikTok en{' '}
                            <strong className="text-white">Sandbox &gt; Target Users</strong> y al subir usa{' '}
                            <strong className="text-white">Enviar a borradores</strong> o privacidad{' '}
                            <strong className="text-white">Solo yo</strong>.
                          </>
                        )}
                      </li>
                      <li>
                        En AI Studio (arriba a la derecha &gt;{' '}
                        <strong className="text-white">Settings &gt; Secrets</strong>), guarda estos dos nombres exactos y reinicia/recarga la app:
                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          <code className="px-2 py-1 rounded bg-[#141925] border border-[#283349] text-[11px] text-emerald-300">
                            {isFb ? 'FACEBOOK_APP_ID' : 'TIKTOK_CLIENT_KEY'}
                          </code>
                          <code className="px-2 py-1 rounded bg-[#141925] border border-[#283349] text-[11px] text-emerald-300">
                            {isFb ? 'FACEBOOK_APP_SECRET' : 'TIKTOK_CLIENT_SECRET'}
                          </code>
                          <button
                            type="button"
                            disabled={checkingSocialCaps}
                            onClick={() => void refreshSocialCapabilities(openSocialGuide)}
                            className="px-2.5 py-1 rounded-lg bg-[#1A2130] hover:bg-[#242F44] border border-[#2F3B52] text-[11px] font-semibold text-white inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                          >
                            {checkingSocialCaps ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <RefreshCw className="w-3 h-3 text-cyan-300" />
                            )}
                            <span>Verificar claves</span>
                          </button>
                        </div>
                        {socialCapsFeedback && (
                          <p
                            className={`mt-2 text-[11px] ${
                              (isFb ? socialCaps.facebookConfigured : socialCaps.tiktokConfigured)
                                ? 'text-emerald-300'
                                : 'text-amber-300'
                            }`}
                          >
                            {socialCapsFeedback}
                          </p>
                        )}
                      </li>
                    </ol>
                  </div>
                );
              })()}
            </div>
          )}
        </section>

        {/* Watermarks Section (Creator + Own Clips Page) */}
        <section
          id="marcas-de-agua"
          ref={watermarkSectionRef}
          className="rounded-2xl bg-[#121620] border border-[#222A3A] p-4 sm:p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[#1A2130] border border-[#2A3449] flex items-center justify-center shrink-0">
                <ImageIcon className="w-4 h-4 text-amber-300" />
              </div>
              <div>
                <h2 className="font-display text-sm sm:text-base font-bold text-white">
                  Marcas de agua (Creador + Mi página)
                </h2>
                <p className="text-xs text-slate-400">
                  Configura la marca de cada creador y la marca de tu propia página de clips (escala 70%, Y 1411,0). Ambas salen juntas en cada clip.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <span className="hidden sm:inline-flex items-center gap-2 text-[11px] font-medium text-slate-300">
                <span
                  className={`w-2 h-2 rounded-full ${
                    selectedWatermarkId || activePageWatermark ? 'bg-amber-400' : 'bg-slate-600'
                  }`}
                />
                {(() => {
                  const activeCreator = creatorWatermarks.find((w) => w.id === selectedWatermarkId);
                  const parts = [
                    activeCreator ? `Creador: ${activeCreator.creatorName}` : null,
                    activePageWatermark ? `Página: ${activePageWatermark.creatorName}` : null,
                  ].filter(Boolean);
                  if (parts.length > 0) return parts.join(' · ');
                  return `${creatorWatermarks.length} creador${creatorWatermarks.length === 1 ? '' : 'es'}`;
                })()}
              </span>
              <button
                type="button"
                onClick={() => setShowWatermarkSection((v) => !v)}
                className="min-h-[34px] px-3 py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#232D42] border border-[#2B354B] text-xs font-semibold text-slate-200 flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <span>
                  {showWatermarkSection
                    ? 'Ocultar'
                    : `Administrar (${creatorWatermarks.length + (pageWatermark ? 1 : 0)})`}
                </span>
                {showWatermarkSection ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>

          {showWatermarkSection && (
            <div className="space-y-4 pt-2 border-t border-[#1D2433]">
              {/* Top Card: Own Clips Page Watermark */}
              <div className="p-4 rounded-xl bg-[#0B0D11] border border-emerald-500/30 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 shrink-0" />
                    <div>
                      <h3 className="text-xs sm:text-sm font-bold text-white">
                        Marca de agua de mi página de clips
                      </h3>
                      <p className="text-[11px] text-slate-400">
                        Se agrega automáticamente junto con la marca del creador en tus clips (escala 70%, Y 1411,0 por defecto).
                      </p>
                    </div>
                  </div>
                  {pageWatermark && (
                    <button
                      type="button"
                      onClick={() => void handleTogglePageWatermarkActive()}
                      className={`min-h-[30px] px-2.5 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1.5 transition-colors ${
                        pageWatermark.isActive !== false
                          ? 'bg-emerald-500/20 border border-emerald-400/50 text-emerald-200'
                          : 'bg-[#181E2B] border border-[#2B354B] text-slate-400 hover:text-white'
                      }`}
                    >
                      {pageWatermark.isActive !== false && <Check className="w-3 h-3" />}
                      <span>
                        {pageWatermark.isActive !== false
                          ? 'Activa con creador'
                          : 'Pausada (activar)'}
                      </span>
                    </button>
                  )}
                </div>

                <input
                  ref={pageWmFileInputRef}
                  type="file"
                  accept="image/png,image/webp,image/jpeg,image/*"
                  onChange={(e) => void handleSelectPageWatermarkFile(e.target.files)}
                  className="hidden"
                />

                {pageWatermark ? (
                  editingWatermarkId === pageWatermark.id ? (
                    <form
                      onSubmit={(ev) => void handleSaveEditedWatermark(ev)}
                      className="p-3 rounded-xl bg-[#121620] border border-rose-500/50 space-y-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-white">
                          Ajustar marca de mi página de clips
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setEditWmScaleInput(String(DEFAULT_WATERMARK_SCALE_PERCENT));
                            setEditWmPosXInput(String(DEFAULT_WATERMARK_POS_X).replace('.', ','));
                            setEditWmPosYInput('1411,0');
                          }}
                          className="text-[11px] text-amber-300 hover:text-amber-200 underline underline-offset-2"
                        >
                          Restaurar 70% · X 50% · Y 1411,0
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                        <div>
                          <label className="block text-[10px] font-medium text-slate-300 mb-1">
                            Nombre de tu página
                          </label>
                          <input
                            type="text"
                            value={editWmCreatorNameInput}
                            onChange={(e) => setEditWmCreatorNameInput(e.target.value)}
                            maxLength={80}
                            className="w-full min-h-[34px] px-2.5 py-1 rounded-lg bg-[#0B0D11] border border-[#293347] text-xs text-white focus:outline-none focus:border-[#E11D48]"
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="block text-[10px] font-medium text-slate-300">
                            Escala (%)
                          </label>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={editWmScaleInput}
                            onChange={(e) => setEditWmScaleInput(e.target.value)}
                            className="w-full min-h-[34px] px-2.5 py-1 rounded-lg bg-[#0B0D11] border border-[#293347] text-xs font-mono-tabular text-white focus:outline-none focus:border-[#E11D48]"
                          />
                          <input
                            type="range"
                            min={10}
                            max={150}
                            step={1}
                            value={(() => {
                              const n = Number(editWmScaleInput.replace(',', '.'));
                              return Number.isFinite(n)
                                ? Math.max(10, Math.min(150, n))
                                : pageWatermark.scalePercent;
                            })()}
                            onChange={(e) => setEditWmScaleInput(e.target.value)}
                            aria-label="Ajustar escala marca de página"
                            className="w-full accent-emerald-400 cursor-pointer"
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="block text-[10px] font-medium text-slate-300">
                            Posición X (0–100%)
                          </label>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={editWmPosXInput}
                            onChange={(e) => setEditWmPosXInput(e.target.value)}
                            className="w-full min-h-[34px] px-2.5 py-1 rounded-lg bg-[#0B0D11] border border-[#293347] text-xs font-mono-tabular text-white focus:outline-none focus:border-[#E11D48]"
                          />
                          <input
                            type="range"
                            min={0}
                            max={100}
                            step={0.5}
                            value={(() => {
                              const n = Number(editWmPosXInput.replace(',', '.'));
                              return Number.isFinite(n)
                                ? Math.max(0, Math.min(100, n))
                                : pageWatermark.posX ?? DEFAULT_WATERMARK_POS_X;
                            })()}
                            onChange={(e) => setEditWmPosXInput(e.target.value.replace('.', ','))}
                            aria-label="Ajustar posición X marca de página"
                            className="w-full accent-emerald-400 cursor-pointer"
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="block text-[10px] font-medium text-slate-300">
                            Posición Y (0–1920)
                          </label>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={editWmPosYInput}
                            onChange={(e) => setEditWmPosYInput(e.target.value)}
                            className="w-full min-h-[34px] px-2.5 py-1 rounded-lg bg-[#0B0D11] border border-[#293347] text-xs font-mono-tabular text-white focus:outline-none focus:border-[#E11D48]"
                          />
                          <input
                            type="range"
                            min={0}
                            max={1920}
                            step={1}
                            value={(() => {
                              const n = Number(editWmPosYInput.replace(',', '.'));
                              return Number.isFinite(n)
                                ? Math.max(0, Math.min(1920, n))
                                : pageWatermark.posY;
                            })()}
                            onChange={(e) => setEditWmPosYInput(`${e.target.value},0`)}
                            aria-label="Ajustar posición Y marca de página"
                            className="w-full accent-emerald-400 cursor-pointer"
                          />
                        </div>
                      </div>

                      {editWmError && (
                        <p className="text-[11px] text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-md px-2.5 py-1">
                          {editWmError}
                        </p>
                      )}

                      <div className="flex items-center gap-2">
                        <button
                          type="submit"
                          disabled={editWmSaving}
                          className="min-h-[34px] px-3.5 py-1.5 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white flex items-center gap-1.5 transition-colors disabled:opacity-50"
                        >
                          {editWmSaving ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Check className="w-3.5 h-3.5" />
                          )}
                          <span>{editWmSaving ? 'Guardando...' : 'Guardar cambios'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={editWmSaving}
                          onClick={handleCancelEditWatermark}
                          className="min-h-[34px] px-3 py-1.5 rounded-lg bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-xs font-medium text-slate-300"
                        >
                          Cancelar
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="flex flex-col sm:flex-row sm:items-center gap-3 p-3 rounded-xl bg-[#121620] border border-[#222A3A]">
                      <div className="w-full sm:w-44 h-16 rounded-lg bg-[conic-gradient(#1f2737_90deg,#131822_90deg_180deg,#1f2737_180deg_270deg,#131822_270deg)] bg-[length:14px_14px] border border-[#232B3D] flex items-center justify-center p-2 overflow-hidden shrink-0">
                        <img
                          src={pageWatermark.imageDataUrl}
                          alt={pageWatermark.creatorName}
                          className="max-h-full max-w-full object-contain"
                        />
                      </div>

                      <div className="flex-1 min-w-0 space-y-0.5">
                        <p className="text-xs sm:text-sm font-bold text-white truncate">
                          {pageWatermark.creatorName}
                        </p>
                        <p className="text-[11px] font-mono-tabular text-emerald-300">
                          Escala {pageWatermark.scalePercent}% · Posición Y{' '}
                          {Number.isInteger(pageWatermark.posY)
                            ? `${pageWatermark.posY},0`
                            : String(pageWatermark.posY).replace('.', ',')}
                        </p>
                        <p className="text-[11px] text-slate-400">
                          {pageWatermark.isActive !== false
                            ? 'Sale en todos los clips nuevos junto con la marca del creador.'
                            : 'Pausada temporalmente al generar nuevos clips.'}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={pageWmSaving}
                          onClick={() => pageWmFileInputRef.current?.click()}
                          className="min-h-[32px] px-2.5 py-1 rounded-lg bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-[11px] font-medium text-slate-200 flex items-center gap-1 transition-colors disabled:opacity-50"
                        >
                          {pageWmSaving ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Upload className="w-3 h-3 text-emerald-300" />
                          )}
                          <span>Cambiar logo</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleStartEditWatermark(pageWatermark)}
                          className="min-h-[32px] px-2.5 py-1 rounded-lg bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-[11px] font-medium text-slate-200 flex items-center gap-1 transition-colors"
                        >
                          <Pencil className="w-3 h-3 text-amber-300" />
                          <span>Editar escala / Y</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteCreatorWatermark(pageWatermark.id)}
                          title="Eliminar marca de agua de mi página"
                          aria-label="Eliminar marca de agua de mi página"
                          className="min-h-[32px] px-2.5 py-1 rounded-lg bg-[#181E2B] hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )
                ) : (
                  <form
                    onSubmit={handleSavePageWatermark}
                    className="grid grid-cols-1 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_90px_115px_auto] gap-2.5 items-end"
                  >
                    <div>
                      <label className="block text-[11px] font-medium text-slate-300 mb-1">
                        Nombre de mi página
                      </label>
                      <input
                        type="text"
                        value={pageWmNameInput}
                        onChange={(e) => setPageWmNameInput(e.target.value)}
                        placeholder="Ej. @MiPaginaClips"
                        maxLength={80}
                        className="w-full min-h-[36px] px-3 py-1 rounded-lg bg-[#121620] border border-[#293347] text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-medium text-slate-300 mb-1">
                        Logo PNG transparente
                      </label>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => pageWmFileInputRef.current?.click()}
                          className="min-h-[36px] px-3 py-1 rounded-lg bg-[#161D2B] hover:bg-[#1F293D] border border-[#2B354B] text-xs font-semibold text-white flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <Upload className="w-3.5 h-3.5 text-emerald-300" />
                          <span>{pageWmPreviewFile ? 'Cambiar' : 'Subir logo'}</span>
                        </button>
                        {pageWmPreviewFile && (
                          <div className="w-10 h-8 rounded bg-[conic-gradient(#1f2737_90deg,#131822_90deg_180deg,#1f2737_180deg_270deg,#131822_270deg)] bg-[length:8px_8px] flex items-center justify-center overflow-hidden shrink-0 border border-[#252F42]">
                            <img
                              src={pageWmPreviewFile.dataUrl}
                              alt="Vista previa marca página"
                              className="max-w-full max-h-full object-contain"
                            />
                          </div>
                        )}
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-medium text-slate-300 mb-1">
                        Escala (%)
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={pageWmScaleInput}
                        onChange={(e) => setPageWmScaleInput(e.target.value)}
                        placeholder="70"
                        className="w-full min-h-[36px] px-2.5 py-1 rounded-lg bg-[#121620] border border-[#293347] text-xs font-mono-tabular text-white focus:outline-none focus:border-emerald-400"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-medium text-slate-300 mb-1">
                        Posición Y
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={pageWmPosYInput}
                        onChange={(e) => setPageWmPosYInput(e.target.value)}
                        placeholder="1411,0"
                        className="w-full min-h-[36px] px-2.5 py-1 rounded-lg bg-[#121620] border border-[#293347] text-xs font-mono-tabular text-white focus:outline-none focus:border-emerald-400"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={pageWmSaving}
                      className="min-h-[36px] px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 whitespace-nowrap"
                    >
                      {pageWmSaving ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Plus className="w-3.5 h-3.5" />
                      )}
                      <span>{pageWmSaving ? 'Guardando...' : 'Guardar marca'}</span>
                    </button>
                  </form>
                )}

                {pageWmError && (
                  <p className="text-[11px] text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-2.5 py-1.5">
                    {pageWmError}
                  </p>
                )}
              </div>

              {/* Creator Watermarks Grid */}
              <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,370px)_minmax(0,1fr)] gap-4">
              {/* Left: Create New Creator Watermark */}
              <form
                onSubmit={handleSaveCreatorWatermark}
                className="p-4 rounded-xl bg-[#0B0D11] border border-[#222A3A] space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white">
                    Agregar marca de agua de creador
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setWmScaleInput(String(DEFAULT_WATERMARK_SCALE_PERCENT));
                      setWmPosYInput('1411,0');
                    }}
                    className="text-[11px] text-amber-300 hover:text-amber-200 underline underline-offset-2"
                  >
                    Restaurar 70% · X 50% · Y 1411,0
                  </button>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">
                    Nombre del creador
                  </label>
                  <input
                    type="text"
                    value={wmCreatorNameInput}
                    onChange={(e) => setWmCreatorNameInput(e.target.value)}
                    placeholder="Ej. Westcol, ElMariana, Rivers..."
                    maxLength={80}
                    className="w-full min-h-[38px] px-3 py-1.5 rounded-lg bg-[#121620] border border-[#293347] text-xs sm:text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#E11D48]"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">
                    Imagen de marca de agua (PNG transparente recomendado)
                  </label>
                  <input
                    ref={wmFileInputRef}
                    type="file"
                    accept="image/png,image/webp,image/jpeg,image/*"
                    onChange={(e) => void handleSelectWatermarkFile(e.target.files)}
                    className="hidden"
                  />
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => wmFileInputRef.current?.click()}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#161D2B] hover:bg-[#1F293D] border border-[#2B354B] text-xs font-semibold text-white flex items-center gap-1.5 transition-colors whitespace-nowrap"
                    >
                      <Upload className="w-3.5 h-3.5 text-amber-300" />
                      <span>{wmPreviewFile ? 'Cambiar imagen' : 'Elegir imagen'}</span>
                    </button>
                    {wmPreviewFile ? (
                      <div className="flex-1 min-w-0 flex items-center gap-2 p-1.5 rounded-lg bg-[#121620] border border-[#252F42]">
                        <div className="w-12 h-8 rounded bg-[conic-gradient(#1f2737_90deg,#131822_90deg_180deg,#1f2737_180deg_270deg,#131822_270deg)] bg-[length:10px_10px] flex items-center justify-center overflow-hidden shrink-0">
                          <img
                            src={wmPreviewFile.dataUrl}
                            alt="Vista previa marca de agua"
                            className="max-w-full max-h-full object-contain"
                          />
                        </div>
                        <div className="min-w-0">
                          <p className="text-[11px] font-medium text-slate-200 truncate">
                            {wmPreviewFile.fileName}
                          </p>
                          <p className="text-[10px] font-mono-tabular text-slate-400">
                            {wmPreviewFile.width} × {wmPreviewFile.height} px
                          </p>
                        </div>
                      </div>
                    ) : (
                      <span className="text-[11px] text-slate-400 truncate">
                        Ningún archivo elegido
                      </span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-300 mb-1">
                      Escala (%)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={wmScaleInput}
                      onChange={(e) => setWmScaleInput(e.target.value)}
                      placeholder="70"
                      className="w-full min-h-[36px] px-3 py-1 rounded-lg bg-[#121620] border border-[#293347] text-xs font-mono-tabular text-white focus:outline-none focus:border-[#E11D48]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-300 mb-1">
                      Posición Y (base 1080×1920)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={wmPosYInput}
                      onChange={(e) => setWmPosYInput(e.target.value)}
                      placeholder="1411,0"
                      className="w-full min-h-[36px] px-3 py-1 rounded-lg bg-[#121620] border border-[#293347] text-xs font-mono-tabular text-white focus:outline-none focus:border-[#E11D48]"
                    />
                  </div>
                </div>

                {wmError && (
                  <p className="text-[11px] text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-2.5 py-1.5">
                    {wmError}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={wmSaving}
                  className="w-full min-h-[38px] px-4 py-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
                >
                  {wmSaving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Plus className="w-3.5 h-3.5" />
                  )}
                  <span>{wmSaving ? 'Guardando marca...' : 'Guardar marca de agua'}</span>
                </button>
              </form>

              {/* Right: Saved Creator Watermarks List */}
              <div className="p-4 rounded-xl bg-[#0B0D11] border border-[#222A3A] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white">
                    Marcas por creador ({creatorWatermarks.length})
                  </span>
                  {selectedWatermarkId && (
                    <button
                      type="button"
                      onClick={() => setSelectedWatermarkId('')}
                      className="text-[11px] text-slate-400 hover:text-white underline underline-offset-2"
                    >
                      Usar sin marca de creador por defecto
                    </button>
                  )}
                </div>

                {creatorWatermarks.length === 0 ? (
                  <div className="min-h-[170px] rounded-xl border border-dashed border-[#263044] flex flex-col items-center justify-center text-center px-4 py-6 gap-2">
                    <ImageIcon className="w-6 h-6 text-slate-500" />
                    <p className="text-xs font-medium text-slate-300">
                      Todavía no tienes marcas por creador guardadas
                    </p>
                    <p className="text-[11px] text-slate-400 max-w-sm">
                      Agrega la imagen de cada creador a la izquierda (escala 70%, X 50%, Y 1411,0) para seleccionarla automáticamente al generar clips con link.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {creatorWatermarks.map((wm) => {
                      const isSelected = selectedWatermarkId === wm.id;
                      const isEditing = editingWatermarkId === wm.id;
                      const formattedPosY = Number.isInteger(wm.posY)
                        ? `${wm.posY},0`
                        : String(wm.posY).replace('.', ',');
                      const formattedPosX = Number(wm.posX ?? DEFAULT_WATERMARK_POS_X).toLocaleString(
                        'es-ES',
                        { maximumFractionDigits: 2 }
                      );
                      const liveSliderScale = (() => {
                        const n = Number(editWmScaleInput.replace(',', '.'));
                        return Number.isFinite(n) ? Math.max(5, Math.min(200, n)) : wm.scalePercent;
                      })();
                      const liveSliderPosY = (() => {
                        const n = Number(editWmPosYInput.replace(',', '.'));
                        return Number.isFinite(n) ? Math.max(0, Math.min(1920, n)) : wm.posY;
                      })();
                      const liveSliderPosX = (() => {
                        const n = Number(editWmPosXInput.replace(',', '.'));
                        return Number.isFinite(n)
                          ? Math.max(0, Math.min(100, n))
                          : wm.posX ?? DEFAULT_WATERMARK_POS_X;
                      })();

                      return (
                        <div
                          key={wm.id}
                          className={`p-3 rounded-xl border flex flex-col gap-2.5 transition-colors ${
                            isEditing
                              ? 'bg-[#131824] border-rose-500/55'
                              : isSelected
                                ? 'bg-amber-500/10 border-amber-400/50'
                                : 'bg-[#121620] border-[#222A3A]'
                          }`}
                        >
                          <div className="h-16 rounded-lg bg-[conic-gradient(#1f2737_90deg,#131822_90deg_180deg,#1f2737_180deg_270deg,#131822_270deg)] bg-[length:14px_14px] border border-[#232B3D] flex items-center justify-center p-2 overflow-hidden">
                            <img
                              src={wm.imageDataUrl}
                              alt={wm.creatorName}
                              className="max-h-full max-w-full object-contain"
                            />
                          </div>

                          {isEditing ? (
                            <form
                              onSubmit={(ev) => void handleSaveEditedWatermark(ev)}
                              className="space-y-2.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] font-semibold text-white">
                                  Ajustar marca de agua
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditWmScaleInput(String(DEFAULT_WATERMARK_SCALE_PERCENT));
                                    setEditWmPosXInput(
                                      String(DEFAULT_WATERMARK_POS_X).replace('.', ',')
                                    );
                                    setEditWmPosYInput('1411,0');
                                  }}
                                  className="text-[10px] text-amber-300 hover:text-amber-200 underline underline-offset-2"
                                >
                                  70% · X 50% · Y 1411,0
                                </button>
                              </div>

                              <div>
                                <label className="block text-[10px] font-medium text-slate-300 mb-1">
                                  Creador
                                </label>
                                <input
                                  type="text"
                                  value={editWmCreatorNameInput}
                                  onChange={(e) => setEditWmCreatorNameInput(e.target.value)}
                                  maxLength={80}
                                  className="w-full min-h-[32px] px-2.5 py-1 rounded-lg bg-[#0B0D11] border border-[#293347] text-xs text-white focus:outline-none focus:border-[#E11D48]"
                                />
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                <div className="space-y-1">
                                  <label className="block text-[10px] font-medium text-slate-300">
                                    Escala (%)
                                  </label>
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    value={editWmScaleInput}
                                    onChange={(e) => setEditWmScaleInput(e.target.value)}
                                    className="w-full min-h-[32px] px-2.5 py-1 rounded-lg bg-[#0B0D11] border border-[#293347] text-xs font-mono-tabular text-white focus:outline-none focus:border-[#E11D48]"
                                  />
                                  <input
                                    type="range"
                                    min={10}
                                    max={150}
                                    step={1}
                                    value={liveSliderScale}
                                    onChange={(e) => setEditWmScaleInput(e.target.value)}
                                    aria-label="Ajustar escala"
                                    className="w-full accent-amber-400 cursor-pointer"
                                  />
                                </div>

                                <div className="space-y-1">
                                  <label className="block text-[10px] font-medium text-slate-300">
                                    Posición X (0–100%)
                                  </label>
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    value={editWmPosXInput}
                                    onChange={(e) => setEditWmPosXInput(e.target.value)}
                                    className="w-full min-h-[32px] px-2.5 py-1 rounded-lg bg-[#0B0D11] border border-[#293347] text-xs font-mono-tabular text-white focus:outline-none focus:border-[#E11D48]"
                                  />
                                  <input
                                    type="range"
                                    min={0}
                                    max={100}
                                    step={0.5}
                                    value={liveSliderPosX}
                                    onChange={(e) =>
                                      setEditWmPosXInput(e.target.value.replace('.', ','))
                                    }
                                    aria-label="Ajustar posición X"
                                    className="w-full accent-amber-400 cursor-pointer"
                                  />
                                </div>

                                <div className="space-y-1">
                                  <label className="block text-[10px] font-medium text-slate-300">
                                    Posición Y (0–1920)
                                  </label>
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    value={editWmPosYInput}
                                    onChange={(e) => setEditWmPosYInput(e.target.value)}
                                    className="w-full min-h-[32px] px-2.5 py-1 rounded-lg bg-[#0B0D11] border border-[#293347] text-xs font-mono-tabular text-white focus:outline-none focus:border-[#E11D48]"
                                  />
                                  <input
                                    type="range"
                                    min={0}
                                    max={1920}
                                    step={1}
                                    value={liveSliderPosY}
                                    onChange={(e) => setEditWmPosYInput(`${e.target.value},0`)}
                                    aria-label="Ajustar posición Y"
                                    className="w-full accent-amber-400 cursor-pointer"
                                  />
                                </div>
                              </div>

                              {editWmError && (
                                <p className="text-[10px] text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-md px-2 py-1">
                                  {editWmError}
                                </p>
                              )}

                              <div className="flex items-center gap-2 pt-0.5">
                                <button
                                  type="submit"
                                  disabled={editWmSaving}
                                  className="flex-1 min-h-[32px] px-2.5 py-1 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] text-[11px] font-semibold text-white flex items-center justify-center gap-1 transition-colors disabled:opacity-50"
                                >
                                  {editWmSaving ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <Check className="w-3 h-3" />
                                  )}
                                  <span>{editWmSaving ? 'Guardando...' : 'Guardar cambios'}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={editWmSaving}
                                  onClick={handleCancelEditWatermark}
                                  className="min-h-[32px] px-2.5 py-1 rounded-lg bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-[11px] font-medium text-slate-300 transition-colors"
                                >
                                  Cancelar
                                </button>
                              </div>
                            </form>
                          ) : (
                            <>
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="text-xs font-bold text-white truncate">
                                    {wm.creatorName}
                                  </p>
                                  <p className="text-[11px] font-mono-tabular text-slate-400">
                                    Escala {wm.scalePercent}% · X {formattedPosX}% · Y {formattedPosY}
                                  </p>
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 pt-0.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSelectedWatermarkId((prev) => (prev === wm.id ? '' : wm.id))
                                  }
                                  className={`flex-1 min-h-[32px] px-2.5 py-1 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 transition-colors ${
                                    isSelected
                                      ? 'bg-amber-400 text-slate-950'
                                      : 'bg-[#1A2130] hover:bg-[#232D42] border border-[#2B354B] text-slate-200'
                                  }`}
                                >
                                  {isSelected && <Check className="w-3 h-3" />}
                                  <span>
                                    {isSelected ? 'Activa al generar' : 'Usar por defecto'}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleStartEditWatermark(wm)}
                                  title={`Editar escala y posición Y de ${wm.creatorName}`}
                                  aria-label={`Editar escala y posición Y de ${wm.creatorName}`}
                                  className="min-h-[32px] px-2.5 py-1 rounded-lg bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-[11px] font-medium text-slate-200 flex items-center gap-1 transition-colors"
                                >
                                  <Pencil className="w-3 h-3 text-amber-300" />
                                  <span>Editar</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteCreatorWatermark(wm.id)}
                                  title={`Eliminar marca de agua de ${wm.creatorName}`}
                                  aria-label={`Eliminar marca de agua de ${wm.creatorName}`}
                                  className="min-h-[32px] px-2.5 py-1 rounded-lg bg-[#181E2B] hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 transition-colors"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
              </div>
            </div>
          )}
        </section>

        {/* Section 1: 2-Mode Clip Generator (Live/VOD AI vs Kick Community Clips) */}
        <section id="generador" className="rounded-2xl bg-[#121620] border border-[#222A3A] p-4 sm:p-6 space-y-5">
          {/* Two Alternate Workflow Selector */}
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div className="space-y-1.5 max-w-2xl">
              <h1 className="font-display text-xl sm:text-3xl font-bold tracking-tight text-white [text-wrap:balance]">
                {generatorMode === 'live-vod'
                  ? 'Saca clips automáticos del directo o VOD'
                  : 'Elige clips recientes de la comunidad en Kick y edítalos aquí'}
              </h1>
              <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                {generatorMode === 'live-vod'
                  ? 'Pega el enlace de un directo, VOD o video de Kick, Twitch o YouTube. CapaClip detecta los mejores momentos, acomoda cámara + juego y aplica tu marca de agua en MP4.'
                  : 'Explora los clips que ya sacó la gente en el canal de Kick (recientes o más vistos), escoge los que te gusten y edítalos aquí con cámara, subtítulos y marca de agua.'}
              </p>
            </div>

            <div
              role="tablist"
              aria-label="Modo de trabajo"
              className="w-full md:w-auto grid grid-cols-2 sm:inline-flex p-1 rounded-xl bg-[#0B0D11] border border-[#242D40] shrink-0 self-start"
            >
              <button
                type="button"
                role="tab"
                aria-selected={generatorMode === 'live-vod'}
                onClick={() => {
                  setGeneratorMode('live-vod');
                  setErrorMsg(null);
                }}
                className={`min-h-[38px] px-2.5 sm:px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                  generatorMode === 'live-vod'
                    ? 'bg-[#E11D48] text-white shadow-sm'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <Radio className="w-3.5 h-3.5 shrink-0" />
                <span>En vivo / VOD</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={generatorMode === 'community-clips'}
                onClick={() => {
                  setGeneratorMode('community-clips');
                  setErrorMsg(null);
                  const trimmedInput = url.trim();
                  const looksKickOrHandle =
                    trimmedInput &&
                    (/kick\.com/i.test(trimmedInput) || !/[./:]/.test(trimmedInput));
                  if (looksKickOrHandle && communityClips.length === 0) {
                    void fetchKickCommunityClips({ targetUrl: trimmedInput });
                  }
                }}
                className={`min-h-[38px] px-2.5 sm:px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                  generatorMode === 'community-clips'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <Users className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Clips de Kick</span>
              </button>
            </div>
          </div>

          <form onSubmit={handleGenerateFromLink} className="space-y-4">
            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1 flex items-center">
                <Link2 className="w-4 h-4 text-slate-400 absolute left-3.5 pointer-events-none" />
                <input
                  type="text"
                  inputMode="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder={
                    generatorMode === 'live-vod'
                      ? 'https://kick.com/streamer  o  kick.com/streamer/videos/...  o  youtube.com/watch?v=...'
                      : 'https://kick.com/streamer  o escribe el usuario del canal (ej: westcol)'
                  }
                  className="w-full min-h-[46px] pl-10 pr-11 rounded-xl bg-[#0B0D11] border border-[#293347] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#E11D48]"
                />
                {url ? (
                  <button
                    type="button"
                    onClick={() => setUrl('')}
                    className="absolute right-2.5 p-1.5 rounded-md text-slate-400 hover:text-white"
                    aria-label="Limpiar enlace"
                  >
                    <X className="w-4 h-4" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handlePasteClipboard}
                    className="absolute right-2.5 p-1.5 rounded-md text-slate-400 hover:text-white"
                    title="Pegar del portapapeles"
                    aria-label="Pegar enlace"
                  >
                    <ClipboardPaste className="w-4 h-4" />
                  </button>
                )}
              </div>

              <button
                type="submit"
                disabled={isAnalyzingLink || communityLoading}
                className={`min-h-[46px] px-5 py-2.5 rounded-xl text-sm font-semibold text-white flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                  generatorMode === 'community-clips'
                    ? 'bg-emerald-600 hover:bg-emerald-500'
                    : 'bg-[#E11D48] hover:bg-[#F43F5E]'
                }`}
              >
                {isAnalyzingLink || communityLoading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>
                      {communityLoading ? 'Buscando clips...' : 'Analizando enlace...'}
                    </span>
                  </>
                ) : generatorMode === 'community-clips' ? (
                  <>
                    <Users className="w-4 h-4" />
                    <span>Ver clips del canal</span>
                  </>
                ) : (
                  <>
                    <Wand2 className="w-4 h-4" />
                    <span>Sacar clips automáticos</span>
                  </>
                )}
              </button>
            </div>

            {/* Automatic Settings Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-3">
                {/* Format Toggle */}
                <div className="flex items-center p-1 rounded-lg bg-[#0B0D11] border border-[#222A3A]">
                  <button
                    type="button"
                    onClick={() => setOrientation('vertical')}
                    className={`min-h-[34px] flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      orientation === 'vertical'
                        ? 'bg-[#1D2432] text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Smartphone className="w-3.5 h-3.5 text-rose-400" />
                    <span>Vertical 9:16</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setOrientation('horizontal')}
                    className={`min-h-[34px] flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      orientation === 'horizontal'
                        ? 'bg-[#1D2432] text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Monitor className="w-3.5 h-3.5 text-indigo-400" />
                    <span>Horizontal 16:9</span>
                  </button>
                </div>

                {/* Quality Selector */}
                <div className="flex items-center p-1 rounded-lg bg-[#0B0D11] border border-[#222A3A]">
                  {(['1080p', '4k'] as const).map((res) => (
                    <button
                      key={res}
                      type="button"
                      onClick={() => setExportResolution(res)}
                      className={`min-h-[34px] px-3 py-1 rounded-md text-xs font-medium uppercase transition-colors whitespace-nowrap shrink-0 ${
                        exportResolution === res
                          ? 'bg-[#1D2432] text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {res}
                    </button>
                  ))}
                </div>

                {generatorMode === 'live-vod' ? (
                  <>
                    {/* Clip Count Selector */}
                    <div className="flex items-center p-1 rounded-lg bg-[#0B0D11] border border-[#222A3A]">
                      {([1, 3, 5] as const).map((cnt) => (
                        <button
                          key={cnt}
                          type="button"
                          onClick={() => setClipCount(cnt)}
                          className={`min-h-[34px] px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                            clipCount === cnt
                              ? 'bg-[#1D2432] text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {cnt === 1 ? '1 clip' : `Top ${cnt}`}
                        </button>
                      ))}
                    </div>

                    {/* Selection Criteria Selector */}
                    <div
                      className="flex items-center p-1 rounded-lg bg-[#0B0D11] border border-[#222A3A] max-w-full overflow-x-auto no-scrollbar"
                      title="Criterio para elegir los mejores momentos"
                    >
                      {(
                        [
                          { id: 'auto', label: 'Balanceado' },
                          { id: 'chat', label: 'Chat loco' },
                          { id: 'reactions', label: 'Reacciones' },
                          { id: 'action', label: 'Acción' },
                          { id: 'talk', label: 'Charla' },
                        ] as const
                      ).map((crit) => (
                        <button
                          key={crit.id}
                          type="button"
                          onClick={() => setSelectionCriteria(crit.id)}
                          className={`min-h-[34px] px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                            selectionCriteria === crit.id
                              ? 'bg-[#1D2432] text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {crit.label}
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <>
                    {/* Community Clips Sort */}
                    <div className="flex items-center p-1 rounded-lg bg-[#0B0D11] border border-[#222A3A]">
                      {(
                        [
                          { id: 'date', label: 'Recientes' },
                          { id: 'view', label: 'Más vistos' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={communityLoading}
                          onClick={() => {
                            setCommunitySort(opt.id);
                            if (url.trim()) {
                              void fetchKickCommunityClips({ sort: opt.id });
                            }
                          }}
                          className={`min-h-[34px] px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                            communitySort === opt.id
                              ? 'bg-[#1D2432] text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    {/* Community Clips Time Filter */}
                    <div className="flex items-center p-1 rounded-lg bg-[#0B0D11] border border-[#222A3A] max-w-full overflow-x-auto no-scrollbar">
                      {(
                        [
                          { id: 'day', label: 'Hoy' },
                          { id: 'week', label: 'Semana' },
                          { id: 'month', label: 'Mes' },
                          { id: 'all', label: 'Todos' },
                        ] as const
                      ).map((tf) => (
                        <button
                          key={tf.id}
                          type="button"
                          disabled={communityLoading}
                          onClick={() => {
                            setCommunityTime(tf.id);
                            if (url.trim()) {
                              void fetchKickCommunityClips({ time: tf.id });
                            }
                          }}
                          className={`min-h-[34px] px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                            communityTime === tf.id
                              ? 'bg-[#1D2432] text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {tf.label}
                        </button>
                      ))}
                    </div>
                  </>
                )}

                {/* Auto Subtitles Toggle */}
                {geminiConfigured && (
                  <label className="min-h-[38px] flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#0B0D11] border border-[#222A3A] text-xs font-medium text-slate-200 cursor-pointer whitespace-nowrap">
                    <input
                      type="checkbox"
                      checked={autoSubtitles}
                      onChange={(e) => setAutoSubtitles(e.target.checked)}
                      className="w-3.5 h-3.5 accent-[#E11D48]"
                    />
                    <span>Subtítulos por voz</span>
                  </label>
                )}

                {/* Creator + Clips-Page Watermark Picker for Link Generation */}
                {(() => {
                  const activeWm =
                    creatorWatermarks.find((w) => w.id === selectedWatermarkId) || null;
                  return (
                    <div className="flex flex-wrap items-center gap-2 max-w-full">
                      <div className="min-h-[38px] flex items-center gap-2 px-2.5 py-1 rounded-lg bg-[#0B0D11] border border-[#222A3A] max-w-full">
                        {activeWm ? (
                          <div className="w-7 h-5 rounded bg-[conic-gradient(#1f2737_90deg,#131822_90deg_180deg,#1f2737_180deg_270deg,#131822_270deg)] bg-[length:8px_8px] flex items-center justify-center overflow-hidden shrink-0">
                            <img
                              src={activeWm.imageDataUrl}
                              alt={activeWm.creatorName}
                              className="max-w-full max-h-full object-contain"
                            />
                          </div>
                        ) : (
                          <ImageIcon className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                        )}
                        <span className="text-[11px] text-slate-400 whitespace-nowrap">
                          Creador:
                        </span>
                        <select
                          value={selectedWatermarkId}
                          onChange={(e) => setSelectedWatermarkId(e.target.value)}
                          aria-label="Seleccionar marca de agua del creador"
                          className="bg-transparent text-xs font-medium text-white focus:outline-none cursor-pointer pr-1 max-w-[140px] sm:max-w-[180px]"
                        >
                          <option value="" className="bg-[#121620] text-slate-200">
                            Sin marca de creador
                          </option>
                          {creatorWatermarks.map((w) => {
                            const posYLabel = Number.isInteger(w.posY)
                              ? `${w.posY},0`
                              : String(w.posY).replace('.', ',');
                            return (
                              <option key={w.id} value={w.id} className="bg-[#121620] text-white">
                                {w.creatorName} ({w.scalePercent}% · Y {posYLabel})
                              </option>
                            );
                          })}
                        </select>
                        <button
                          type="button"
                          onClick={() => {
                            setShowWatermarkSection(true);
                            window.setTimeout(() => {
                              watermarkSectionRef.current?.scrollIntoView({
                                behavior: 'smooth',
                                block: 'start',
                              });
                            }, 40);
                          }}
                          title="Agregar o administrar marcas de agua"
                          className="text-[11px] font-medium text-amber-300 hover:text-amber-200 pl-1 border-l border-[#242C3D] whitespace-nowrap shrink-0"
                        >
                          {creatorWatermarks.length === 0 ? '+ Agregar' : 'Editar'}
                        </button>
                      </div>

                      {pageWatermark ? (
                        <button
                          type="button"
                          onClick={() => void handleTogglePageWatermarkActive()}
                          title="Activar o pausar la marca de agua de tu página de clips (sale junto con la del creador)"
                          className={`min-h-[38px] flex items-center gap-2 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
                            activePageWatermark
                              ? 'bg-emerald-500/10 border-emerald-500/45 text-emerald-200'
                              : 'bg-[#0B0D11] border-[#222A3A] text-slate-400 hover:text-white'
                          }`}
                        >
                          <div className="w-6 h-5 rounded bg-[conic-gradient(#1f2737_90deg,#131822_90deg_180deg,#1f2737_180deg_270deg,#131822_270deg)] bg-[length:8px_8px] flex items-center justify-center overflow-hidden shrink-0">
                            <img
                              src={pageWatermark.imageDataUrl}
                              alt={pageWatermark.creatorName}
                              className="max-w-full max-h-full object-contain"
                            />
                          </div>
                          <span className="whitespace-nowrap">
                            Mi página: {activePageWatermark ? 'Activa' : 'Pausada'}
                          </span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setShowWatermarkSection(true);
                            window.setTimeout(() => {
                              watermarkSectionRef.current?.scrollIntoView({
                                behavior: 'smooth',
                                block: 'start',
                              });
                            }, 40);
                          }}
                          className="min-h-[38px] px-2.5 py-1 rounded-lg bg-[#0B0D11] hover:bg-[#161C28] border border-dashed border-[#2A3449] text-[11px] font-medium text-emerald-300 whitespace-nowrap"
                        >
                          + Marca de mi página
                        </button>
                      )}
                    </div>
                  );
                })()}
              </div>

              {generatorMode === 'live-vod' && (
                <button
                  type="button"
                  onClick={() => setShowCookiesInput((s) => !s)}
                  className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200 underline underline-offset-2 whitespace-nowrap"
                >
                  <Cookie className="w-3.5 h-3.5" />
                  <span>{showCookiesInput ? 'Ocultar cookies YouTube' : 'Cookies YouTube (opcional)'}</span>
                </button>
              )}
            </div>

            <p className="text-[11px] text-slate-400 leading-relaxed">
              {generatorMode === 'live-vod'
                ? 'Qué evalúa CapaClip: mide dónde se vuelve más loco el chat del directo (velocidad de mensajes, risas y emotes), picos de voz y cambios visuales reales; empieza el clip segundos antes de la explosión del chat y descarta silencios.'
                : 'Clips recientes de la comunidad: consulta el apartado de Clips del canal en Kick, marca uno o varios clips ya sacados por la gente y edítalos aquí con cámara, videojuego, subtítulos y la marca de agua del creador.'}
            </p>

            {generatorMode === 'live-vod' && showCookiesInput && (
              <div className="p-3.5 rounded-xl bg-[#0B0D11] border border-[#252E40] space-y-2">
                <label className="block text-xs font-medium text-slate-300">
                  Cookies de YouTube en formato Netscape (solo si YouTube pide verificación)
                </label>
                <textarea
                  rows={3}
                  value={youtubeCookies}
                  onChange={(e) => setYoutubeCookies(e.target.value)}
                  placeholder="# Netscape HTTP Cookie File..."
                  className="w-full rounded-lg bg-[#121620] border border-[#252E40] p-2.5 text-xs font-mono-tabular text-slate-200 focus:outline-none focus:border-[#E11D48]"
                />
              </div>
            )}
          </form>

          {/* Non-Blocking Background Queue & Link Analysis */}
          {(isAnalyzingLink || activeJobs.length > 0) && (
            <div className="p-3.5 rounded-xl bg-indigo-500/10 border border-indigo-400/30 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Loader2 className="w-4 h-4 text-indigo-300 animate-spin shrink-0" />
                  <span className="text-xs sm:text-sm font-semibold text-indigo-100">
                    {activeJobs.length > 0
                      ? `Procesando ${activeJobs.length} clip${activeJobs.length === 1 ? '' : 's'} en segundo plano · puedes seguir editando o agregando más`
                      : 'Analizando enlace y detectando mejores momentos...'}
                  </span>
                </div>
              </div>
              {activeJobs.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-0.5">
                  {activeJobs.map((job) => (
                    <div
                      key={job.id}
                      className="px-2.5 py-1.5 rounded-lg bg-[#0B0D11]/80 border border-indigo-500/20 flex items-center justify-between gap-2 text-[11px]"
                    >
                      <span className="text-white font-medium truncate">{job.title}</span>
                      <span className="text-indigo-300 shrink-0 truncate max-w-[160px]">
                        {job.stage}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Static Host Notice (GitHub Pages without Node/FFmpeg server) */}
          {backendUnavailable && !dismissedStaticBanner && (
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-400/35 text-xs text-amber-100 flex items-start justify-between gap-3">
              <div className="space-y-1">
                <p className="font-semibold text-amber-200">
                  Modo web estática (sin servidor Node/FFmpeg conectado)
                </p>
                <p className="text-amber-100/90 leading-relaxed">
                  Estás viendo CapaClip en un hosting estático (por ejemplo GitHub Pages). La edición local de videos que subas desde tu dispositivo, marcas de agua y tu sesión en la nube funcionan aquí, pero la extracción automática desde enlaces de Kick/YouTube/Twitch y el renderizado FFmpeg en servidor requieren ejecutar el servidor Node (<code className="px-1 py-0.5 rounded bg-black/30">npm start</code>) o configurar <code className="px-1 py-0.5 rounded bg-black/30">VITE_API_BASE_URL</code>.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDismissedStaticBanner(true)}
                className="text-amber-200 hover:text-white shrink-0"
                aria-label="Cerrar aviso"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Error Feedback */}
          {errorMsg && (
            <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs sm:text-sm text-rose-200 flex items-start justify-between gap-3">
              <span>{errorMsg}</span>
              <button
                type="button"
                onClick={() => setErrorMsg(null)}
                className="text-rose-300 hover:text-white shrink-0"
                aria-label="Cerrar error"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Kick Community Clips Interactive Browser (Alternate Mode) */}
          {generatorMode === 'community-clips' && communityClips.length > 0 && (
            <div className="pt-4 border-t border-[#1E2534] space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  {communityChannelInfo?.channelAvatar ? (
                    <img
                      src={communityChannelInfo.channelAvatar}
                      alt={communityChannelInfo.channelName}
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        e.currentTarget.style.display = 'none';
                      }}
                      className="w-9 h-9 rounded-full object-cover border border-[#2A3347] shrink-0"
                    />
                  ) : (
                    <div className="w-9 h-9 rounded-full bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center shrink-0">
                      <Users className="w-4 h-4 text-emerald-400" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="font-display text-sm sm:text-base font-bold text-white truncate">
                        Clips de {communityChannelInfo?.channelName || 'Kick'}
                      </h2>
                      {communityChannelInfo?.isLive && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-[10px] font-bold text-emerald-300 uppercase">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                          En vivo
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-400 truncate">
                      {activeCommunityClips.length} pendientes · {viewedCommunityClipCount} vistos
                      {' · '}ordenados por {communitySort === 'date' ? 'más recientes' : 'más vistos'}
                      {communityChannelInfo?.liveTitle ? ` · ${communityChannelInfo.liveTitle}` : ''}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowDismissedCommunityClips((show) => !show)}
                    aria-pressed={showDismissedCommunityClips}
                    className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#232D42] border border-[#2B354B] text-xs font-medium text-slate-200 transition-colors whitespace-nowrap"
                  >
                    {showDismissedCommunityClips
                      ? 'Ocultar descartados'
                      : `Ver descartados (${dismissedCommunityClipCount})`}
                  </button>
                  <button
                    type="button"
                    onClick={handleSelectAllCommunityClips}
                    className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#232D42] border border-[#2B354B] text-xs font-medium text-slate-200 transition-colors whitespace-nowrap"
                  >
                    {displayedCommunityClips.length > 0 &&
                    displayedCommunityClips.every((clip) => selectedCommunityIds.has(clip.id))
                      ? 'Quitar selección'
                      : 'Seleccionar todos'}
                  </button>
                  <button
                    type="button"
                    disabled={selectedCommunityIds.size === 0}
                    onClick={() =>
                      handleEditCommunityClipsBatch(
                        communityClips.filter((c) => selectedCommunityIds.has(c.id))
                      )
                    }
                    className="min-h-[36px] px-4 py-1.5 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-45"
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    <span>
                      Editar seleccionados ({selectedCommunityIds.size})
                    </span>
                  </button>
                </div>
              </div>

              {displayedCommunityClips.length === 0 && (
                <p className="rounded-lg border border-[#2B354B] bg-[#0E121A] px-3 py-2 text-xs text-slate-400">
                  No hay clips pendientes. Los clips descartados siguen guardados y puedes verlos o restaurarlos.
                </p>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {displayedCommunityClips.map((clip) => {
                  const isChecked = selectedCommunityIds.has(clip.id);
                  const alreadyEdited = isCandidateAlreadyGenerated(clip, sessions);
                  const isViewed = viewedCommunityClipIds.has(clip.id) || alreadyEdited;
                  const isDismissed = dismissedCommunityClipIds.has(clip.id);
                  const relDate = formatRelativeClipDate(clip.createdAtIso);

                  return (
                    <div
                      key={clip.id}
                      className={`rounded-xl border overflow-hidden flex flex-col transition-colors ${
                        isChecked
                          ? 'bg-emerald-950/20 border-emerald-500/55'
                          : 'bg-[#0B0D11] border-[#222A3A] hover:border-[#33405A]'
                      }`}
                    >
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => toggleSelectCommunityClip(clip.id)}
                        onKeyDown={(ev) => {
                          if (ev.key === 'Enter' || ev.key === ' ') {
                            ev.preventDefault();
                            toggleSelectCommunityClip(clip.id);
                          }
                        }}
                        className="relative aspect-video bg-black cursor-pointer group overflow-hidden"
                      >
                        {clip.thumbnailUrl ? (
                          <img
                            src={clip.thumbnailUrl}
                            alt={clip.title}
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              e.currentTarget.style.display = 'none';
                            }}
                            className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center">
                            <Film className="w-6 h-6 text-slate-600" />
                          </div>
                        )}

                        <div className="absolute top-2 left-2 flex items-center gap-1.5">
                          <span
                            className={`w-5 h-5 rounded-md border flex items-center justify-center transition-colors ${
                              isChecked
                                ? 'bg-emerald-500 border-emerald-400 text-slate-950'
                                : 'bg-black/70 border-white/30 text-transparent'
                            }`}
                          >
                            <Check className="w-3.5 h-3.5 stroke-[3]" />
                          </span>
                          {alreadyEdited && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/90 text-[10px] font-bold text-slate-950">
                              Ya editado
                            </span>
                          )}
                          {isViewed && (
                            <span className="px-1.5 py-0.5 rounded bg-sky-500/90 text-[10px] font-bold text-slate-950">
                              Visto
                            </span>
                          )}
                          {isDismissed && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-200/90 text-[10px] font-bold text-slate-950">
                              Descartado
                            </span>
                          )}
                          {customCandidateLayouts[clip.id] && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-500/95 text-[10px] font-bold text-white">
                              Encuadre listo
                            </span>
                          )}
                        </div>

                        <div className="absolute top-2 right-2">
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              void handlePreviewCandidate(clip, 'community');
                            }}
                            title="Reproducir clip antes de editarlo"
                            aria-label={`Reproducir ${clip.title}`}
                            className="px-2 py-1 rounded-lg bg-black/80 hover:bg-[#E11D48] border border-white/20 text-[11px] font-semibold text-white inline-flex items-center gap-1 transition-colors shadow"
                          >
                            <Play className="w-3 h-3 fill-current" />
                            <span>Ver</span>
                          </button>
                        </div>

                        <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between gap-2 text-[11px] font-mono-tabular text-white">
                          {typeof clip.views === 'number' && clip.views > 0 ? (
                            <span className="px-1.5 py-0.5 rounded bg-black/75 inline-flex items-center gap-1">
                              <Eye className="w-3 h-3 text-slate-300" />
                              {clip.views.toLocaleString()}
                            </span>
                          ) : (
                            <span />
                          )}
                          <span className="px-1.5 py-0.5 rounded bg-black/80">
                            {formatDurationBadge(clip.duration)}
                          </span>
                        </div>
                      </div>

                      <div className="p-3 flex-1 flex flex-col gap-2.5">
                        <div className="space-y-1">
                          <p className="text-xs font-bold text-white line-clamp-2 leading-snug">
                            {clip.title}
                          </p>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400">
                            {clip.creatorName && (
                              <span className="text-emerald-300/90 font-medium truncate">
                                por @{clip.creatorName}
                              </span>
                            )}
                            {relDate && (
                              <span className="inline-flex items-center gap-1">
                                <Clock className="w-3 h-3" />
                                {relDate}
                              </span>
                            )}
                            {clip.categoryName && (
                              <span className="truncate">{clip.categoryName}</span>
                            )}
                          </div>
                        </div>

                        <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-1">
                          {!isViewed && (
                            <button
                              type="button"
                              onClick={() => markCommunityClipViewed(clip.id)}
                              title="Marcar como visto sin abrirlo"
                              className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-xs font-semibold text-slate-200 hover:text-white flex items-center justify-center gap-1 transition-colors"
                            >
                              <Eye className="w-3.5 h-3.5 text-sky-400" />
                              <span>Marcar visto</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              isDismissed
                                ? restoreCommunityClip(clip.id)
                                : markCommunityClipDismissed(clip.id)
                            }
                            title={
                              isDismissed
                                ? 'Restaurar este clip a la lista pendiente'
                                : 'Ocultar de pendientes sin eliminarlo de Kick'
                            }
                            className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-xs font-semibold text-slate-200 hover:text-white flex items-center justify-center gap-1 transition-colors"
                          >
                            {isDismissed ? (
                              <RotateCcw className="w-3.5 h-3.5 text-emerald-400" />
                            ) : (
                              <X className="w-3.5 h-3.5 text-slate-400" />
                            )}
                            <span>{isDismissed ? 'Restaurar' : 'Descartar'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handlePreviewCandidate(clip, 'community')}
                            title="Reproducir antes de editar"
                            className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-xs font-semibold text-slate-200 hover:text-white flex items-center justify-center gap-1 transition-colors"
                          >
                            <Play className="w-3.5 h-3.5 text-emerald-400 fill-current" />
                            <span>Ver</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleOpenCandidateFraming(clip, 'community')}
                            title="Elegir encuadre personalizado antes de editar (Cámara, Juego o Varios)"
                            className={`min-h-[34px] px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1 transition-colors ${
                              customCandidateLayouts[clip.id]
                                ? 'bg-rose-500/20 border-rose-500/60 text-rose-200 hover:bg-rose-500/30'
                                : 'bg-[#181E2B] hover:bg-[#232D42] border-[#2B354B] text-slate-200 hover:text-white'
                            }`}
                          >
                            <Crop className="w-3.5 h-3.5 text-rose-400" />
                            <span>Encuadrar</span>
                          </button>
                          <button
                            type="button"
                            disabled={downloadingCandidateId === clip.id}
                            onClick={() => void handleDownloadCandidateOriginal(clip)}
                            title="Descargar clip original (.mp4)"
                            aria-label={`Descargar clip original ${clip.title}`}
                            className="min-h-[34px] px-2.5 py-1.5 rounded-lg bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-xs font-semibold text-slate-200 hover:text-white flex items-center justify-center gap-1 transition-colors disabled:opacity-60"
                          >
                            {downloadingCandidateId === clip.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
                            ) : (
                              <Download className="w-3.5 h-3.5 text-sky-400" />
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={pendingCandidateIds.has(clip.id)}
                            onClick={() => handleEditCommunityClipsBatch([clip])}
                            className="flex-1 min-h-[34px] px-3 py-1.5 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white flex items-center justify-center gap-1.5 transition-colors disabled:opacity-65"
                          >
                            {pendingCandidateIds.has(clip.id) ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>En cola...</span>
                              </>
                            ) : (
                              <>
                                <Wand2 className="w-3.5 h-3.5" />
                                <span>Editar</span>
                              </>
                            )}
                          </button>
                          {clip.clipWebUrl && (
                            <a
                              href={clip.clipWebUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              title="Abrir clip original en Kick"
                              className="min-h-[34px] px-2.5 rounded-lg bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-slate-300 hover:text-white flex items-center justify-center transition-colors"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {communityNextCursor && (
                <div className="flex justify-center pt-1">
                  <button
                    type="button"
                    disabled={communityLoadingMore}
                    onClick={() =>
                      void fetchKickCommunityClips({
                        cursor: communityNextCursor,
                        append: true,
                      })
                    }
                    className="min-h-[38px] px-4 py-2 rounded-xl bg-[#1A2130] hover:bg-[#232D42] border border-[#2B354B] text-xs font-semibold text-white flex items-center gap-2 transition-colors disabled:opacity-50"
                  >
                    {communityLoadingMore ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {communityLoadingMore ? 'Cargando más clips...' : 'Cargar más clips de Kick'}
                    </span>
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Storage Space Bar (Total Disk Space, Free Space & Saved Clips Footprint) */}
        {storageStats && (() => {
          const total = Math.max(1, storageStats.diskTotalBytes);
          const free = Math.max(0, storageStats.diskFreeBytes);
          const usedPct = Math.min(100, Math.max(0, ((total - free) / total) * 100));
          const appClipsTotalBytes =
            storageStats.renderedClipsBytes + storageStats.sourceClipsBytes;
          return (
            <section
              aria-label="Espacio de almacenamiento"
              className="rounded-2xl border border-[#222A3A] bg-[#121620] px-4 py-3 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-[#181E2B] border border-[#252E40] flex items-center justify-center text-sky-400 shrink-0">
                  <HardDrive className="w-4 h-4" />
                </div>
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
                    <span className="font-semibold text-white">
                      Espacio general: {formatStorageBytes(storageStats.diskTotalBytes)}
                    </span>
                    <span className="font-semibold text-emerald-400">
                      Queda libre: {formatStorageBytes(storageStats.diskFreeBytes)}
                    </span>
                    <span className="text-slate-300">
                      Tus clips guardados:{' '}
                      {formatStorageBytes(
                        Math.max(appClipsTotalBytes, vaultStats?.totalBytes || 0)
                      )}{' '}
                      (
                      {Math.max(
                        storageStats.renderedClipsCount,
                        vaultStats?.renderedCount || 0
                      )}{' '}
                      listos para ver sin re-renderizar)
                    </span>
                  </div>
                  <div className="flex items-center gap-2 max-w-md">
                    <div className="flex-1 h-1.5 rounded-full bg-[#0B0D11] overflow-hidden border border-[#1E2534]">
                      <div
                        className="h-full bg-gradient-to-r from-sky-500 to-emerald-400 rounded-full transition-all"
                        style={{ width: `${Math.max(1.5, usedPct)}%` }}
                      />
                    </div>
                    <span className="text-[10px] font-mono-tabular text-slate-400 shrink-0">
                      {usedPct.toFixed(1)}% usado
                    </span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                disabled={loadingStorageStats}
                onClick={() => void fetchStorageStats()}
                title="Actualizar espacio disponible"
                className="min-h-[32px] px-3 py-1 rounded-lg bg-[#181E2B] hover:bg-[#232D42] border border-[#252E40] text-[11px] font-medium text-slate-300 flex items-center gap-1.5 transition-colors shrink-0 disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3 h-3 ${loadingStorageStats ? 'animate-spin' : ''}`}
                />
                <span>Actualizar espacio</span>
              </button>
            </section>
          );
        })()}

        {/* Section 2: Newly Generated Clips & Persisted LocalStorage Sessions */}
        {sessions.length > 0 && (() => {
          const renderSessionCard = (
            sess: GeneratedClipSession,
            idx: number,
            isFresh: boolean
          ) => {
            const cardOrientation: AspectOrientation = sess.renderedOrientation || orientation;
            const sessLayers =
              cardOrientation === 'vertical' ? sess.layersVertical : sess.layersHorizontal;
            const isRecovering = recoveringSessionIds.has(sess.id);
            const isExpired = sess.mediaAvailable === false && !isRecovering;
            const isCheckingAvailability =
              !isRecovering &&
              sess.mediaAvailable === undefined &&
              !sess.isRendering &&
              !sess.renderedUrl?.startsWith('blob:') &&
              !sess.rawMediaUrl?.startsWith('blob:');
            const isUpToDateMp4 =
              !isExpired &&
              !isCheckingAvailability &&
              Boolean(sess.renderedUrl) &&
              !sess.isRendering;
            const matchesGlobalFormat =
              (!sess.renderedOrientation || sess.renderedOrientation === orientation) &&
              (!sess.renderedResolution || sess.renderedResolution === exportResolution);

            const ytUpload =
              sess.uploads?.youtube ||
              (sess.youtubeUploadUrl
                ? {
                    platform: 'youtube' as const,
                    uploadedAt: sess.createdAt,
                    postId: sess.youtubeVideoId,
                    postUrl: sess.youtubeUploadUrl,
                    statusLabel: 'Subido',
                  }
                : undefined);
            const ttUpload = ENABLE_TIKTOK_AND_FACEBOOK ? sess.uploads?.tiktok : undefined;
            const fbUpload = ENABLE_TIKTOK_AND_FACEBOOK ? sess.uploads?.facebook : undefined;
            const uploadedCount = [ytUpload, ttUpload, fbUpload].filter(Boolean).length;
            const isPublishedAnywhere = uploadedCount > 0;
            const isSessionSelected = selectedSessionIds.has(sess.id);

            return (
              <article
                key={sess.id}
                className={`rounded-2xl border p-3.5 sm:p-4 flex flex-col gap-3.5 transition-colors ${
                  isSessionSelected
                    ? 'bg-rose-950/20 border-rose-500/70 ring-1 ring-rose-500/35'
                    : isPublishedAnywhere
                      ? 'bg-gradient-to-b from-emerald-950/35 via-[#121620] to-[#121620] border-emerald-500/65 shadow-[0_0_0_1px_rgba(16,185,129,0.25)]'
                      : 'bg-[#121620] border-[#222A3A]'
                }`}
              >
                {/* Selection Checkbox, Publication State & Platform Status Strip */}
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#1E2534]">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => toggleSelectSession(sess.id)}
                      aria-label={isSessionSelected ? 'Quitar clip de selección' : 'Seleccionar clip para edición en lote'}
                      title="Seleccionar para editar varios clips al tiempo"
                      className={`w-5 h-5 rounded-md border flex items-center justify-center transition-colors shrink-0 ${
                        isSessionSelected
                          ? 'bg-[#E11D48] border-rose-400 text-white'
                          : 'bg-[#0B0D11] border-[#313B52] text-transparent hover:border-slate-400'
                      }`}
                    >
                      <Check className="w-3.5 h-3.5 stroke-[3]" />
                    </button>
                    <span
                      className={`text-[11px] font-semibold flex items-center gap-1.5 ${
                        isPublishedAnywhere ? 'text-emerald-400' : 'text-slate-400'
                      }`}
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${
                          isPublishedAnywhere ? 'bg-emerald-400' : 'bg-slate-600'
                        }`}
                      />
                      {isPublishedAnywhere
                        ? ENABLE_TIKTOK_AND_FACEBOOK
                          ? `Publicado (${uploadedCount}/3 redes)`
                          : 'Publicado en YouTube'
                        : 'Sin publicar'}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {(
                      [
                        {
                          id: 'youtube' as const,
                          label: 'YT',
                          record: ytUpload,
                          activeClass:
                            'bg-red-500/20 border-red-500/50 text-red-300 hover:bg-red-500/30',
                        },
                        {
                          id: 'tiktok' as const,
                          label: 'TikTok',
                          record: ttUpload,
                          activeClass:
                            'bg-cyan-500/20 border-cyan-400/50 text-cyan-200 hover:bg-cyan-500/30',
                        },
                        {
                          id: 'facebook' as const,
                          label: 'FB',
                          record: fbUpload,
                          activeClass:
                            'bg-blue-500/20 border-blue-400/50 text-blue-200 hover:bg-blue-500/30',
                        },
                      ] as const
                    )
                      .filter((plat) => ENABLE_TIKTOK_AND_FACEBOOK || plat.id === 'youtube')
                      .map((plat) =>
                      plat.record?.postUrl ? (
                        <a
                          key={plat.id}
                          href={plat.record.postUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={`Publicado en ${plat.label} · abrir publicación`}
                          className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold inline-flex items-center gap-1 transition-colors ${plat.activeClass}`}
                        >
                          <Check className="w-2.5 h-2.5" />
                          <span>{plat.label}</span>
                        </a>
                      ) : (
                        <button
                          key={plat.id}
                          type="button"
                          disabled={!sess.renderedClipId || isExpired}
                          onClick={() => openPublishModal(sess, plat.id)}
                          title={`Subir este clip a ${plat.label}`}
                          className="px-2 py-0.5 rounded-md border border-[#242C3D] bg-[#0E121B] hover:border-[#39455E] text-[10px] font-medium text-slate-400 hover:text-slate-200 transition-colors disabled:opacity-40"
                        >
                          {plat.label}
                        </button>
                      )
                    )}
                  </div>
                </div>
                {/* Live Video Preview Frame */}
                <div className="w-full flex justify-center bg-[#080A0E] rounded-xl border border-[#1E2534] overflow-hidden relative">
                  {isRecovering ? (
                    <div
                      className={`relative w-full flex flex-col items-center justify-center gap-3 bg-black px-4 text-center ${
                        cardOrientation === 'vertical'
                          ? 'max-w-[320px] aspect-[9/16] max-h-[460px]'
                          : 'aspect-video'
                      }`}
                    >
                      {sess.thumbnailUrl && (
                        <img
                          src={sess.thumbnailUrl}
                          alt={sess.title}
                          referrerPolicy="no-referrer"
                          onError={(e) => {
                            e.currentTarget.style.display = 'none';
                          }}
                          className="absolute inset-0 w-full h-full object-cover opacity-25"
                        />
                      )}
                      <div className="relative z-10 flex flex-col items-center gap-2">
                        <Loader2 className="w-7 h-7 text-[#E11D48] animate-spin" />
                        <span className="text-xs font-semibold text-white">
                          Restaurando clip guardado...
                        </span>
                        <span className="text-[11px] text-slate-300 max-w-[230px]">
                          Recuperando el MP4 y guardándolo de forma permanente.
                        </span>
                      </div>
                    </div>
                  ) : isExpired ? (
                    <div
                      className={`relative w-full flex flex-col items-center justify-center gap-3 bg-black px-4 text-center ${
                        cardOrientation === 'vertical'
                          ? 'max-w-[320px] aspect-[9/16] max-h-[460px]'
                          : 'aspect-video'
                      }`}
                    >
                      {sess.thumbnailUrl && (
                        <img
                          src={sess.thumbnailUrl}
                          alt={sess.title}
                          referrerPolicy="no-referrer"
                          onError={(e) => {
                            e.currentTarget.style.display = 'none';
                          }}
                          className="absolute inset-0 w-full h-full object-cover opacity-25"
                        />
                      )}
                      <div className="relative z-10 flex flex-col items-center gap-2">
                        <Film className="w-7 h-7 text-slate-400" />
                        <span className="text-xs font-semibold text-white">
                          Clip en historial
                        </span>
                        <span className="text-[11px] text-slate-300 max-w-[230px]">
                          {sess.sourceCandidate
                            ? 'No se pudo recuperar automáticamente desde el enlace origen. Pulsa Regenerar MP4.'
                            : 'Este video subido antes de la actualización no quedó guardado localmente.'}
                        </span>
                      </div>
                    </div>
                  ) : isCheckingAvailability ? (
                    <div
                      className={`relative w-full flex flex-col items-center justify-center gap-3 bg-black px-4 text-center ${
                        cardOrientation === 'vertical'
                          ? 'max-w-[320px] aspect-[9/16] max-h-[460px]'
                          : 'aspect-video'
                      }`}
                    >
                      {sess.thumbnailUrl && (
                        <img
                          src={sess.thumbnailUrl}
                          alt={sess.title}
                          referrerPolicy="no-referrer"
                          onError={(e) => {
                            e.currentTarget.style.display = 'none';
                          }}
                          className="absolute inset-0 w-full h-full object-cover opacity-25"
                        />
                      )}
                      <div className="relative z-10 flex flex-col items-center gap-2">
                        <Loader2 className="w-6 h-6 text-slate-300 animate-spin" />
                        <span className="text-xs font-medium text-slate-200">
                          Comprobando clip...
                        </span>
                      </div>
                    </div>
                  ) : sess.renderedUrl && !sess.isRendering ? (
                    <video
                      key={sess.id}
                      src={sess.renderedUrl}
                      controls
                      playsInline
                      preload="metadata"
                      poster={sess.thumbnailUrl}
                      onError={(e) => {
                        if (e.currentTarget.error?.code === 1) return;
                        void getVaultClipBlob(
                          buildRenderedVaultKeys({
                            sessionId: sess.id,
                            renderedClipId: sess.renderedClipId,
                          })
                        ).then((vaultBlob) => {
                          if (vaultBlob && vaultBlob.size > 0 && !sess.renderedUrl?.startsWith('blob:')) {
                            const objUrl = URL.createObjectURL(vaultBlob);
                            renderedUrlsRef.current.add(objUrl);
                            setSessions((prev) =>
                              prev.map((item) =>
                                item.id === sess.id
                                  ? {
                                      ...item,
                                      mediaAvailable: true,
                                      renderedUrl: objUrl,
                                      renderedSizeBytes: vaultBlob.size,
                                    }
                                  : item
                              )
                            );
                            return;
                          }
                          setSessions((prev) =>
                            prev.map((item) =>
                              item.id === sess.id
                                ? {
                                    ...item,
                                    mediaAvailable: false,
                                    renderedUrl: undefined,
                                    rawMediaUrl: undefined,
                                  }
                                : item
                            )
                          );
                        });
                      }}
                      className={
                        cardOrientation === 'vertical'
                          ? 'w-full max-w-[320px] aspect-[9/16] max-h-[460px] object-contain bg-black'
                          : 'w-full aspect-video object-contain bg-black'
                      }
                    />
                  ) : sess.isRendering ? (
                    <div
                      className={`relative w-full flex flex-col items-center justify-center gap-3 bg-black ${
                        cardOrientation === 'vertical'
                          ? 'max-w-[320px] aspect-[9/16] max-h-[460px]'
                          : 'aspect-video'
                      }`}
                    >
                      {sess.thumbnailUrl && (
                        <img
                          src={sess.thumbnailUrl}
                          alt={sess.title}
                          referrerPolicy="no-referrer"
                          onError={(e) => {
                            e.currentTarget.style.display = 'none';
                          }}
                          className="absolute inset-0 w-full h-full object-cover opacity-25"
                        />
                      )}
                      <div className="relative z-10 flex flex-col items-center gap-2 px-4 text-center">
                        <Loader2 className="w-7 h-7 text-[#E11D48] animate-spin" />
                        <span className="text-xs font-semibold text-white">
                          Renderizando MP4 {exportResolution.toUpperCase()}...
                        </span>
                        <span className="text-[11px] text-slate-300">
                          Acomodando cámara y videojuego
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="w-full p-2">
                      <AutoClipPlayer
                        layers={sessLayers}
                        orientation={cardOrientation}
                        duration={sess.duration}
                      />
                    </div>
                  )}
                </div>

                {/* Title, Selection Reason & Real Creation Metadata */}
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    {editingTitleId === sess.id ? (
                      <form
                        onSubmit={(ev) => {
                          ev.preventDefault();
                          handleSaveEditedTitle(sess.id);
                        }}
                        className="flex-1 flex items-center gap-1.5 min-w-0"
                      >
                        <input
                          type="text"
                          value={editingTitleValue}
                          onChange={(e) => setEditingTitleValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') handleCancelEditTitle();
                          }}
                          autoFocus
                          maxLength={70}
                          className="flex-1 min-w-0 px-2.5 py-1 rounded-lg bg-[#0B0D11] border border-[#E11D48] text-xs sm:text-sm font-semibold text-white focus:outline-none"
                        />
                        <button
                          type="submit"
                          className="p-1.5 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] text-white shrink-0"
                          title="Guardar título"
                          aria-label="Guardar título"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={handleCancelEditTitle}
                          className="p-1.5 rounded-lg bg-[#181E2B] hover:bg-[#232D42] text-slate-300 shrink-0"
                          title="Cancelar edición"
                          aria-label="Cancelar edición"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </form>
                    ) : (
                      <div className="flex items-start gap-1.5 min-w-0 flex-1">
                        <h3 className="font-display text-sm sm:text-base font-bold text-white leading-snug line-clamp-2">
                          #{idx + 1} · {sess.title}
                        </h3>
                        <button
                          type="button"
                          onClick={() => handleStartEditTitle(sess)}
                          className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-[#1A2130] shrink-0 mt-0.5 transition-colors"
                          title="Editar título del clip"
                          aria-label="Editar título del clip"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                    <span className="text-xs font-mono-tabular text-slate-400 shrink-0 pt-0.5">
                      {formatDurationBadge(sess.duration)}
                    </span>
                  </div>

                  {(sess.selectionReason || sess.sourceCandidate?.reason) && (
                    <p className="text-xs text-slate-200 leading-snug">
                      <span className="text-rose-400 font-medium">Por qué se eligió: </span>
                      {sess.selectionReason || sess.sourceCandidate?.reason}
                    </p>
                  )}

                  <p className="text-[11px] text-slate-400 truncate">
                    <span className={isFresh ? 'text-emerald-400 font-medium' : 'text-slate-300'}>
                      {formatCreatedLabel(sess.createdAt, isFresh)}
                    </span>
                    {' · '}
                    {sess.layout.reason} · {cardOrientation === 'vertical' ? '9:16' : '16:9'} ·{' '}
                    {(sess.renderedResolution || exportResolution).toUpperCase()}
                    {sess.renderedSizeBytes
                      ? ` · ${formatStorageBytes(sess.renderedSizeBytes)}`
                      : ''}
                  </p>

                  {(creatorWatermarks.length > 0 || sess.watermarkCreatorName || pageWatermark || sess.pageWatermarkId) && (() => {
                    const matchedWm = sess.watermarkId
                      ? creatorWatermarks.find((w) => w.id === sess.watermarkId) || null
                      : null;
                    const hasPageApplied = Boolean(sess.pageWatermarkId);
                    return (
                      <div className="space-y-1.5 pt-1">
                        {(creatorWatermarks.length > 0 || sess.watermarkCreatorName) && (
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-[11px] text-slate-400 flex items-center gap-1 shrink-0">
                              <ImageIcon className="w-3 h-3 text-amber-300" />
                              <span>Creador:</span>
                            </span>
                            <select
                              value={sess.watermarkId || ''}
                              disabled={sess.isRendering || isExpired}
                              onChange={(e) =>
                                void handleApplyWatermarkToSession(sess.id, e.target.value)
                              }
                              aria-label="Cambiar marca de agua del creador"
                              className="flex-1 min-w-0 px-2 py-1 rounded-lg bg-[#0B0D11] border border-[#242C3D] text-[11px] text-slate-200 focus:outline-none focus:border-amber-400 disabled:opacity-50"
                            >
                              <option value="">Sin marca de creador</option>
                              {sess.watermarkId &&
                                !creatorWatermarks.some((w) => w.id === sess.watermarkId) && (
                                  <option value={sess.watermarkId}>
                                    {sess.watermarkCreatorName || 'Marca aplicada'} (guardada en clip)
                                  </option>
                                )}
                              {creatorWatermarks.map((w) => (
                                <option key={w.id} value={w.id}>
                                  {w.creatorName} ({w.scalePercent}% · Y{' '}
                                  {Number.isInteger(w.posY)
                                    ? `${w.posY},0`
                                    : String(w.posY).replace('.', ',')}
                                  )
                                </option>
                              ))}
                            </select>
                            {matchedWm && (
                              <button
                                type="button"
                                disabled={sess.isRendering}
                                onClick={() => {
                                  setShowWatermarkSection(true);
                                  handleStartEditWatermark(matchedWm);
                                  window.setTimeout(() => {
                                    watermarkSectionRef.current?.scrollIntoView({
                                      behavior: 'smooth',
                                      block: 'start',
                                    });
                                  }, 50);
                                }}
                                title="Editar escala y posición Y de esta marca"
                                aria-label="Editar escala y posición Y de esta marca"
                                className="px-2 py-1 rounded-lg bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-[11px] font-medium text-amber-300 hover:text-amber-200 flex items-center gap-1 shrink-0 transition-colors disabled:opacity-50"
                              >
                                <Pencil className="w-3 h-3" />
                                <span>Ajustar</span>
                              </button>
                            )}
                          </div>
                        )}

                        {(pageWatermark || sess.pageWatermarkId) && (
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-[11px] text-slate-400 flex items-center gap-1 shrink-0">
                              <span
                                className={`w-2 h-2 rounded-full ${
                                  hasPageApplied ? 'bg-emerald-400' : 'bg-slate-600'
                                }`}
                              />
                              <span>Mi página:</span>
                            </span>
                            <button
                              type="button"
                              disabled={sess.isRendering || isExpired || (!hasPageApplied && !pageWatermark)}
                              onClick={() => void handleToggleSessionPageWatermark(sess.id)}
                              className={`flex-1 min-w-0 px-2 py-1 rounded-lg border text-[11px] font-medium text-left truncate transition-colors disabled:opacity-50 ${
                                hasPageApplied
                                  ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-200'
                                  : 'bg-[#0B0D11] border-[#242C3D] text-slate-400 hover:text-white'
                              }`}
                            >
                              {hasPageApplied
                                ? `${pageWatermark?.creatorName || sess.pageWatermarkName || 'Mi página'} (Activa · quitar)`
                                : `Incluir ${pageWatermark?.creatorName || 'marca de mi página'}`}
                            </button>
                            {pageWatermark && (
                              <button
                                type="button"
                                disabled={sess.isRendering}
                                onClick={() => {
                                  setShowWatermarkSection(true);
                                  handleStartEditWatermark(pageWatermark);
                                  window.setTimeout(() => {
                                    watermarkSectionRef.current?.scrollIntoView({
                                      behavior: 'smooth',
                                      block: 'start',
                                    });
                                  }, 50);
                                }}
                                title="Ajustar escala y posición Y de la marca de mi página"
                                aria-label="Ajustar escala y posición Y de la marca de mi página"
                                className="px-2 py-1 rounded-lg bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-[11px] font-medium text-emerald-300 hover:text-emerald-200 flex items-center gap-1 shrink-0 transition-colors disabled:opacity-50"
                              >
                                <Pencil className="w-3 h-3" />
                                <span>Ajustar</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>

                {/* 1-Click Automatic Camera Corner Presets for This Clip */}
                {!isExpired && (
                  <div className="space-y-2 pt-2 border-t border-[#1E2534]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-slate-400">
                        Posición de cámara
                      </span>
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          disabled={sess.isRendering}
                          onClick={() => handleOpenSessionFraming(sess.id)}
                          className="text-[11px] font-semibold text-emerald-300 hover:text-emerald-200 flex items-center gap-1 disabled:opacity-50"
                        >
                          <Crop className="w-3 h-3" />
                          <span>Encuadre manual</span>
                        </button>
                        <button
                          type="button"
                          disabled={sess.isRendering}
                          onClick={() => void applyLayoutModeToSession(sess.id, { kind: 'auto' })}
                          className="text-[11px] font-medium text-rose-400 hover:text-rose-300 flex items-center gap-1 disabled:opacity-50"
                        >
                          <Sparkles className="w-3 h-3" />
                          <span>Re-detectar</span>
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { label: 'Sup. Izq', action: { kind: 'quadrant', quadrant: 'top-left' } },
                          { label: 'Sup. Der', action: { kind: 'quadrant', quadrant: 'top-right' } },
                          { label: 'Inf. Izq', action: { kind: 'quadrant', quadrant: 'bottom-left' } },
                          { label: 'Inf. Der', action: { kind: 'quadrant', quadrant: 'bottom-right' } },
                          { label: 'Solo Juego', action: { kind: 'game-only' } },
                          { label: 'Solo Cámara', action: { kind: 'full-cam' } },
                        ] as const
                      ).map((preset) => {
                        const isActive =
                          (preset.action.kind === 'quadrant' &&
                            sess.layout.layoutType === 'cam-corner' &&
                            sess.layout.quadrant === preset.action.quadrant) ||
                          preset.action.kind === sess.layout.layoutType;
                        return (
                          <button
                            key={preset.label}
                            type="button"
                            disabled={sess.isRendering}
                            onClick={() => void applyLayoutModeToSession(sess.id, preset.action)}
                            className={`min-h-[32px] px-2 py-1 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap truncate disabled:opacity-50 ${
                              isActive
                                ? 'bg-[#E11D48] text-white'
                                : 'bg-[#181E2B] hover:bg-[#222A3C] text-slate-300'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        disabled={sess.isRendering}
                        onClick={() =>
                          void applyLayoutModeToSession(sess.id, {
                            kind: 'dual-cam',
                            splitMode: 'side-by-side',
                          })
                        }
                        className={`col-span-3 min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 ${
                          sess.layout.layoutType === 'dual-cam' ||
                          sess.layout.layoutType === 'multi-cam'
                            ? 'bg-[#E11D48] text-white'
                            : 'bg-[#181E2B] hover:bg-[#222A3C] text-slate-200 border border-[#252E42]'
                        }`}
                      >
                        <Users className="w-3.5 h-3.5 shrink-0" />
                        <span>2 Personas / Varias cámaras (Arriba y Abajo)</span>
                      </button>
                    </div>

                    {sess.layout.layoutType === 'dual-cam' && (
                      <div className="grid grid-cols-4 gap-1 pt-0.5">
                        <button
                          type="button"
                          disabled={sess.isRendering}
                          onClick={() =>
                            void applyLayoutModeToSession(sess.id, {
                              kind: 'dual-cam',
                              splitMode: 'side-by-side',
                            })
                          }
                          title="Dividir pantalla izquierda arriba y derecha abajo"
                          className="min-h-[28px] px-1.5 py-1 rounded-md bg-[#131924] hover:bg-[#1E2738] border border-[#263147] text-[10px] font-medium text-slate-300 truncate disabled:opacity-50"
                        >
                          Izq / Der
                        </button>
                        <button
                          type="button"
                          disabled={sess.isRendering}
                          onClick={() =>
                            void applyLayoutModeToSession(sess.id, {
                              kind: 'dual-cam',
                              splitMode: 'top-corners',
                            })
                          }
                          title="2 cámaras superiores (Sup. Izq arriba y Sup. Der abajo)"
                          className="min-h-[28px] px-1.5 py-1 rounded-md bg-[#131924] hover:bg-[#1E2738] border border-[#263147] text-[10px] font-medium text-slate-300 truncate disabled:opacity-50"
                        >
                          2 Sup.
                        </button>
                        <button
                          type="button"
                          disabled={sess.isRendering}
                          onClick={() =>
                            void applyLayoutModeToSession(sess.id, {
                              kind: 'dual-cam',
                              splitMode: 'bottom-corners',
                            })
                          }
                          title="2 cámaras inferiores (Inf. Izq arriba e Inf. Der abajo)"
                          className="min-h-[28px] px-1.5 py-1 rounded-md bg-[#131924] hover:bg-[#1E2738] border border-[#263147] text-[10px] font-medium text-slate-300 truncate disabled:opacity-50"
                        >
                          2 Inf.
                        </button>
                        <button
                          type="button"
                          disabled={sess.isRendering}
                          onClick={() =>
                            void applyLayoutModeToSession(sess.id, { kind: 'swap-dual-cam' })
                          }
                          title="Intercambiar persona de arriba con la de abajo"
                          className="min-h-[28px] px-1.5 py-1 rounded-md bg-[#131924] hover:bg-[#1E2738] border border-[#263147] text-[10px] font-semibold text-rose-300 flex items-center justify-center gap-1 truncate disabled:opacity-50"
                        >
                          <ArrowUpDown className="w-3 h-3 shrink-0" />
                          <span>Invertir</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Error Notice & Retry */}
                {sess.renderError && !isExpired && (
                  <div
                    className={`p-2.5 rounded-lg border text-[11px] flex items-center justify-between gap-2 ${
                      sess.rawMediaUrl
                        ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                        : 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                    }`}
                  >
                    <span className="truncate" title={sess.renderError}>
                      {sess.rawMediaUrl
                        ? 'Clip listo para ver y descargar · falta compilar el MP4 final'
                        : sess.renderError}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void renderSessionMp4(sess, orientation, exportResolution)
                      }
                      className={`font-semibold flex items-center gap-1 shrink-0 ${
                        sess.rawMediaUrl
                          ? 'text-amber-200 hover:text-white'
                          : 'text-rose-300 hover:text-white'
                      }`}
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>{sess.rawMediaUrl ? 'Generar MP4' : 'Reintentar'}</span>
                    </button>
                  </div>
                )}

                {/* Per-Clip Instant Download, YouTube Short Upload & Remove Actions */}
                <div className="mt-auto pt-2 flex items-center gap-2">
                  {isRecovering ? (
                    <button
                      type="button"
                      disabled
                      className="flex-1 min-h-[40px] px-4 py-2 rounded-xl bg-[#1A2130] text-xs sm:text-sm font-semibold text-slate-300 flex items-center justify-center gap-2 opacity-80"
                    >
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Restaurando MP4...</span>
                    </button>
                  ) : isExpired ? (
                    sess.sourceCandidate ? (
                      <button
                        type="button"
                        disabled={isRecovering || sess.isRendering}
                        onClick={() => void handleRegenerateSession(sess)}
                        className="flex-1 min-h-[40px] px-4 py-2 rounded-xl bg-[#1A2130] hover:bg-[#232D42] border border-[#2B354B] text-xs sm:text-sm font-semibold text-white flex items-center justify-center gap-2 transition-colors whitespace-nowrap disabled:opacity-50"
                      >
                        <RefreshCw className="w-4 h-4 text-rose-400" />
                        <span>Regenerar MP4</span>
                      </button>
                    ) : (
                      <span className="flex-1 text-xs text-slate-400">
                        Vuelve a subir el video para generar el MP4
                      </span>
                    )
                  ) : isUpToDateMp4 && sess.renderedUrl ? (
                    <>
                      <button
                        type="button"
                        disabled={typeof downloadingMap[sess.id] === 'number'}
                        onClick={() => void handleDownloadSession(sess, idx, false)}
                        className="flex-1 min-h-[40px] px-3 py-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-70"
                      >
                        {typeof downloadingMap[sess.id] === 'number' ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>({downloadingMap[sess.id]}%)</span>
                          </>
                        ) : (
                          <>
                            <Download className="w-4 h-4" />
                            <span>Descargar</span>
                          </>
                        )}
                      </button>
                      {sess.renderedClipId && (
                        <button
                          type="button"
                          onClick={() => openPublishModal(sess, 'youtube')}
                          className={`flex-1 min-h-[40px] px-3 py-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                            isPublishedAnywhere
                              ? 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/45 text-emerald-200'
                              : 'bg-[#1A2130] hover:bg-[#232D42] border-[#2B354B] text-white'
                          }`}
                          title={
                            ENABLE_TIKTOK_AND_FACEBOOK
                              ? 'Publicar en YouTube Shorts, TikTok o Facebook Reels'
                              : 'Publicar en YouTube Shorts'
                          }
                        >
                          <Share2
                            className={`w-4 h-4 shrink-0 ${
                              isPublishedAnywhere ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          />
                          <span>
                            {isPublishedAnywhere
                              ? ENABLE_TIKTOK_AND_FACEBOOK
                                ? 'Publicar otra red'
                                : 'Ver / Publicar'
                              : 'Publicar'}
                          </span>
                        </button>
                      )}
                      {!matchesGlobalFormat && sess.mediaAvailable === true && (
                        <button
                          type="button"
                          onClick={() =>
                            void renderSessionMp4(sess, orientation, exportResolution)
                          }
                          title={`Convertir este clip a ${
                            orientation === 'vertical' ? '9:16' : '16:9'
                          } ${exportResolution.toUpperCase()}`}
                          aria-label="Convertir al formato actual"
                          className="min-h-[40px] px-2.5 py-2 rounded-xl bg-[#181E2B] hover:bg-[#232D42] border border-[#252E40] text-[11px] font-medium text-slate-300 flex items-center gap-1 shrink-0 transition-colors"
                        >
                          <RefreshCw className="w-3.5 h-3.5 text-amber-300" />
                          <span>{orientation === 'vertical' ? '9:16' : '16:9'}</span>
                        </button>
                      )}
                    </>
                  ) : sess.isRendering ? (
                    <button
                      type="button"
                      disabled
                      className="flex-1 min-h-[40px] px-4 py-2 rounded-xl bg-[#1A2130] text-xs sm:text-sm font-semibold text-slate-300 flex items-center justify-center gap-2 opacity-80"
                    >
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Renderizando MP4...</span>
                    </button>
                  ) : (
                    <>
                      {sess.rawMediaUrl && (
                        <button
                          type="button"
                          disabled={typeof downloadingMap[sess.id] === 'number'}
                          onClick={() => void handleDownloadSession(sess, idx, true)}
                          className="flex-1 min-h-[40px] px-3 py-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] text-xs sm:text-sm font-semibold text-white flex items-center justify-center gap-2 transition-colors whitespace-nowrap disabled:opacity-70"
                        >
                          {typeof downloadingMap[sess.id] === 'number' ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              <span>{downloadingMap[sess.id]}%</span>
                            </>
                          ) : (
                            <>
                              <Download className="w-4 h-4" />
                              <span>Descargar</span>
                            </>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          void renderSessionMp4(sess, orientation, exportResolution)
                        }
                        className="min-h-[40px] px-3 py-2 rounded-xl bg-[#1A2130] hover:bg-[#232D42] border border-[#2B354B] text-xs font-semibold text-white flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                      >
                        <RefreshCw className="w-3.5 h-3.5 text-rose-400" />
                        <span>MP4 {orientation === 'vertical' ? '9:16' : '16:9'}</span>
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => handleRemoveSession(sess.id)}
                    className="min-h-[40px] min-w-[40px] rounded-xl bg-[#181E2B] hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 flex items-center justify-center transition-colors shrink-0"
                    aria-label="Eliminar clip"
                    title="Eliminar clip"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </article>
            );
          };

          const gridClass = `grid gap-5 ${
            orientation === 'vertical'
              ? 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3'
              : 'grid-cols-1 md:grid-cols-2'
          }`;

          return (
            <section id="resultados" ref={resultadosRef} className="space-y-6">
              {/* Multi-Clip Batch Editing Toolbar */}
              <div className="rounded-2xl bg-[#121620] border border-[#222A3A] p-3.5 sm:p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <button
                      type="button"
                      onClick={handleSelectAllSessions}
                      className="min-h-[34px] px-3 py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#232D42] border border-[#2B354B] text-xs font-semibold text-slate-200 flex items-center gap-1.5 transition-colors whitespace-nowrap"
                    >
                      <Check className="w-3.5 h-3.5 text-rose-400" />
                      <span>
                        {selectedSessionIds.size === sessions.length
                          ? 'Quitar selección'
                          : 'Seleccionar todos'}
                      </span>
                    </button>
                    <span className="text-xs text-slate-300 font-medium">
                      {selectedSessionIds.size > 0
                        ? `${selectedSessionIds.size} de ${sessions.length} clip${sessions.length === 1 ? '' : 's'} seleccionados para editar en lote`
                        : 'Marca uno o varios clips para cambiar marca de agua, cámara o formato al tiempo'}
                    </span>
                  </div>

                  {batchApplyingSessions && (
                    <span className="text-xs text-indigo-300 font-medium inline-flex items-center gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Aplicando a seleccionados...
                    </span>
                  )}
                </div>

                {selectedSessionIds.size > 0 && (
                  <div className="pt-2.5 border-t border-[#1E2534] flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Aplicar marca de creador a clips seleccionados"
                      defaultValue=""
                      disabled={batchApplyingSessions}
                      onChange={(e) => {
                        const wmId = e.target.value;
                        e.target.value = '';
                        if (wmId === '__none__') {
                          void handleBatchApplyToSelectedSessions({
                            type: 'creator-watermark',
                            watermarkId: '',
                          });
                        } else if (wmId) {
                          void handleBatchApplyToSelectedSessions({
                            type: 'creator-watermark',
                            watermarkId: wmId,
                          });
                        }
                      }}
                      className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#0B0D11] border border-[#2A3449] text-xs text-white focus:outline-none focus:border-amber-400 disabled:opacity-50 max-w-full"
                    >
                      <option value="">Marca creador...</option>
                      <option value="__none__">Quitar marca de creador</option>
                      {creatorWatermarks.map((w) => (
                        <option key={w.id} value={w.id}>
                          Aplicar: {w.creatorName}
                        </option>
                      ))}
                    </select>

                    {pageWatermark && (
                      <>
                        <button
                          type="button"
                          disabled={batchApplyingSessions}
                          onClick={() =>
                            void handleBatchApplyToSelectedSessions({
                              type: 'page-watermark',
                              active: true,
                            })
                          }
                          className="min-h-[34px] px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-xs font-medium text-emerald-200 whitespace-nowrap disabled:opacity-50"
                        >
                          + Mi página
                        </button>
                        <button
                          type="button"
                          disabled={batchApplyingSessions}
                          onClick={() =>
                            void handleBatchApplyToSelectedSessions({
                              type: 'page-watermark',
                              active: false,
                            })
                          }
                          className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-xs font-medium text-slate-300 whitespace-nowrap disabled:opacity-50"
                        >
                          Quitar mi página
                        </button>
                      </>
                    )}

                    <button
                      type="button"
                      disabled={batchApplyingSessions}
                      onClick={() =>
                        void handleBatchApplyToSelectedSessions({
                          type: 'orientation',
                          targetOrientation: 'vertical',
                        })
                      }
                      className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-xs font-medium text-slate-200 whitespace-nowrap disabled:opacity-50"
                    >
                      9:16
                    </button>
                    <button
                      type="button"
                      disabled={batchApplyingSessions}
                      onClick={() =>
                        void handleBatchApplyToSelectedSessions({
                          type: 'orientation',
                          targetOrientation: 'horizontal',
                        })
                      }
                      className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-xs font-medium text-slate-200 whitespace-nowrap disabled:opacity-50"
                    >
                      16:9
                    </button>

                    {(
                      [
                        { id: 'top-left', label: 'Sup. Izq' },
                        { id: 'top-right', label: 'Sup. Der' },
                        { id: 'bottom-left', label: 'Inf. Izq' },
                        { id: 'bottom-right', label: 'Inf. Der' },
                        { id: 'dual-cam', label: '2 Personas' },
                        { id: 'game-only', label: 'Solo Juego' },
                        { id: 'full-cam', label: 'Solo Cámara' },
                      ] as const
                    ).map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        disabled={batchApplyingSessions}
                        onClick={() =>
                          void handleBatchApplyToSelectedSessions({
                            type: 'layout-preset',
                            preset: p.id,
                          })
                        }
                        className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-xs font-medium text-slate-200 whitespace-nowrap disabled:opacity-50"
                      >
                        {p.label}
                      </button>
                    ))}

                    <div className="flex items-center gap-2 sm:ml-auto">
                      <button
                        type="button"
                        onClick={() => void handleBatchDownloadSelected()}
                        className="min-h-[34px] px-3 py-1 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Descargar ({selectedSessionIds.size})</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleBatchDeleteSelected}
                        className="min-h-[34px] px-3 py-1 rounded-lg bg-[#181E2B] hover:bg-rose-500/20 border border-[#2B354B] text-xs font-semibold text-rose-300 flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Eliminar</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {newSessions.length > 0 && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <h2 className="font-display text-lg sm:text-xl font-bold text-white">
                        Clips nuevos generados ({newSessions.length})
                      </h2>
                      <p className="text-xs text-slate-400">
                        {orientation === 'vertical' ? 'Vertical 9:16' : 'Horizontal 16:9'} · MP4 {exportResolution.toUpperCase()} · Recién creados y guardados automáticamente
                      </p>
                    </div>

                    {sessions.length >= 2 && (
                      <button
                        type="button"
                        disabled={readyToDownloadCount === 0}
                        onClick={handleDownloadAllReady}
                        className="min-h-[40px] px-4 py-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] text-xs sm:text-sm font-semibold text-white flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                      >
                        {anyRendering && readyToDownloadCount < sessions.length ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Download className="w-4 h-4" />
                        )}
                        <span>
                          Descargar todos ({readyToDownloadCount}/{sessions.length})
                        </span>
                      </button>
                    )}
                  </div>

                  <div className={gridClass}>
                    {newSessions.map((sess, idx) => renderSessionCard(sess, idx, true))}
                  </div>
                </div>
              )}

              {savedOlderSessions.length > 0 && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <h2 className="font-display text-lg sm:text-xl font-bold text-white">
                        Sesiones guardadas ({savedOlderSessions.length})
                      </h2>
                      <p className="text-xs text-slate-400">
                        {authUser
                          ? `Guardadas en tu perfil (${authUser.email}) · Sincronizadas entre sesiones`
                          : 'Guardadas en este navegador · Inicia sesión arriba para guardarlas en tu perfil'}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {newSessions.length === 0 && sessions.length >= 2 && (
                        <button
                          type="button"
                          disabled={readyToDownloadCount === 0}
                          onClick={handleDownloadAllReady}
                          className="min-h-[38px] px-4 py-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                        >
                          <Download className="w-4 h-4" />
                          <span>
                            Descargar todos ({readyToDownloadCount}/{sessions.length})
                          </span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleClearSavedSessions}
                        className="min-h-[38px] px-3.5 py-2 rounded-xl bg-[#181E2B] hover:bg-rose-500/20 border border-[#252E40] text-xs font-medium text-slate-300 hover:text-rose-200 flex items-center gap-1.5 transition-colors whitespace-nowrap"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Limpiar historial</span>
                      </button>
                    </div>
                  </div>

                  <div className={gridClass}>
                    {savedOlderSessions.map((sess, idx) => renderSessionCard(sess, idx, false))}
                  </div>
                </div>
              )}
            </section>
          );
        })()}

        {/* Section 3: Discovered Moments from Link (for pulling extra clips with 1 click) */}
        {discoveredCandidates.length > 0 && (
          <section id="momentos" className="rounded-2xl bg-[#121620] border border-[#222A3A] p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-bold text-white">
                  Momentos detectados en {resolvedInfo?.sourceTitle || 'este enlace'}
                </h2>
                <p className="text-xs text-slate-400">
                  Marca varios momentos para editarlos al tiempo o pulsa cualquiera para generarlo con su vista previa y MP4.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {resolvedInfo?.vodStreamUrl && resolvedInfo?.vodDuration && (
                  <span className="text-xs text-amber-300 flex items-center gap-1.5 mr-1">
                    <Flame className="w-3.5 h-3.5" />
                    VOD ({formatDurationBadge(resolvedInfo.vodDuration)})
                  </span>
                )}
                <button
                  type="button"
                  onClick={handleSelectAllMoments}
                  className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#232D42] border border-[#2B354B] text-xs font-medium text-slate-200 transition-colors whitespace-nowrap"
                >
                  {selectedMomentIds.size === discoveredCandidates.length
                    ? 'Quitar selección'
                    : 'Seleccionar todos'}
                </button>
                <button
                  type="button"
                  disabled={selectedMomentIds.size === 0}
                  onClick={handleEditSelectedMoments}
                  className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-45"
                >
                  <Wand2 className="w-3.5 h-3.5" />
                  <span>Editar seleccionados ({selectedMomentIds.size})</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {discoveredCandidates.map((cand) => {
                const isMomentChecked = selectedMomentIds.has(cand.id);
                const isQueuing = pendingCandidateIds.has(cand.id);
                return (
                <div
                  key={cand.id}
                  className={`p-3 rounded-xl border flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 transition-colors ${
                    isMomentChecked
                      ? 'bg-rose-950/20 border-rose-500/60'
                      : 'bg-[#0E121A] border-[#1E2534]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => toggleSelectMoment(cand.id)}
                      aria-label={isMomentChecked ? 'Quitar momento de selección' : 'Seleccionar momento'}
                      title="Seleccionar para sacar varios momentos al tiempo"
                      className={`w-5 h-5 rounded-md border flex items-center justify-center transition-colors shrink-0 ${
                        isMomentChecked
                          ? 'bg-[#E11D48] border-rose-400 text-white'
                          : 'bg-[#0B0D11] border-[#313B52] text-transparent hover:border-slate-400'
                      }`}
                    >
                      <Check className="w-3.5 h-3.5 stroke-[3]" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handlePreviewCandidate(cand, 'moment')}
                      title="Reproducir momento antes de generarlo"
                      className="relative w-20 h-12 rounded-lg overflow-hidden bg-black shrink-0 flex items-center justify-center group"
                    >
                      {cand.thumbnailUrl ? (
                        <img
                          src={cand.thumbnailUrl}
                          alt={cand.title}
                          referrerPolicy="no-referrer"
                          onError={(e) => {
                            e.currentTarget.style.display = 'none';
                          }}
                          className="w-full h-full object-cover group-hover:opacity-75 transition-opacity"
                        />
                      ) : (
                        <Film className="w-4 h-4 text-slate-500" />
                      )}
                      <span className="absolute inset-0 flex items-center justify-center bg-black/35 group-hover:bg-black/55 transition-colors">
                        <Play className="w-4 h-4 text-white fill-current" />
                      </span>
                    </button>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-white truncate">{cand.title}</p>
                      <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[11px] text-slate-400">
                        <span className="font-mono-tabular">{formatDurationBadge(cand.duration)}</span>
                        {typeof cand.startTime === 'number' && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-tabular">@{formatTimeMark(cand.startTime)}</span>
                          </>
                        )}
                        {customCandidateLayouts[cand.id] && (
                          <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 font-semibold text-[10px]">
                            Encuadre listo
                          </span>
                        )}
                        {cand.reason && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="truncate">{cand.reason}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handlePreviewCandidate(cand, 'moment')}
                      title="Ver clip antes de generarlo"
                      className="min-h-[36px] px-2.5 py-1.5 rounded-lg bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-xs font-semibold text-slate-200 hover:text-white flex items-center gap-1 transition-colors"
                    >
                      <Play className="w-3.5 h-3.5 text-emerald-400 fill-current" />
                      <span>Ver</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleOpenCandidateFraming(cand, 'moment')}
                      title="Elegir encuadre personalizado antes de generar (Cámara, Juego o Varios)"
                      className={`min-h-[36px] px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1 transition-colors ${
                        customCandidateLayouts[cand.id]
                          ? 'bg-rose-500/20 border-rose-500/60 text-rose-200 hover:bg-rose-500/30'
                          : 'bg-[#181E2B] hover:bg-[#232D42] border-[#2B354B] text-slate-200 hover:text-white'
                      }`}
                    >
                      <Crop className="w-3.5 h-3.5 text-rose-400" />
                      <span>Encuadrar</span>
                    </button>
                    <button
                      type="button"
                      disabled={downloadingCandidateId === cand.id}
                      onClick={() => void handleDownloadCandidateOriginal(cand)}
                      title="Descargar clip original (.mp4)"
                      aria-label={`Descargar clip original ${cand.title}`}
                      className="min-h-[36px] px-2.5 py-1.5 rounded-lg bg-[#181E2B] hover:bg-[#232D42] border border-[#2B354B] text-xs font-semibold text-slate-200 hover:text-white flex items-center justify-center transition-colors disabled:opacity-60"
                    >
                      {downloadingCandidateId === cand.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
                      ) : (
                        <Download className="w-3.5 h-3.5 text-sky-400" />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={isQueuing}
                      onClick={() => handleExtractSingleCandidate(cand)}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white whitespace-nowrap flex items-center gap-1.5 transition-colors disabled:opacity-65"
                    >
                      {isQueuing ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>En cola...</span>
                        </>
                      ) : (
                        <span>Sacar clip</span>
                      )}
                    </button>
                  </div>
                </div>
                );
              })}
            </div>
          </section>
        )}
      </main>

      {/* Multi-Platform Publish & AI Copy Optimizer Modal */}
      {uploadModalSession && (() => {
        const currentModalSession =
          sessions.find((s) => s.id === uploadModalSession.id) || uploadModalSession;
        const alreadyUploadedRecord = currentModalSession.uploads?.[publishPlatform];
        const isConnectedForPlatform =
          publishPlatform === 'youtube'
            ? Boolean(ytToken && ytChannel)
            : publishPlatform === 'tiktok'
              ? Boolean(tiktokToken && tiktokAccount)
              : Boolean(fbToken && fbAccount && (fbAccount.pages.length > 0));

        return (
          <div
            className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="publish-modal-title"
          >
            <div className="w-full max-w-xl rounded-2xl bg-[#121620] border border-[#252E42] shadow-2xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[#1E2534] flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Share2 className="w-5 h-5 text-rose-400 shrink-0" />
                  <h2
                    id="publish-modal-title"
                    className="font-display text-base font-bold text-white"
                  >
                    {ENABLE_TIKTOK_AND_FACEBOOK
                      ? 'Publicar clip en redes sociales'
                      : 'Publicar en YouTube Shorts'}
                  </h2>
                </div>
                <button
                  type="button"
                  disabled={isPublishing || isOptimizingCopy}
                  onClick={closePublishModal}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-[#1D2433] disabled:opacity-50"
                  aria-label="Cerrar ventana"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4 max-h-[84dvh] overflow-y-auto">
                {/* Platform Switcher Tabs */}
                {ENABLE_TIKTOK_AND_FACEBOOK && (
                  <div className="grid grid-cols-3 gap-2 p-1 rounded-xl bg-[#0B0D11] border border-[#222A3A]">
                    {(
                      [
                        { id: 'youtube' as const, label: 'YouTube Shorts' },
                        { id: 'tiktok' as const, label: 'TikTok' },
                        { id: 'facebook' as const, label: 'Facebook Reels' },
                      ] as const
                    ).map((tab) => {
                      const isDone = Boolean(currentModalSession.uploads?.[tab.id]);
                      const isActive = publishPlatform === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          disabled={isPublishing}
                          onClick={() => handleSwitchModalPlatform(tab.id)}
                          className={`min-h-[38px] px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
                            isActive
                              ? 'bg-[#E11D48] text-white'
                              : 'text-slate-300 hover:bg-[#171D2B] hover:text-white'
                          }`}
                        >
                          {isDone && (
                            <Check
                              className={`w-3.5 h-3.5 shrink-0 ${
                                isActive ? 'text-white' : 'text-emerald-400'
                              }`}
                            />
                          )}
                          <span className="truncate">{tab.label}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {alreadyUploadedRecord && !publishSuccess && (
                  <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/35 text-xs text-emerald-200 flex items-center justify-between gap-3">
                    <span>
                      Este clip ya fue subido a{' '}
                      {publishPlatform === 'youtube'
                        ? 'YouTube'
                        : publishPlatform === 'tiktok'
                          ? 'TikTok'
                          : 'Facebook'}
                      .
                    </span>
                    {alreadyUploadedRecord.postUrl && (
                      <a
                        href={alreadyUploadedRecord.postUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-emerald-300 hover:text-white font-semibold inline-flex items-center gap-1 shrink-0"
                      >
                        <span>Ver publicación</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                )}

                {/* Linked Account Block for Selected Platform */}
                <div className="p-3.5 rounded-xl bg-[#0B0D11] border border-[#222A3A]">
                  {publishPlatform === 'youtube' ? (
                    ytChannel && ytToken ? (
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {ytChannel.thumbnailUrl ? (
                            <img
                              src={ytChannel.thumbnailUrl}
                              alt={ytChannel.title}
                              referrerPolicy="no-referrer"
                              onError={(e) => {
                                e.currentTarget.style.display = 'none';
                              }}
                              className="w-9 h-9 rounded-lg object-cover shrink-0"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded-lg bg-red-500/15 flex items-center justify-center shrink-0">
                              <Youtube className="w-5 h-5 text-red-500" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="text-[11px] text-emerald-400 font-medium">
                              Canal de YouTube conectado
                            </p>
                            <p className="text-xs sm:text-sm font-semibold text-white truncate">
                              {ytChannel.title}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={ytConnecting || isPublishing}
                          onClick={() => void handleConnectYouTube()}
                          className="px-3 py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#232D42] text-xs font-medium text-slate-200 transition-colors shrink-0 disabled:opacity-50"
                        >
                          Cambiar canal
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <p className="text-xs font-semibold text-white">
                            {savedYouTubeMeta
                              ? `Confirmar canal: ${savedYouTubeMeta.title}`
                              : ytNeedsReconnect
                                ? 'Vuelve a confirmar tu canal de YouTube'
                                : 'Vincula tu canal de YouTube'}
                          </p>
                          <p className="text-[11px] text-slate-400">
                            Autoriza tu canal de YouTube (puede ser una cuenta de Google distinta a la de tu perfil).
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={ytConnecting || isPublishing}
                          onClick={() => void handleConnectYouTube()}
                          className="gsi-material-button shrink-0"
                        >
                          <div className="gsi-material-button-state" />
                          <div className="gsi-material-button-content-wrapper">
                            <div className="gsi-material-button-icon">
                              {ytConnecting ? (
                                <Loader2 className="w-4 h-4 animate-spin text-slate-700" />
                              ) : (
                                <GoogleIconSvg />
                              )}
                            </div>
                            <span className="gsi-material-button-contents">
                              {ytNeedsReconnect ? 'Reconectar canal' : 'Conectar canal'}
                            </span>
                          </div>
                        </button>
                      </div>
                    )
                  ) : publishPlatform === 'tiktok' ? (
                    tiktokAccount && tiktokToken ? (
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {tiktokAccount.avatarUrl ? (
                            <img
                              src={tiktokAccount.avatarUrl}
                              alt={tiktokAccount.displayName}
                              referrerPolicy="no-referrer"
                              onError={(e) => {
                                e.currentTarget.style.display = 'none';
                              }}
                              className="w-9 h-9 rounded-lg object-cover shrink-0"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded-lg bg-cyan-500/15 flex items-center justify-center shrink-0 text-xs font-extrabold text-cyan-300">
                              TT
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="text-[11px] text-emerald-400 font-medium">
                              Cuenta de TikTok conectada
                            </p>
                            <p className="text-xs sm:text-sm font-semibold text-white truncate">
                              {tiktokAccount.displayName}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={tiktokConnecting || isPublishing}
                          onClick={() => void handleConnectTikTok(true)}
                          className="px-3 py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#232D42] text-xs font-medium text-slate-200 transition-colors shrink-0 disabled:opacity-50"
                        >
                          Cambiar cuenta
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <p className="text-xs font-semibold text-white">
                              {savedTikTokMeta
                                ? `Confirmar acceso de ${savedTikTokMeta.displayName}`
                                : 'Conectar cuenta de TikTok'}
                            </p>
                            <p className="text-[11px] text-slate-400">
                              {socialCaps.tiktokConfigured
                                ? savedTikTokMeta
                                  ? 'Cuenta guardada en tu perfil. Confirma el permiso para subir este clip.'
                                  : 'Autoriza TikTok Content Posting API para publicar directo o enviar a borradores.'
                                : 'Configura TIKTOK_CLIENT_KEY y TIKTOK_CLIENT_SECRET en Settings > Secrets primero.'}
                            </p>
                          </div>
                          {socialCaps.tiktokConfigured ? (
                            <button
                              type="button"
                              disabled={tiktokConnecting || isPublishing}
                              onClick={() => void handleConnectTikTok()}
                              className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/40 text-xs font-semibold text-cyan-100 flex items-center gap-1.5 shrink-0 disabled:opacity-50"
                            >
                              {tiktokConnecting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                              <span>{savedTikTokMeta ? 'Confirmar acceso' : 'Conectar TikTok'}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setShowTopConfig(true);
                                setOpenSocialGuide('tiktok');
                                closePublishModal();
                              }}
                              className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/40 text-xs font-semibold text-cyan-100 flex items-center gap-1.5 shrink-0"
                            >
                              <HelpCircle className="w-3.5 h-3.5" />
                              <span>Ver guía paso a paso</span>
                            </button>
                          )}
                        </div>
                        {!socialCaps.tiktokConfigured && socialCaps.tiktokRedirectUri && (
                          <div className="flex items-center justify-between gap-2 p-2 rounded-lg bg-[#121620] border border-[#242D40] text-[10px] text-slate-300">
                            <span className="truncate font-mono-tabular">
                              Callback: {socialCaps.tiktokRedirectUri}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                void handleCopyRedirectUri('tiktok', socialCaps.tiktokRedirectUri)
                              }
                              className="text-cyan-300 font-semibold shrink-0 inline-flex items-center gap-1"
                            >
                              <Copy className="w-3 h-3" />
                              <span>{copiedCallback === 'tiktok' ? 'Copiado' : 'Copiar'}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    )
                  ) : fbAccount && fbToken ? (
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {fbAccount.pictureUrl ? (
                            <img
                              src={fbAccount.pictureUrl}
                              alt={fbAccount.name}
                              referrerPolicy="no-referrer"
                              onError={(e) => {
                                e.currentTarget.style.display = 'none';
                              }}
                              className="w-9 h-9 rounded-lg object-cover shrink-0"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded-lg bg-blue-500/15 flex items-center justify-center shrink-0 text-xs font-extrabold text-blue-300">
                              f
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="text-[11px] text-emerald-400 font-medium">
                              Facebook conectado
                            </p>
                            <p className="text-xs sm:text-sm font-semibold text-white truncate">
                              {fbAccount.name}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={fbConnecting || isPublishing}
                          onClick={() => void handleConnectFacebook()}
                          className="px-3 py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#232D42] text-xs font-medium text-slate-200 transition-colors shrink-0 disabled:opacity-50"
                        >
                          Reconectar
                        </button>
                      </div>
                      {fbAccount.pages.length > 0 ? (
                        <div className="space-y-1">
                          <label className="block text-[11px] font-medium text-slate-300">
                            Página donde se publicará el Reel
                          </label>
                          <select
                            value={selectedFbPageId}
                            onChange={(e) => handleSelectFacebookPage(e.target.value)}
                            disabled={isPublishing}
                            className="w-full px-3 py-2 rounded-lg bg-[#121620] border border-[#293347] text-xs text-white focus:outline-none focus:border-[#E11D48]"
                          >
                            {fbAccount.pages.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : (
                        <p className="text-[11px] text-amber-300">
                          Tu cuenta no devolvió Páginas de Facebook administradas. Facebook Reels requiere al menos una Página.
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <p className="text-xs font-semibold text-white">
                            {savedFacebookMeta
                              ? `Confirmar acceso de ${savedFacebookMeta.selectedPageName || savedFacebookMeta.name}`
                              : 'Conectar Página de Facebook'}
                          </p>
                          <p className="text-[11px] text-slate-400">
                            {socialCaps.facebookConfigured
                              ? savedFacebookMeta
                                ? 'Página guardada en tu perfil. Confirma el permiso para publicar.'
                                : 'Autoriza tu Página para subir Reels automáticamente.'
                              : 'Configura FACEBOOK_APP_ID y FACEBOOK_APP_SECRET en Settings > Secrets primero.'}
                          </p>
                        </div>
                        {socialCaps.facebookConfigured ? (
                          <button
                            type="button"
                            disabled={fbConnecting || isPublishing}
                            onClick={() => void handleConnectFacebook()}
                            className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-blue-500/20 hover:bg-blue-500/30 border border-blue-400/40 text-xs font-semibold text-blue-100 flex items-center gap-1.5 shrink-0 disabled:opacity-50"
                          >
                            {fbConnecting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                            <span>
                              {savedFacebookMeta ? 'Confirmar acceso' : 'Conectar Facebook'}
                            </span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setShowTopConfig(true);
                              setOpenSocialGuide('facebook');
                              closePublishModal();
                            }}
                            className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-blue-500/15 hover:bg-blue-500/25 border border-blue-400/40 text-xs font-semibold text-blue-100 flex items-center gap-1.5 shrink-0"
                          >
                            <HelpCircle className="w-3.5 h-3.5" />
                            <span>Ver guía paso a paso</span>
                          </button>
                        )}
                      </div>
                      {!socialCaps.facebookConfigured && socialCaps.facebookRedirectUri && (
                        <div className="flex items-center justify-between gap-2 p-2 rounded-lg bg-[#121620] border border-[#242D40] text-[10px] text-slate-300">
                          <span className="truncate font-mono-tabular">
                            Callback: {socialCaps.facebookRedirectUri}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              void handleCopyRedirectUri(
                                'facebook',
                                socialCaps.facebookRedirectUri
                              )
                            }
                            className="text-blue-300 font-semibold shrink-0 inline-flex items-center gap-1"
                          >
                            <Copy className="w-3 h-3" />
                            <span>{copiedCallback === 'facebook' ? 'Copiado' : 'Copiar'}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {currentModalSession.renderedOrientation === 'horizontal' && !publishSuccess && (
                  <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 flex items-center justify-between gap-3">
                    <span>
                      {ENABLE_TIKTOK_AND_FACEBOOK
                        ? 'Este MP4 está en 16:9. Para Shorts/Reels/TikTok verticales funciona mejor en Vertical 9:16.'
                        : 'Este MP4 está en 16:9. Para YouTube Shorts funciona mejor en Vertical 9:16.'}
                    </span>
                    <button
                      type="button"
                      disabled={isPublishing}
                      onClick={() => {
                        setOrientation('vertical');
                        closePublishModal();
                      }}
                      className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-[11px] font-semibold text-amber-100 whitespace-nowrap shrink-0"
                    >
                      Pasar a 9:16
                    </button>
                  </div>
                )}

                {publishSuccess ? (
                  <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 space-y-3">
                    <div className="flex items-center gap-2 text-emerald-300 font-semibold text-sm">
                      <Check className="w-4 h-4 shrink-0" />
                      <span>
                        {publishSuccess.statusLabel || '¡Clip publicado correctamente!'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-300">
                      La tarjeta del clip ya se marcó como publicada en color verde y quedó guardada en tu historial.
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {publishSuccess.postUrl && (
                        <a
                          href={publishSuccess.postUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-h-[38px] px-4 py-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors"
                        >
                          <span>Abrir publicación</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                      {publishPlatform === 'youtube' && publishSuccess.postId && (
                        <a
                          href={`https://studio.youtube.com/video/${publishSuccess.postId}/edit`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="min-h-[38px] px-4 py-2 rounded-xl bg-[#1A2130] hover:bg-[#232D42] border border-[#2B354B] text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors"
                        >
                          <span>Abrir en YouTube Studio</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                    </div>
                  </div>
                ) : (
                  <form onSubmit={handleConfirmPublish} className="space-y-4">
                    {/* AI Impact Booster Bar */}
                    <div className="p-3 rounded-xl bg-gradient-to-r from-rose-500/10 via-indigo-500/10 to-[#0B0D11] border border-[#2B354B] flex flex-wrap items-center justify-between gap-2.5">
                      <div className="space-y-0.5">
                        <p className="text-xs font-semibold text-white flex items-center gap-1.5">
                          <Sparkles className="w-3.5 h-3.5 text-rose-400" />
                          <span>Optimizar título y descripción con IA</span>
                        </p>
                        <p className="text-[11px] text-slate-400">
                          Analiza el video/audio del clip y reescribe gancho + descripción manteniendo tus hashtags.
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        <select
                          value={aiTone}
                          onChange={(e) =>
                            setAiTone(e.target.value as 'viral' | 'curiosity' | 'direct')
                          }
                          disabled={isOptimizingCopy || isPublishing}
                          className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#0B0D11] border border-[#293347] text-xs text-slate-200 focus:outline-none"
                        >
                          <option value="viral">Tono Viral</option>
                          <option value="curiosity">Intriga</option>
                          <option value="direct">Directo</option>
                        </select>
                        <button
                          type="button"
                          disabled={isOptimizingCopy || isPublishing || !geminiConfigured}
                          onClick={() => void handleOptimizeCopyWithAi()}
                          className="min-h-[34px] px-3 py-1.5 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-50"
                        >
                          {isOptimizingCopy ? (
                            <>
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              <span>Mejorando...</span>
                            </>
                          ) : (
                            <>
                              <Sparkles className="w-3.5 h-3.5" />
                              <span>Mejorar con IA</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="publish-clip-title"
                          className="text-xs font-semibold text-slate-200"
                        >
                          {publishPlatform === 'youtube'
                            ? 'Título del Short'
                            : publishPlatform === 'tiktok'
                              ? 'Gancho / Título para TikTok'
                              : 'Título del Reel'}
                        </label>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isPublishing || isOptimizingCopy}
                            onClick={() =>
                              setUploadTitle(
                                buildDefaultShortTitle(currentModalSession, publishPlatform)
                              )
                            }
                            className="text-[11px] text-rose-400 hover:text-rose-300 inline-flex items-center gap-1"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Restaurar sugerido</span>
                          </button>
                          <span className="text-[11px] font-mono-tabular text-slate-400">
                            {uploadTitle.length}/100
                          </span>
                        </div>
                      </div>
                      <input
                        id="publish-clip-title"
                        type="text"
                        maxLength={100}
                        required
                        disabled={isPublishing || isOptimizingCopy}
                        value={uploadTitle}
                        onChange={(e) => setUploadTitle(e.target.value)}
                        placeholder={
                          publishPlatform === 'youtube'
                            ? 'Título atractivo para tu Short #Shorts'
                            : 'Gancho principal del video'
                        }
                        className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-[#0B0D11] border border-[#293347] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#E11D48]"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="publish-clip-description"
                          className="text-xs font-semibold text-slate-200"
                        >
                          Descripción (incluye hashtags personalizados al final)
                        </label>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isPublishing || isOptimizingCopy}
                            onClick={() =>
                              setUploadDescription(
                                buildDefaultShortDescription(
                                  currentModalSession,
                                  customHashtags
                                )
                              )
                            }
                            className="text-[11px] text-rose-400 hover:text-rose-300 inline-flex items-center gap-1"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Restaurar sugerida</span>
                          </button>
                          <span className="text-[11px] font-mono-tabular text-slate-400">
                            {uploadDescription.length}/5000
                          </span>
                        </div>
                      </div>
                      <textarea
                        id="publish-clip-description"
                        rows={4}
                        maxLength={5000}
                        disabled={isPublishing || isOptimizingCopy}
                        value={uploadDescription}
                        onChange={(e) => setUploadDescription(e.target.value)}
                        placeholder="Describe el clip..."
                        className="w-full px-3 py-2.5 rounded-xl bg-[#0B0D11] border border-[#293347] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#E11D48] resize-y"
                      />
                      <p className="text-[11px] text-slate-400">
                        Hashtags automáticos configurados:{' '}
                        <span className="text-emerald-300 font-mono-tabular">
                          {formatHashtagsFooter(customHashtags)}
                        </span>
                      </p>
                    </div>

                    {publishPlatform === 'youtube' && (
                      <div className="space-y-1.5">
                        <span className="block text-xs font-semibold text-slate-200">
                          Visibilidad en YouTube
                        </span>
                        <div className="grid grid-cols-3 gap-2">
                          {(
                            [
                              { id: 'unlisted', label: 'No listado' },
                              { id: 'private', label: 'Privado' },
                              { id: 'public', label: 'Público' },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              disabled={isPublishing}
                              onClick={() => setUploadPrivacy(opt.id)}
                              className={`min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                                uploadPrivacy === opt.id
                                  ? 'bg-[#E11D48] border-[#E11D48] text-white'
                                  : 'bg-[#0B0D11] border-[#293347] text-slate-300 hover:text-white'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {publishPlatform === 'tiktok' && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <span className="block text-xs font-semibold text-slate-200">
                            Modo en TikTok
                          </span>
                          <div className="grid grid-cols-2 gap-2">
                            {(
                              [
                                { id: 'direct', label: 'Publicar directo' },
                                { id: 'inbox', label: 'Borradores' },
                              ] as const
                            ).map((mode) => (
                              <button
                                key={mode.id}
                                type="button"
                                disabled={isPublishing}
                                onClick={() => setTiktokPublishMode(mode.id)}
                                className={`min-h-[36px] px-2.5 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                                  tiktokPublishMode === mode.id
                                    ? 'bg-[#E11D48] border-[#E11D48] text-white'
                                    : 'bg-[#0B0D11] border-[#293347] text-slate-300 hover:text-white'
                                }`}
                              >
                                {mode.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <label
                            htmlFor="tiktok-privacy-select"
                            className="block text-xs font-semibold text-slate-200"
                          >
                            Privacidad
                          </label>
                          <select
                            id="tiktok-privacy-select"
                            value={tiktokPrivacy}
                            disabled={isPublishing || tiktokPublishMode === 'inbox'}
                            onChange={(e) =>
                              setTiktokPrivacy(
                                e.target.value as
                                  | 'SELF_ONLY'
                                  | 'MUTUAL_FOLLOW_FRIENDS'
                                  | 'PUBLIC_TO_EVERYONE'
                              )
                            }
                            className="w-full min-h-[36px] px-3 py-1.5 rounded-xl bg-[#0B0D11] border border-[#293347] text-xs text-white focus:outline-none disabled:opacity-50"
                          >
                            <option value="PUBLIC_TO_EVERYONE">Público</option>
                            <option value="MUTUAL_FOLLOW_FRIENDS">Amigos</option>
                            <option value="SELF_ONLY">Solo yo</option>
                          </select>
                        </div>
                      </div>
                    )}

                    {publishError && (
                      <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
                        {publishError}
                      </div>
                    )}

                    <div className="pt-2 flex items-center justify-end gap-2.5">
                      <button
                        type="button"
                        disabled={isPublishing}
                        onClick={closePublishModal}
                        className="min-h-[42px] px-4 py-2 rounded-xl bg-[#1A2130] hover:bg-[#232D42] text-xs sm:text-sm font-semibold text-slate-200 transition-colors disabled:opacity-50"
                      >
                        Cancelar
                      </button>
                      <button
                        type="submit"
                        disabled={isPublishing || !isConnectedForPlatform || !uploadTitle.trim()}
                        className="min-h-[42px] px-5 py-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] text-xs sm:text-sm font-semibold text-white flex items-center gap-2 transition-colors disabled:opacity-50"
                      >
                        {isPublishing ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Subiendo...</span>
                          </>
                        ) : (
                          <>
                            <Share2 className="w-4 h-4" />
                            <span>
                              {publishPlatform === 'youtube'
                                ? 'Confirmar y subir Short'
                                : publishPlatform === 'tiktok'
                                  ? 'Confirmar y subir a TikTok'
                                  : 'Confirmar y publicar Reel'}
                            </span>
                          </>
                        )}
                      </button>
                    </div>
                  </form>
                )}

                {publishSuccess && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={closePublishModal}
                      className="min-h-[40px] px-4 py-2 rounded-xl bg-[#1A2130] hover:bg-[#232D42] text-xs sm:text-sm font-semibold text-white transition-colors"
                    >
                      Cerrar
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Pre-Edit Candidate Clip Preview & Original Download Modal */}
      {candidatePreview && (() => {
        const isRawKickVodStream =
          candidatePreview.cand.sourceKind === 'kick-vod' &&
          Boolean(candidatePreview.cand.streamUrl) &&
          candidatePreview.mediaUrl === candidatePreview.cand.streamUrl;
        const previewStart = isRawKickVodStream ? candidatePreview.cand.startTime : undefined;
        const previewEnd =
          isRawKickVodStream && typeof previewStart === 'number'
            ? candidatePreview.cand.endTime ?? previewStart + (candidatePreview.cand.duration || 30)
            : undefined;

        return (
          <div
            className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-2.5 sm:p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="candidate-preview-title"
            onClick={() => setCandidatePreview(null)}
          >
            <div
              className="w-full max-w-2xl max-h-[92dvh] flex flex-col rounded-2xl bg-[#121620] border border-[#252E42] shadow-2xl overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-4 sm:px-5 py-3 sm:py-3.5 border-b border-[#1E2534] flex items-center justify-between gap-3 shrink-0">
                <div className="min-w-0">
                  <h2
                    id="candidate-preview-title"
                    className="font-display text-sm sm:text-base font-bold text-white truncate"
                  >
                    {candidatePreview.cand.title}
                  </h2>
                  <p className="text-[11px] text-slate-400 truncate">
                    Vista previa sin editar ·{' '}
                    {formatDurationBadge(candidatePreview.duration || candidatePreview.cand.duration)}
                    {candidatePreview.cand.creatorName
                      ? ` · por @${candidatePreview.cand.creatorName}`
                      : ''}
                    {typeof candidatePreview.cand.views === 'number' &&
                    candidatePreview.cand.views > 0
                      ? ` · ${candidatePreview.cand.views.toLocaleString()} vistas`
                      : ''}
                    {candidatePreview.sizeBytes
                      ? ` · ${formatStorageBytes(candidatePreview.sizeBytes)}`
                      : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCandidatePreview(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-[#1D2433] shrink-0"
                  aria-label="Cerrar vista previa"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-3 sm:p-4 bg-black flex items-center justify-center min-h-[200px] sm:min-h-[240px] overflow-y-auto">
                {candidatePreview.loading ? (
                  <div className="flex flex-col items-center gap-3 py-10 text-center">
                    <Loader2 className="w-8 h-8 text-[#E11D48] animate-spin" />
                    <span className="text-xs sm:text-sm font-medium text-slate-200">
                      Cargando vista previa del clip original...
                    </span>
                  </div>
                ) : candidatePreview.error ? (
                  <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 max-w-md text-center space-y-2">
                    <p>{candidatePreview.error}</p>
                    <button
                      type="button"
                      onClick={() =>
                        void handlePreviewCandidate(
                          candidatePreview.cand,
                          candidatePreview.origin
                        )
                      }
                      className="px-3 py-1.5 rounded-lg bg-[#1A2130] hover:bg-[#232D42] text-white font-semibold inline-flex items-center gap-1.5"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Reintentar</span>
                    </button>
                  </div>
                ) : candidatePreview.mediaUrl ? (
                  <FastClipVideo
                    key={candidatePreview.cand.id}
                    src={candidatePreview.mediaUrl}
                    poster={candidatePreview.cand.thumbnailUrl}
                    controls
                    autoPlay
                    playsInline
                    startTimeOffset={previewStart}
                    endTimeOffset={previewEnd}
                    onStreamFatalError={() => {
                      void fallbackExtractForPreview(candidatePreview.cand);
                    }}
                    className="w-full max-h-[58dvh] rounded-lg bg-black object-contain"
                  />
                ) : null}
              </div>

              <div className="px-4 sm:px-5 py-3.5 border-t border-[#1E2534] flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center justify-between gap-2.5 shrink-0">
                <button
                  type="button"
                  disabled={
                    candidatePreview.loading ||
                    downloadingCandidateId === candidatePreview.cand.id
                  }
                  onClick={() => void handleDownloadCandidateOriginal(candidatePreview.cand)}
                  className="min-h-[38px] px-4 py-2 rounded-xl bg-[#1A2130] hover:bg-[#232D42] border border-[#2B354B] text-xs font-semibold text-white flex items-center justify-center gap-2 transition-colors disabled:opacity-50 w-full sm:w-auto"
                >
                  {downloadingCandidateId === candidatePreview.cand.id ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                      <span>
                        Descargando
                        {candidateDownloadProgress > 0
                          ? ` (${candidateDownloadProgress}%)`
                          : '...'}
                      </span>
                    </>
                  ) : (
                    <>
                      <Download className="w-4 h-4 text-sky-400" />
                      <span>Descargar original (.mp4)</span>
                    </>
                  )}
                </button>

                <div className="flex flex-wrap items-center justify-end gap-2 sm:ml-auto">
                  <button
                    type="button"
                    onClick={() => setCandidatePreview(null)}
                    className="min-h-[38px] px-3.5 py-2 rounded-xl bg-[#181E2B] hover:bg-[#232D42] text-xs font-semibold text-slate-300 transition-colors"
                  >
                    Cerrar
                  </button>
                  <button
                    type="button"
                    disabled={candidatePreview.loading || Boolean(candidatePreview.error)}
                    onClick={() => {
                      const snap = candidatePreview;
                      setCandidatePreview(null);
                      void handleOpenCandidateFraming(snap.cand, snap.origin, {
                        serverClipId: snap.serverClipId,
                        mediaUrl: snap.mediaUrl,
                        duration: snap.duration,
                      });
                    }}
                    className="min-h-[38px] px-3.5 py-2 rounded-xl bg-[#1C2436] hover:bg-[#253048] border border-rose-500/45 text-xs font-semibold text-rose-200 flex items-center gap-1.5 transition-colors disabled:opacity-50"
                  >
                    <Crop className="w-3.5 h-3.5 text-rose-400" />
                    <span>Elegir encuadre</span>
                  </button>
                  <button
                    type="button"
                    disabled={candidatePreview.loading || Boolean(candidatePreview.error)}
                    onClick={() => {
                      const { cand, origin } = candidatePreview;
                      setCandidatePreview(null);
                      if (origin === 'community') {
                        handleEditCommunityClipsBatch([cand]);
                      } else {
                        handleExtractSingleCandidate(cand);
                      }
                    }}
                    className="min-h-[38px] px-4 py-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 flex-1 sm:flex-initial"
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    <span>Editar y generar clip</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Pre-Edit & Post-Edit Interactive Framing Studio Modal */}
      {framingTarget && (() => {
        if (framingTarget.kind === 'candidate') {
          const { cand, origin } = framingTarget;
          const activeWm =
            creatorWatermarks.find((w) => w.id === selectedWatermarkId) || null;
          const isRawKickVodStream =
            cand.sourceKind === 'kick-vod' &&
            Boolean(cand.streamUrl) &&
            framingTarget.mediaUrl === cand.streamUrl;
          const framingStart = isRawKickVodStream ? cand.startTime : undefined;
          const framingEnd =
            isRawKickVodStream && typeof framingStart === 'number'
              ? cand.endTime ?? framingStart + (cand.duration || 30)
              : undefined;
          return (
            <FramingStudioModal
              isOpen
              mode="candidate"
              title={cand.title}
              mediaUrl={framingTarget.mediaUrl}
              thumbnailUrl={cand.thumbnailUrl}
              loading={framingTarget.loading}
              error={framingTarget.error}
              onRetryLoad={() => void handleOpenCandidateFraming(cand, origin)}
              startTimeOffset={framingStart}
              endTimeOffset={framingEnd}
              onStreamFatalError={() => {
                void fallbackExtractForFraming(cand, origin);
              }}
              duration={framingTarget.duration}
              sourceWidth={framingTarget.width}
              sourceHeight={framingTarget.height}
              initialLayout={customCandidateLayouts[cand.id] || null}
              orientation={orientation}
              activeWatermark={activeWm}
              pageWatermark={activePageWatermark}
              onClose={() => setFramingTarget(null)}
              onDownloadOriginal={() => void handleDownloadCandidateOriginal(cand)}
              isDownloadingOriginal={downloadingCandidateId === cand.id}
              downloadProgress={candidateDownloadProgress}
              onResetAuto={() => {
                setCustomCandidateLayouts((prev) => {
                  const next = { ...prev };
                  delete next[cand.id];
                  return next;
                });
                setFramingTarget(null);
              }}
              onSaveOnly={(layout) => {
                setCustomCandidateLayouts((prev) => ({
                  ...prev,
                  [cand.id]: layout,
                }));
                setFramingTarget(null);
              }}
              onConfirmApply={(layout, trim) => {
                const candidateStart = cand.startTime || 0;
                const trimmedCandidate: ClipCandidate = {
                  ...cand,
                  startTime: candidateStart + trim.start,
                  endTime: candidateStart + trim.end,
                  duration: trim.duration,
                };
                const nextOverrides = {
                  ...customCandidateLayouts,
                  [cand.id]: layout,
                };
                setCustomCandidateLayouts(nextOverrides);
                setFramingTarget(null);
                if (origin === 'community') {
                  handleEditCommunityClipsBatch([trimmedCandidate], nextOverrides);
                } else {
                  handleExtractSingleCandidate(trimmedCandidate, nextOverrides);
                }
              }}
            />
          );
        }

        const sess = sessions.find((s) => s.id === framingTarget.sessionId);
        if (!sess) return null;
        const item = mediaRegistryRef.current.get(sess.mediaId);
        const rawUrl = item?.objectUrl || sess.rawMediaUrl;
        const mediaTrimStart =
          sess.layersVertical.find((layer) => layer.kind === 'video' || layer.kind === 'camera')
            ?.trimStart || 0;
        const sessWm = sess.watermarkId
          ? creatorWatermarks.find((w) => w.id === sess.watermarkId) || null
          : creatorWatermarks.find((w) => w.id === selectedWatermarkId) || null;
        const sessPageWm = sess.pageWatermarkId
          ? watermarks.find(
              (w) => w.id === sess.pageWatermarkId || w.kind === 'page'
            ) || null
          : null;

        return (
          <FramingStudioModal
            isOpen
            mode="session"
            title={sess.title}
            mediaUrl={rawUrl}
            startTimeOffset={mediaTrimStart}
            endTimeOffset={mediaTrimStart + sess.duration}
            thumbnailUrl={sess.thumbnailUrl}
            duration={sess.duration}
            sourceWidth={sess.sourceWidth}
            sourceHeight={sess.sourceHeight}
            initialLayout={sess.layout}
            orientation={orientation}
            activeWatermark={sessWm}
            pageWatermark={sessPageWm}
            onClose={() => setFramingTarget(null)}
            onConfirmApply={(layout, trim) => {
              setFramingTarget(null);
              void applyLayoutModeToSession(sess.id, {
                kind: 'custom-layout',
                layout,
                trim,
              });
            }}
          />
        );
      })()}
    </div>
  );
}
