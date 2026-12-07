import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  AspectOrientation,
  ClipCandidate,
  ClipSelectionCriteria,
  CreatorWatermark,
  DetectedLayoutResult,
  ExportResolution,
  GeneratedClipSession,
  GeneratorSourceMode,
  SavedFacebookMeta,
  SocialPlatform,
  SocialUploadRecord,
  SubtitleCue,
  TikTokAccountInfo,
  UserProfileDoc,
  YouTubeChannelInfo,
} from '../types/editor';

export const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
const configuredDbId = (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId;
export const db = configuredDbId ? getFirestore(app, configuredDbId) : getFirestore(app);

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

const profileProvider = new GoogleAuthProvider();
profileProvider.setCustomParameters({
  prompt: 'select_account',
});

const docWriteLocks = new Map<string, Promise<unknown>>();

async function withDocLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = docWriteLocks.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  docWriteLocks.set(key, next);
  try {
    return await next;
  } finally {
    if (docWriteLocks.get(key) === next) {
      docWriteLocks.delete(key);
    }
  }
}

export async function signInUserProfile(): Promise<User> {
  try {
    const result = await signInWithPopup(auth, profileProvider);
    return result.user;
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      throw new Error('Inicio de sesión cancelado.');
    }
    if (code === 'auth/popup-blocked') {
      throw new Error(
        'El navegador bloqueó la ventana de inicio de sesión. Permite ventanas emergentes e inténtalo de nuevo.'
      );
    }
    if (code === 'auth/network-request-failed') {
      throw new Error('Error de red al conectar con Google. Revisa tu conexión e inténtalo de nuevo.');
    }
    throw err;
  }
}

export async function signOutUserProfile(): Promise<void> {
  await auth.signOut();
}

export function subscribeAuthUser(onChange: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, onChange);
}

function sanitizeId(raw: string): string {
  const cleaned = String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
  return cleaned || `item-${Date.now()}`;
}

const utf8Encoder = new TextEncoder();

function clampStr(val: unknown, maxBytes: number): string {
  const s = String(val ?? '').trim();
  if (!s) return '';
  if (utf8Encoder.encode(s).length <= maxBytes) return s;
  let out = '';
  let byteCount = 0;
  for (const ch of s) {
    const chBytes = utf8Encoder.encode(ch).length;
    if (byteCount + chBytes > maxBytes) break;
    out += ch;
    byteCount += chBytes;
  }
  return out.trim();
}

function sanitizeYouTubeMeta(yt?: YouTubeChannelInfo | null): YouTubeChannelInfo | undefined {
  if (!yt || !yt.id || !yt.title) return undefined;
  const out: YouTubeChannelInfo = {
    id: clampStr(yt.id, 128),
    title: clampStr(yt.title, 160),
  };
  if (yt.customUrl) out.customUrl = clampStr(yt.customUrl, 120);
  if (yt.thumbnailUrl) out.thumbnailUrl = clampStr(yt.thumbnailUrl, 1000);
  return out;
}

function sanitizeTikTokMeta(tt?: TikTokAccountInfo | null): TikTokAccountInfo | undefined {
  if (!tt || !tt.openId || !tt.displayName) return undefined;
  const out: TikTokAccountInfo = {
    openId: clampStr(tt.openId, 128),
    displayName: clampStr(tt.displayName, 160),
  };
  if (tt.avatarUrl) out.avatarUrl = clampStr(tt.avatarUrl, 1000);
  return out;
}

function sanitizeFacebookMeta(fb?: SavedFacebookMeta | null): SavedFacebookMeta | undefined {
  if (!fb || !fb.id || !fb.name) return undefined;
  const out: SavedFacebookMeta = {
    id: clampStr(fb.id, 128),
    name: clampStr(fb.name, 160),
  };
  if (fb.pictureUrl) out.pictureUrl = clampStr(fb.pictureUrl, 1000);
  if (fb.selectedPageId) out.selectedPageId = clampStr(fb.selectedPageId, 128);
  if (fb.selectedPageName) out.selectedPageName = clampStr(fb.selectedPageName, 160);
  return out;
}

export async function loadUserProfile(uid: string): Promise<UserProfileDoc | null> {
  const cleanUid = sanitizeId(uid);
  const path = `users/${cleanUid}`;
  try {
    const snap = await getDoc(doc(db, 'users', cleanUid));
    if (!snap.exists()) return null;
    return snap.data() as UserProfileDoc;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export interface SaveProfilePayload {
  orientation: AspectOrientation;
  exportResolution: ExportResolution;
  clipCount: 1 | 3 | 5;
  autoSubtitles: boolean;
  selectionCriteria: ClipSelectionCriteria;
  customHashtags: string;
  linkedYouTube?: YouTubeChannelInfo | null;
  linkedTikTok?: TikTokAccountInfo | null;
  linkedFacebook?: SavedFacebookMeta | null;
  selectedWatermarkId?: string | null;
  generatorMode?: GeneratorSourceMode;
  lastSourceUrl?: string;
  communitySort?: 'date' | 'view';
  communityTime?: 'day' | 'week' | 'month' | 'all';
}

export async function saveUserProfile(
  user: User,
  payload: SaveProfilePayload
): Promise<void> {
  const uid = sanitizeId(user.uid);
  const path = `users/${uid}`;
  const docRef = doc(db, 'users', uid);

  const yt = sanitizeYouTubeMeta(payload.linkedYouTube);
  const tt = sanitizeTikTokMeta(payload.linkedTikTok);
  const fb = sanitizeFacebookMeta(payload.linkedFacebook);

  const baseData: Record<string, unknown> = {
    uid,
    displayName: clampStr(user.displayName || user.email?.split('@')[0], 120) || 'Creador',
    email: clampStr(user.email || `${uid}@users.capaclip.app`, 200) || `${uid}@users.capaclip.app`,
    orientation: payload.orientation === 'horizontal' ? 'horizontal' : 'vertical',
    exportResolution: payload.exportResolution === '4k' ? '4k' : '1080p',
    clipCount: payload.clipCount === 1 || payload.clipCount === 5 ? payload.clipCount : 3,
    autoSubtitles: Boolean(payload.autoSubtitles),
    selectionCriteria:
      payload.selectionCriteria === 'chat' ||
      payload.selectionCriteria === 'reactions' ||
      payload.selectionCriteria === 'action' ||
      payload.selectionCriteria === 'talk'
        ? payload.selectionCriteria
        : 'auto',
    customHashtags: clampStr(payload.customHashtags, 300),
    updatedAt: serverTimestamp(),
  };

  if (user.photoURL) {
    baseData.photoURL = clampStr(user.photoURL, 1000);
  }
  if (payload.generatorMode === 'community-clips' || payload.generatorMode === 'live-vod') {
    baseData.generatorMode = payload.generatorMode;
  }
  if (typeof payload.lastSourceUrl === 'string') {
    baseData.lastSourceUrl = clampStr(payload.lastSourceUrl, 1000);
  }
  if (payload.communitySort === 'date' || payload.communitySort === 'view') {
    baseData.communitySort = payload.communitySort;
  }
  if (
    payload.communityTime === 'day' ||
    payload.communityTime === 'week' ||
    payload.communityTime === 'month' ||
    payload.communityTime === 'all'
  ) {
    baseData.communityTime = payload.communityTime;
  }

  return withDocLock(path, async () => {
    let existingSnap;
    try {
      existingSnap = await getDoc(docRef);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, path);
    }
    if (!existingSnap.exists()) {
      if (yt) baseData.linkedYouTube = yt;
      if (tt) baseData.linkedTikTok = tt;
      if (fb) baseData.linkedFacebook = fb;
      if (payload.selectedWatermarkId) {
        baseData.selectedWatermarkId = clampStr(payload.selectedWatermarkId, 128);
      }
      baseData.createdAt = serverTimestamp();
      try {
        await setDoc(docRef, baseData);
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    } else {
      const updateData: Record<string, unknown> = {
        ...baseData,
      };
      delete updateData.uid;
      if (payload.linkedYouTube !== undefined) {
        updateData.linkedYouTube = yt ? yt : deleteField();
      }
      if (payload.linkedTikTok !== undefined) {
        updateData.linkedTikTok = tt ? tt : deleteField();
      }
      if (payload.linkedFacebook !== undefined) {
        updateData.linkedFacebook = fb ? fb : deleteField();
      }
      if (payload.selectedWatermarkId !== undefined) {
        const cleanWmId = payload.selectedWatermarkId
          ? clampStr(payload.selectedWatermarkId, 128)
          : '';
        if (cleanWmId) {
          updateData.selectedWatermarkId = cleanWmId;
        } else if (existingSnap.data()?.selectedWatermarkId !== undefined) {
          updateData.selectedWatermarkId = deleteField();
        }
      }
      try {
        await updateDoc(docRef, updateData);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    }
  });
}

function sanitizeBoxForFirestore(
  b?: { left: number; top: number; width: number; height: number } | null
): Record<string, number> | undefined {
  if (
    !b ||
    !Number.isFinite(b.left) ||
    !Number.isFinite(b.top) ||
    !Number.isFinite(b.width) ||
    !Number.isFinite(b.height)
  ) {
    return undefined;
  }
  const width = Math.max(1, Math.min(100, Number(b.width)));
  const height = Math.max(1, Math.min(100, Number(b.height)));
  const left = Math.max(0, Math.min(100 - width, Number(b.left)));
  const top = Math.max(0, Math.min(100 - height, Number(b.top)));
  return {
    left: Number(left.toFixed(2)),
    top: Number(top.toFixed(2)),
    width: Number(width.toFixed(2)),
    height: Number(height.toFixed(2)),
  };
}

function sanitizeLayoutForFirestore(layout: DetectedLayoutResult): Record<string, unknown> {
  const out: Record<string, unknown> = {
    layoutType:
      layout?.layoutType === 'full-cam' ||
      layout?.layoutType === 'game-only' ||
      layout?.layoutType === 'dual-cam' ||
      layout?.layoutType === 'multi-cam'
        ? layout.layoutType
        : 'cam-corner',
    gameFocus: {
      x: Number.isFinite(layout?.gameFocus?.x) ? layout.gameFocus.x : 50,
      y: Number.isFinite(layout?.gameFocus?.y) ? layout.gameFocus.y : 50,
    },
    engine:
      layout?.engine === 'gemini-vision' || layout?.engine === 'manual'
        ? layout.engine
        : 'local-cv',
    reason: clampStr(layout?.reason || 'Encuadre automático', 240),
  };
  if (layout?.quadrant) {
    out.quadrant = clampStr(layout.quadrant, 32);
  }
  if (typeof layout?.cameraSplitPercent === 'number' && Number.isFinite(layout.cameraSplitPercent)) {
    out.cameraSplitPercent = Math.max(15, Math.min(80, Math.round(layout.cameraSplitPercent)));
  }
  const camBox = sanitizeBoxForFirestore(layout?.cameraBox);
  if (camBox) out.cameraBox = camBox;
  const secBox = sanitizeBoxForFirestore(layout?.secondaryCameraBox);
  if (secBox) out.secondaryCameraBox = secBox;
  const thirdBox = sanitizeBoxForFirestore(layout?.thirdCameraBox);
  if (thirdBox) out.thirdCameraBox = thirdBox;
  const fourthBox = sanitizeBoxForFirestore(layout?.fourthCameraBox);
  if (fourthBox) out.fourthCameraBox = fourthBox;
  const gameBox = sanitizeBoxForFirestore(layout?.gameBox);
  if (gameBox) out.gameBox = gameBox;
  return out;
}

function sanitizeCandidateForFirestore(cand?: ClipCandidate): Record<string, unknown> | undefined {
  if (!cand || !cand.id || !cand.streamUrl || !cand.sourceKind) return undefined;
  if (
    cand.sourceKind !== 'kick-clip' &&
    cand.sourceKind !== 'kick-vod' &&
    cand.sourceKind !== 'youtube' &&
    cand.sourceKind !== 'twitch-clip' &&
    cand.sourceKind !== 'direct'
  ) {
    return undefined;
  }
  const cleanId = clampStr(cand.id, 160);
  const cleanStreamUrl = clampStr(cand.streamUrl, 3000);
  if (!cleanId || !cleanStreamUrl) return undefined;
  const out: Record<string, unknown> = {
    id: cleanId,
    title: clampStr(cand.title, 200) || 'Momento destacado',
    duration: Math.max(0.5, Math.min(3600, Number(cand.duration) || 30)),
    streamUrl: cleanStreamUrl,
    sourceKind: cand.sourceKind,
  };
  if (typeof cand.startTime === 'number' && Number.isFinite(cand.startTime)) {
    out.startTime = cand.startTime;
  }
  if (typeof cand.endTime === 'number' && Number.isFinite(cand.endTime)) {
    out.endTime = cand.endTime;
  }
  if (typeof cand.views === 'number' && Number.isFinite(cand.views)) {
    out.views = cand.views;
  }
  if (typeof cand.score === 'number' && Number.isFinite(cand.score)) {
    out.score = cand.score;
  }
  if (cand.reason) out.reason = clampStr(cand.reason, 400);
  if (cand.thumbnailUrl) out.thumbnailUrl = clampStr(cand.thumbnailUrl, 1000);
  if (cand.creatorName) out.creatorName = clampStr(cand.creatorName, 120);
  if (cand.createdAtIso) out.createdAtIso = clampStr(cand.createdAtIso, 64);
  if (cand.categoryName) out.categoryName = clampStr(cand.categoryName, 160);
  if (cand.clipWebUrl) out.clipWebUrl = clampStr(cand.clipWebUrl, 1000);
  return out;
}

function sanitizeSubtitleCuesForFirestore(sess: GeneratedClipSession): SubtitleCue[] {
  const fromLayers =
    sess.layersVertical?.find((l) => l.kind === 'subtitle' && l.subtitleCues?.length)?.subtitleCues ||
    sess.layersHorizontal?.find((l) => l.kind === 'subtitle' && l.subtitleCues?.length)?.subtitleCues ||
    sess.subtitleCues ||
    [];
  return fromLayers
    .slice(0, 200)
    .map((cue, idx) => ({
      id: clampStr(cue.id || `cue-${idx}`, 64) || `cue-${idx}`,
      start: Number.isFinite(cue.start) ? Math.max(0, Number(cue.start.toFixed(2))) : 0,
      end: Number.isFinite(cue.end) ? Math.max(0.1, Number(cue.end.toFixed(2))) : 1,
      text: clampStr(cue.text, 200),
    }))
    .filter((cue) => cue.text.length > 0);
}

function sanitizeUploadsForFirestore(
  uploads?: Partial<Record<SocialPlatform, SocialUploadRecord>>,
  legacyYtVideoId?: string,
  legacyYtUrl?: string,
  createdAt?: number
): Record<string, unknown> | undefined {
  const merged: Partial<Record<SocialPlatform, SocialUploadRecord>> = { ...(uploads || {}) };
  if (!merged.youtube && (legacyYtVideoId || legacyYtUrl)) {
    merged.youtube = {
      platform: 'youtube',
      uploadedAt: createdAt || Date.now(),
      postId: legacyYtVideoId,
      postUrl: legacyYtUrl,
      statusLabel: 'Subido a YouTube',
    };
  }
  const out: Record<string, unknown> = {};
  for (const plat of ['youtube', 'tiktok', 'facebook'] as const) {
    const rec = merged[plat];
    if (!rec) continue;
    const cleanRec: Record<string, unknown> = {
      platform: plat,
      uploadedAt: Number.isFinite(rec.uploadedAt) ? rec.uploadedAt : Date.now(),
    };
    if (rec.postId) cleanRec.postId = clampStr(rec.postId, 160);
    if (rec.postUrl) cleanRec.postUrl = clampStr(rec.postUrl, 1000);
    if (rec.statusLabel) cleanRec.statusLabel = clampStr(rec.statusLabel, 160);
    if (rec.privacy) cleanRec.privacy = clampStr(rec.privacy, 64);
    out[plat] = cleanRec;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export async function upsertUserClip(uid: string, sess: GeneratedClipSession): Promise<void> {
  const cleanUid = sanitizeId(uid);
  if (!auth.currentUser || auth.currentUser.uid !== cleanUid || !auth.currentUser.emailVerified) {
    return;
  }
  const clipId = sanitizeId(sess.id);
  const path = `users/${cleanUid}/clips/${clipId}`;
  const clipRef = doc(db, 'users', cleanUid, 'clips', clipId);

  const safeDuration = Math.max(0.5, Math.min(3600, Number(sess.duration) || 15));
  const payload: Record<string, unknown> = {
    id: clipId,
    ownerId: cleanUid,
    mediaId: clampStr(sess.mediaId, 128) || clipId,
    title: clampStr(sess.title, 160) || 'Clip destacado',
    duration: safeDuration,
    clientCreatedAt: Number.isFinite(sess.createdAt) ? sess.createdAt : Date.now(),
    layout: sanitizeLayoutForFirestore(sess.layout),
    updatedAt: serverTimestamp(),
  };

  if (sess.aiDescription) payload.aiDescription = clampStr(sess.aiDescription, 800);
  if (sess.selectionReason) payload.selectionReason = clampStr(sess.selectionReason, 400);
  if (sess.sourceUrl) payload.sourceUrl = clampStr(sess.sourceUrl, 1000);
  if (sess.thumbnailUrl) payload.thumbnailUrl = clampStr(sess.thumbnailUrl, 1000);
  if (typeof sess.sourceWidth === 'number' && Number.isFinite(sess.sourceWidth)) {
    payload.sourceWidth = Math.max(0, Math.min(8192, Math.round(sess.sourceWidth)));
  }
  if (typeof sess.sourceHeight === 'number' && Number.isFinite(sess.sourceHeight)) {
    payload.sourceHeight = Math.max(0, Math.min(8192, Math.round(sess.sourceHeight)));
  }
  if (sess.serverClipId) payload.serverClipId = clampStr(sess.serverClipId, 128);
  if (sess.renderedClipId) payload.renderedClipId = clampStr(sess.renderedClipId, 128);
  if (sess.renderedOrientation === 'vertical' || sess.renderedOrientation === 'horizontal') {
    payload.renderedOrientation = sess.renderedOrientation;
  }
  if (sess.renderedResolution === '1080p' || sess.renderedResolution === '4k') {
    payload.renderedResolution = sess.renderedResolution;
  }

  const cand = sanitizeCandidateForFirestore(sess.sourceCandidate);
  if (cand) payload.sourceCandidate = cand;

  const uploads = sanitizeUploadsForFirestore(
    sess.uploads,
    sess.youtubeVideoId,
    sess.youtubeUploadUrl,
    sess.createdAt
  );
  if (uploads) payload.uploads = uploads;
  const subtitleCues = sanitizeSubtitleCuesForFirestore(sess);
  if (subtitleCues.length > 0) payload.subtitleCues = subtitleCues;
  if (sess.watermarkId) payload.watermarkId = clampStr(sess.watermarkId, 128);
  if (sess.watermarkCreatorName) {
    payload.watermarkCreatorName = clampStr(sess.watermarkCreatorName, 120);
  }
  if (sess.pageWatermarkId) payload.pageWatermarkId = clampStr(sess.pageWatermarkId, 128);
  if (sess.pageWatermarkName) {
    payload.pageWatermarkName = clampStr(sess.pageWatermarkName, 120);
  }

  return withDocLock(path, async () => {
    let existingSnap;
    try {
      existingSnap = await getDoc(clipRef);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, path);
    }
    if (!existingSnap.exists()) {
      payload.createdAt = serverTimestamp();
      try {
        await setDoc(clipRef, payload);
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    } else {
      const updatePayload: Record<string, unknown> = {
        updatedAt: serverTimestamp(),
        title: payload.title,
        layout: payload.layout,
        duration: payload.duration,
      };
      if (payload.aiDescription !== undefined) updatePayload.aiDescription = payload.aiDescription;
      if (payload.selectionReason !== undefined) {
        updatePayload.selectionReason = payload.selectionReason;
      }
      if (payload.sourceUrl !== undefined) updatePayload.sourceUrl = payload.sourceUrl;
      if (payload.thumbnailUrl !== undefined) updatePayload.thumbnailUrl = payload.thumbnailUrl;
      if (payload.sourceWidth !== undefined) updatePayload.sourceWidth = payload.sourceWidth;
      if (payload.sourceHeight !== undefined) updatePayload.sourceHeight = payload.sourceHeight;
      if (payload.sourceCandidate !== undefined) {
        updatePayload.sourceCandidate = payload.sourceCandidate;
      }
      if (payload.serverClipId !== undefined) updatePayload.serverClipId = payload.serverClipId;
      if (payload.renderedClipId !== undefined) updatePayload.renderedClipId = payload.renderedClipId;
      if (payload.renderedOrientation !== undefined) {
        updatePayload.renderedOrientation = payload.renderedOrientation;
      }
      if (payload.renderedResolution !== undefined) {
        updatePayload.renderedResolution = payload.renderedResolution;
      }
      if (payload.uploads !== undefined) updatePayload.uploads = payload.uploads;
      if (subtitleCues.length > 0) {
        updatePayload.subtitleCues = subtitleCues;
      } else if (existingSnap.data()?.subtitleCues !== undefined) {
        updatePayload.subtitleCues = deleteField();
      }
      if (sess.watermarkId) {
        updatePayload.watermarkId = clampStr(sess.watermarkId, 128);
      } else if (existingSnap.data()?.watermarkId) {
        updatePayload.watermarkId = deleteField();
      }
      if (sess.watermarkCreatorName) {
        updatePayload.watermarkCreatorName = clampStr(sess.watermarkCreatorName, 120);
      } else if (existingSnap.data()?.watermarkCreatorName) {
        updatePayload.watermarkCreatorName = deleteField();
      }
      if (sess.pageWatermarkId) {
        updatePayload.pageWatermarkId = clampStr(sess.pageWatermarkId, 128);
      } else if (existingSnap.data()?.pageWatermarkId) {
        updatePayload.pageWatermarkId = deleteField();
      }
      if (sess.pageWatermarkName) {
        updatePayload.pageWatermarkName = clampStr(sess.pageWatermarkName, 120);
      } else if (existingSnap.data()?.pageWatermarkName) {
        updatePayload.pageWatermarkName = deleteField();
      }
      try {
        await updateDoc(clipRef, updatePayload);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    }
  });
}

export async function deleteUserClip(uid: string, clipId: string): Promise<void> {
  const cleanUid = sanitizeId(uid);
  const cleanClipId = sanitizeId(clipId);
  const path = `users/${cleanUid}/clips/${cleanClipId}`;
  try {
    await deleteDoc(doc(db, 'users', cleanUid, 'clips', cleanClipId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function clearAllUserClips(uid: string, clipIds: string[]): Promise<void> {
  const cleanUid = sanitizeId(uid);
  if (clipIds.length === 0) return;
  const path = `users/${cleanUid}/clips`;
  try {
    const batch = writeBatch(db);
    for (const rawId of clipIds.slice(0, 250)) {
      batch.delete(doc(db, 'users', cleanUid, 'clips', sanitizeId(rawId)));
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export interface StoredClipDoc {
  id: string;
  ownerId: string;
  mediaId: string;
  title: string;
  aiDescription?: string;
  selectionReason?: string;
  duration: number;
  clientCreatedAt: number;
  sourceUrl?: string;
  thumbnailUrl?: string;
  sourceWidth?: number;
  sourceHeight?: number;
  serverClipId?: string;
  renderedClipId?: string;
  renderedOrientation?: AspectOrientation;
  renderedResolution?: ExportResolution;
  layout: DetectedLayoutResult;
  sourceCandidate?: ClipCandidate;
  uploads?: Partial<Record<SocialPlatform, SocialUploadRecord>>;
  subtitleCues?: SubtitleCue[];
  watermarkId?: string;
  watermarkCreatorName?: string;
  pageWatermarkId?: string;
  pageWatermarkName?: string;
}

export function subscribeUserClips(
  uid: string,
  onClips: (docs: StoredClipDoc[]) => void,
  onError?: (err: Error) => void
): () => void {
  const cleanUid = sanitizeId(uid);
  const path = `users/${cleanUid}/clips`;
  const q = query(collection(db, 'users', cleanUid, 'clips'), where('ownerId', '==', cleanUid));

  return onSnapshot(
    q,
    (snapshot) => {
      const items: StoredClipDoc[] = snapshot.docs.map((d) => d.data() as StoredClipDoc);
      items.sort((a, b) => (b.clientCreatedAt || 0) - (a.clientCreatedAt || 0));
      onClips(items.slice(0, 200));
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export interface StoredWatermarkDoc {
  id: string;
  ownerId: string;
  creatorName: string;
  kind?: 'creator' | 'page';
  isActive?: boolean;
  imageDataUrl: string;
  naturalWidth?: number;
  naturalHeight?: number;
  scalePercent: number;
  posX?: number;
  posY: number;
  clientCreatedAt: number;
}

export async function upsertUserWatermark(
  uid: string,
  wm: CreatorWatermark
): Promise<void> {
  const cleanUid = sanitizeId(uid);
  if (!auth.currentUser || auth.currentUser.uid !== cleanUid || !auth.currentUser.emailVerified) {
    return;
  }
  const wmId = sanitizeId(wm.id);
  const path = `users/${cleanUid}/watermarks/${wmId}`;
  const wmRef = doc(db, 'users', cleanUid, 'watermarks', wmId);

  const cleanDataUrl = String(wm.imageDataUrl || '').replace(/\s+/g, '');
  if (
    cleanDataUrl.length < 20 ||
    cleanDataUrl.length > 650000 ||
    !/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(cleanDataUrl)
  ) {
    throw new Error('La imagen de la marca de agua excede el límite permitido o no es válida.');
  }

  const safeScale = Math.max(5, Math.min(200, Number(wm.scalePercent) || 70));
  const rawPosX = typeof wm.posX === 'number' && Number.isFinite(wm.posX) ? wm.posX : 50;
  const safePosX = Math.max(0, Math.min(100, rawPosX));
  const safePosY = Math.max(0, Math.min(1920, Number.isFinite(wm.posY) ? wm.posY : 1411));
  const payload: Record<string, unknown> = {
    id: wmId,
    ownerId: cleanUid,
    creatorName: clampStr(wm.creatorName, 120) || (wm.kind === 'page' ? 'Mi página de clips' : 'Creador'),
    kind: wm.kind === 'page' ? 'page' : 'creator',
    isActive: wm.isActive !== false,
    imageDataUrl: cleanDataUrl,
    scalePercent: Number(safeScale.toFixed(2)),
    posX: Number(safePosX.toFixed(2)),
    posY: Number(safePosY.toFixed(1)),
    clientCreatedAt: Number.isFinite(wm.createdAt) ? wm.createdAt : Date.now(),
    updatedAt: serverTimestamp(),
  };

  if (typeof wm.naturalWidth === 'number' && Number.isFinite(wm.naturalWidth)) {
    payload.naturalWidth = Math.max(1, Math.min(4096, Math.round(wm.naturalWidth)));
  }
  if (typeof wm.naturalHeight === 'number' && Number.isFinite(wm.naturalHeight)) {
    payload.naturalHeight = Math.max(1, Math.min(4096, Math.round(wm.naturalHeight)));
  }

  return withDocLock(path, async () => {
    let existingSnap;
    try {
      existingSnap = await getDoc(wmRef);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, path);
    }
    if (!existingSnap.exists()) {
      payload.createdAt = serverTimestamp();
      try {
        await setDoc(wmRef, payload);
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, path);
      }
    } else {
      const updatePayload: Record<string, unknown> = {
        creatorName: payload.creatorName,
        kind: payload.kind,
        isActive: payload.isActive,
        imageDataUrl: payload.imageDataUrl,
        scalePercent: payload.scalePercent,
        posX: payload.posX,
        posY: payload.posY,
        updatedAt: serverTimestamp(),
      };
      if (payload.naturalWidth !== undefined) updatePayload.naturalWidth = payload.naturalWidth;
      if (payload.naturalHeight !== undefined) updatePayload.naturalHeight = payload.naturalHeight;
      try {
        await updateDoc(wmRef, updatePayload);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    }
  });
}

export async function deleteUserWatermark(uid: string, watermarkId: string): Promise<void> {
  const cleanUid = sanitizeId(uid);
  const cleanWmId = sanitizeId(watermarkId);
  const path = `users/${cleanUid}/watermarks/${cleanWmId}`;
  try {
    await deleteDoc(doc(db, 'users', cleanUid, 'watermarks', cleanWmId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export function subscribeUserWatermarks(
  uid: string,
  onWatermarks: (docs: StoredWatermarkDoc[]) => void,
  onError?: (err: Error) => void
): () => void {
  const cleanUid = sanitizeId(uid);
  const path = `users/${cleanUid}/watermarks`;
  const q = query(collection(db, 'users', cleanUid, 'watermarks'), where('ownerId', '==', cleanUid));

  return onSnapshot(
    q,
    (snapshot) => {
      const items: StoredWatermarkDoc[] = snapshot.docs.map((d) => d.data() as StoredWatermarkDoc);
      items.sort((a, b) => (b.clientCreatedAt || 0) - (a.clientCreatedAt || 0));
      onWatermarks(items.slice(0, 100));
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}
