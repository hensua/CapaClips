export type AspectOrientation = 'vertical' | 'horizontal';

export type ExportResolution = '1080p' | '4k';

export type LayerKind =
  | 'video'
  | 'camera'
  | 'image'
  | 'text'
  | 'subtitle'
  | 'audio';

export type CameraPresetId =
  | 'top-split'
  | 'bottom-split'
  | 'top-right'
  | 'top-left'
  | 'bottom-right'
  | 'bottom-left'
  | 'circle-top-right'
  | 'full';

export type SubtitleStylePreset = 'tiktok-bold' | 'dark-box' | 'accent-pill' | 'clean-shadow';

export interface SubtitleCue {
  id: string;
  start: number;
  end: number;
  text: string;
}

export interface EditorLayer {
  id: string;
  name: string;
  kind: LayerKind;
  mediaId?: string;
  mediaUrl?: string;
  sourceDuration?: number;

  // Timeline placement (seconds)
  startTime: number;
  duration: number;
  trimStart: number;

  // Spatial layout in percentage of canvas (0..100)
  x: number; // center X (%)
  y: number; // center Y (%)
  width: number; // (%)
  height: number; // (%)
  rotation: number; // degrees
  opacity: number; // 0..1
  objectFit: 'cover' | 'contain';
  cropZoom?: number; // 1..6
  cropX?: number; // -50..50 (%)
  cropY?: number; // -50..50 (%)
  cropLeft?: number; // 0..90 (%)
  cropRight?: number; // 0..90 (%)
  cropTop?: number; // 0..90 (%)
  cropBottom?: number; // 0..90 (%)
  borderRadius: number; // 0..50 (% of min side, 50 = circle/oval)
  borderWidth: number; // px at 1080p base
  borderColor: string;

  // Audio controls
  volume: number; // 0..1
  muted: boolean;

  // Layer controls
  visible: boolean;
  locked: boolean;

  // Camera specific
  cameraPreset?: CameraPresetId;

  // Text layer specific
  textContent?: string;
  fontSize?: number; // px at 1080p base
  fontWeight?: '600' | '700' | '800';
  textColor?: string;
  bgColor?: string;
  textAlign?: 'left' | 'center' | 'right';
  shadow?: boolean;

  // Subtitle layer specific
  subtitleCues?: SubtitleCue[];
  subtitleStyle?: SubtitleStylePreset;
  subtitleHighlightColor?: string;

  // Watermark layer specific
  watermarkId?: string;
  watermarkRole?: 'creator' | 'page';
}

export type MediaKind = 'video' | 'image' | 'audio';

export interface TempMediaItem {
  id: string;
  name: string;
  kind: MediaKind;
  mimeType: string;
  sizeBytes: number;
  duration: number; // seconds (0 for images)
  width?: number;
  height?: number;
  createdAt: number;
  lastUsedAt: number;
  isCameraSource?: boolean;
  blob: Blob;
  objectUrl?: string;
  serverClipId?: string;
}

export interface LibrarySettings {
  maxVideos: number;
  autoEvictOldest: boolean;
}

export interface ExportProgress {
  active: boolean;
  progress: number; // 0..100
  resolution: ExportResolution;
  stage: 'preparing' | 'rendering' | 'finalizing' | 'done' | 'error';
  message: string;
  downloadUrl?: string;
  fileName?: string;
}

export type LinkPlatform = 'kick' | 'youtube' | 'twitch' | 'direct';

export type ClipSourceKind =
  | 'kick-clip'
  | 'kick-vod'
  | 'youtube'
  | 'twitch-clip'
  | 'direct';

export type GeneratorSourceMode = 'live-vod' | 'community-clips';

export interface ClipCandidate {
  id: string;
  title: string;
  duration: number;
  startTime?: number;
  endTime?: number;
  views?: number;
  score?: number;
  reason?: string;
  thumbnailUrl?: string;
  streamUrl: string;
  sourceKind: ClipSourceKind;
  creatorName?: string;
  createdAtIso?: string;
  categoryName?: string;
  clipWebUrl?: string;
}

export interface ResolveLinkResult {
  ok: boolean;
  platform: LinkPlatform;
  sourceTitle: string;
  channelName?: string;
  thumbnailUrl?: string;
  isLiveNow?: boolean;
  vodStreamUrl?: string;
  vodDuration?: number;
  vodChatContext?: {
    platform: 'kick' | 'youtube';
    channelId?: number;
    vodStartIso?: string;
    youtubeUrl?: string;
  };
  needsYouTubeCookies?: boolean;
  error?: string;
  candidates: ClipCandidate[];
}

export type AutoLayoutMode =
  | 'cam-corner'
  | 'full-cam'
  | 'game-only'
  | 'dual-cam'
  | 'multi-cam';
export type CamQuadrant = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export type DualCamSplitMode = 'side-by-side' | 'top-corners' | 'bottom-corners';

export interface NormalizedCropBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DetectedLayoutResult {
  layoutType: AutoLayoutMode;
  quadrant?: CamQuadrant;
  cameraBox?: NormalizedCropBox;
  secondaryCameraBox?: NormalizedCropBox;
  thirdCameraBox?: NormalizedCropBox;
  fourthCameraBox?: NormalizedCropBox;
  gameBox?: NormalizedCropBox;
  cameraSplitPercent?: number;
  gameFocus: { x: number; y: number };
  engine: 'gemini-vision' | 'local-cv' | 'manual';
  reason: string;
}

export type ClipSelectionCriteria = 'auto' | 'chat' | 'reactions' | 'action' | 'talk';

export interface GeneratedClipSession {
  id: string;
  title: string;
  mediaId: string;
  duration: number;
  createdAt: number;
  sourceUrl?: string;
  sourceCandidate?: ClipCandidate;
  selectionReason?: string;
  sourceWidth?: number;
  sourceHeight?: number;
  mediaAvailable?: boolean;
  thumbnailUrl?: string;
  layout: DetectedLayoutResult;
  layersVertical: EditorLayer[];
  layersHorizontal: EditorLayer[];
  renderedUrl?: string;
  renderedFileName?: string;
  renderedClipId?: string;
  renderedSizeBytes?: number;
  renderedOrientation?: AspectOrientation;
  renderedResolution?: ExportResolution;
  isRendering?: boolean;
  renderError?: string | null;
  serverClipId?: string;
  rawMediaUrl?: string;
  rawSizeBytes?: number;
  aiDescription?: string;
  youtubeVideoId?: string;
  youtubeUploadUrl?: string;
  uploads?: Partial<Record<SocialPlatform, SocialUploadRecord>>;
  watermarkId?: string;
  watermarkCreatorName?: string;
  pageWatermarkId?: string;
  pageWatermarkName?: string;
  subtitleCues?: SubtitleCue[];
}

export interface CreatorWatermark {
  id: string;
  creatorName: string;
  kind?: 'creator' | 'page';
  isActive?: boolean;
  imageDataUrl: string;
  naturalWidth?: number;
  naturalHeight?: number;
  scalePercent: number;
  posX?: number;
  posY: number;
  createdAt: number;
}

export type SocialPlatform = 'youtube' | 'tiktok' | 'facebook';

export interface SocialUploadRecord {
  platform: SocialPlatform;
  uploadedAt: number;
  postId?: string;
  postUrl?: string;
  statusLabel?: string;
  privacy?: string;
}

export type YouTubePrivacyStatus = 'private' | 'unlisted' | 'public';

export interface YouTubeChannelInfo {
  id: string;
  title: string;
  customUrl?: string;
  thumbnailUrl?: string;
}

export interface TikTokAccountInfo {
  openId: string;
  displayName: string;
  avatarUrl?: string;
}

export interface FacebookPageInfo {
  id: string;
  name: string;
  pictureUrl?: string;
}

export interface FacebookAccountInfo {
  id: string;
  name: string;
  pictureUrl?: string;
  pages: FacebookPageInfo[];
}

export interface SavedFacebookMeta {
  id: string;
  name: string;
  pictureUrl?: string;
  selectedPageId?: string;
  selectedPageName?: string;
}

export interface UserProfileDoc {
  uid: string;
  displayName: string;
  email: string;
  photoURL?: string;
  orientation: AspectOrientation;
  exportResolution: ExportResolution;
  clipCount: 1 | 3 | 5;
  autoSubtitles: boolean;
  selectionCriteria: ClipSelectionCriteria;
  customHashtags: string;
  linkedYouTube?: YouTubeChannelInfo;
  linkedTikTok?: TikTokAccountInfo;
  linkedFacebook?: SavedFacebookMeta;
  selectedWatermarkId?: string;
  generatorMode?: GeneratorSourceMode;
  lastSourceUrl?: string;
  communitySort?: 'date' | 'view';
  communityTime?: 'day' | 'week' | 'month' | 'all';
}
