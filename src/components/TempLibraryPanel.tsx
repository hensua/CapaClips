import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Captions,
  Film,
  HardDrive,
  Image as ImageIcon,
  Link2,
  Loader2,
  Music,
  PlayCircle,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  Video,
} from 'lucide-react';
import { LibrarySettings, MediaKind, TempMediaItem } from '../types/editor';
import { formatBytes } from '../utils/tempLibrary';

const videoThumbCache = new Map<string, string>();

const LibraryVideoThumb: React.FC<{
  itemId: string;
  objectUrl: string;
  isCamera?: boolean;
}> = React.memo(({ itemId, objectUrl, isCamera }) => {
  const [thumbUrl, setThumbUrl] = useState<string | null>(() => videoThumbCache.get(itemId) || null);

  useEffect(() => {
    if (videoThumbCache.has(itemId)) {
      setThumbUrl(videoThumbCache.get(itemId)!);
      return;
    }
    let cancelled = false;
    const vid = document.createElement('video');
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = 'metadata';

    const release = () => {
      vid.onloadeddata = null;
      vid.onseeked = null;
      vid.onerror = null;
      vid.pause();
      vid.removeAttribute('src');
      vid.load();
    };

    const capture = () => {
      if (cancelled || !vid.videoWidth || !vid.videoHeight) return;
      try {
        const c = document.createElement('canvas');
        c.width = 88;
        c.height = 72;
        const ctx = c.getContext('2d');
        if (ctx) {
          ctx.drawImage(vid, 0, 0, c.width, c.height);
          const url = c.toDataURL('image/jpeg', 0.72);
          videoThumbCache.set(itemId, url);
          if (!cancelled) setThumbUrl(url);
        }
      } catch {
        // ignore
      } finally {
        release();
      }
    };

    vid.onloadeddata = () => {
      if (vid.readyState >= 2 && vid.videoWidth > 0) {
        capture();
      }
    };
    vid.onerror = release;
    vid.src = objectUrl;
    vid.load();

    return () => {
      cancelled = true;
      release();
    };
  }, [itemId, objectUrl]);

  if (thumbUrl) {
    return (
      <img
        src={thumbUrl}
        alt=""
        className="w-full h-full object-cover pointer-events-none"
      />
    );
  }
  return isCamera ? (
    <Camera className="w-4 h-4 text-rose-400" />
  ) : (
    <Film className="w-4 h-4 text-indigo-400" />
  );
});

interface TempLibraryPanelProps {
  items: TempMediaItem[];
  settings: LibrarySettings;
  isGeneratingDemo: boolean;
  evictionNotice: string | null;
  convertingNotice?: string | null;
  onUpdateSettings: (patch: Partial<LibrarySettings>) => void;
  onUploadFiles: (files: FileList | File[], preferredKind?: MediaKind, isCamera?: boolean) => void;
  onOpenCameraRecorder: () => void;
  onLoadDemoProject: () => void;
  onAddToTimeline: (item: TempMediaItem, asCamera?: boolean) => void;
  onAutoClipVideo?: (item: TempMediaItem) => void;
  onOpenAutoLink?: () => void;
  onGenerateSubtitlesFromItem: (item: TempMediaItem) => void;
  onDeleteItem: (id: string) => void;
  onClearAll: () => void;
}

export const TempLibraryPanel: React.FC<TempLibraryPanelProps> = ({
  items,
  settings,
  isGeneratingDemo,
  evictionNotice,
  convertingNotice,
  onUpdateSettings,
  onUploadFiles,
  onOpenCameraRecorder,
  onLoadDemoProject,
  onAddToTimeline,
  onAutoClipVideo,
  onOpenAutoLink,
  onGenerateSubtitlesFromItem,
  onDeleteItem,
  onClearAll,
}) => {
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);

  const videoCount = items.filter((i) => i.kind === 'video').length;
  const totalBytes = items.reduce((acc, i) => acc + i.sizeBytes, 0);

  return (
    <div className="flex flex-col h-full bg-[#10141C] text-slate-100">
      {/* Header & Storage Limit Controls */}
      <div className="p-3 border-b border-[#1E2430] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <HardDrive className="w-4 h-4 text-rose-400 shrink-0" />
            <h2 className="text-sm font-semibold text-white truncate">
              Biblioteca Temporal
            </h2>
          </div>
          {items.length > 0 && (
            <button
              type="button"
              onClick={onClearAll}
              className="text-xs text-slate-400 hover:text-rose-400 transition-colors whitespace-nowrap shrink-0"
            >
              Vaciar todo
            </button>
          )}
        </div>

        {/* Video Capacity Bar & Limit Selector */}
        <div className="p-2.5 rounded-lg bg-[#151B26] border border-[#222A3A] space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-300 font-mono-tabular">
              {videoCount} / {settings.maxVideos} videos
            </span>
            <span className="text-slate-400 font-mono-tabular">
              {formatBytes(totalBytes)} en caché
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-[#0B0E14] overflow-hidden">
            <div
              style={{
                width: `${Math.min(100, (videoCount / Math.max(1, settings.maxVideos)) * 100)}%`,
              }}
              className={`h-full transition-all duration-200 ${
                videoCount >= settings.maxVideos ? 'bg-amber-500' : 'bg-[#E11D48]'
              }`}
            />
          </div>

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <label htmlFor="max-videos-select" className="text-[11px] text-slate-400">
              Máximo de videos:
            </label>
            <select
              id="max-videos-select"
              value={settings.maxVideos}
              onChange={(e) => onUpdateSettings({ maxVideos: Number(e.target.value) })}
              className="bg-[#0B0E14] border border-[#283144] rounded px-2 py-1 text-xs font-mono-tabular text-slate-200 focus:outline-none focus:border-[#E11D48]"
            >
              {[2, 3, 4, 6, 8, 10].map((n) => (
                <option key={n} value={n}>
                  {n} videos
                </option>
              ))}
            </select>
          </div>

          <label className="flex items-center gap-2 text-[11px] text-slate-400 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={settings.autoEvictOldest}
              onChange={(e) => onUpdateSettings({ autoEvictOldest: e.target.checked })}
              className="rounded border-slate-600 bg-[#0B0E14] text-[#E11D48] focus:ring-0"
            />
            <span>Reemplazar video más antiguo al superar límite</span>
          </label>
        </div>

        {convertingNotice && (
          <div className="flex items-center gap-2 px-2.5 py-2 rounded-md bg-indigo-500/15 border border-indigo-400/35 text-[11px] text-indigo-100">
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-indigo-300" />
            <span>{convertingNotice}</span>
          </div>
        )}

        {evictionNotice && (
          <div className="px-2.5 py-1.5 rounded-md bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200">
            {evictionNotice}
          </div>
        )}

        {/* Quick Upload & Record Actions */}
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => videoInputRef.current?.click()}
            className="min-h-[40px] flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg bg-[#1A2130] hover:bg-[#232D40] text-xs font-medium text-slate-100 transition-colors"
          >
            <Upload className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
            <span className="truncate">Subir Juego/Video</span>
          </button>
          <button
            type="button"
            onClick={() => cameraInputRef.current?.click()}
            className="min-h-[40px] flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg bg-[#1A2130] hover:bg-[#232D40] text-xs font-medium text-slate-100 transition-colors"
          >
            <Camera className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            <span className="truncate">Subir Cámara</span>
          </button>
          <button
            type="button"
            onClick={() => imageInputRef.current?.click()}
            className="min-h-[40px] flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg bg-[#1A2130] hover:bg-[#232D40] text-xs font-medium text-slate-100 transition-colors"
          >
            <ImageIcon className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span className="truncate">Subir Imagen</span>
          </button>
          <button
            type="button"
            onClick={() => audioInputRef.current?.click()}
            className="min-h-[40px] flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg bg-[#1A2130] hover:bg-[#232D40] text-xs font-medium text-slate-100 transition-colors"
          >
            <Music className="w-3.5 h-3.5 text-teal-400 shrink-0" />
            <span className="truncate">Subir Audio</span>
          </button>
        </div>

        <div className="grid grid-cols-1 gap-1.5">
          {onOpenAutoLink && (
            <button
              type="button"
              onClick={onOpenAutoLink}
              className="min-h-[40px] flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white transition-colors"
            >
              <Link2 className="w-3.5 h-3.5 shrink-0" />
              <span>Sacar clips desde Link</span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenCameraRecorder}
            className="min-h-[40px] flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#E11D48]/15 hover:bg-[#E11D48]/25 border border-[#E11D48]/35 text-xs font-semibold text-rose-200 transition-colors"
          >
            <Video className="w-3.5 h-3.5 shrink-0" />
            <span>Grabar cámara en vivo</span>
          </button>

          <button
            type="button"
            onClick={onLoadDemoProject}
            disabled={isGeneratingDemo}
            className="min-h-[38px] flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#151B26] hover:bg-[#1E2636] border border-[#283144] text-xs font-medium text-slate-300 transition-colors disabled:opacity-50"
          >
            {isGeneratingDemo ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <PlayCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            )}
            <span>
              {isGeneratingDemo
                ? 'Generando clips de prueba...'
                : 'Cargar demo Cámara + Juego'}
            </span>
          </button>
        </div>

        {/* Hidden file inputs */}
        <input
          ref={videoInputRef}
          type="file"
          accept="video/*,.mp4,.m4v,.mov,.mkv,.avi,.webm,.flv,.wmv,.ts,.m2ts,.mts,.3gp,.3g2,.ogv,.mpg,.mpeg,.vob,.asf,.rmvb"
          multiple
          className="hidden"
          onChange={(e) => {
            const list = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = '';
            if (list.length) onUploadFiles(list, 'video', false);
          }}
        />
        <input
          ref={cameraInputRef}
          type="file"
          accept="video/*,.mp4,.m4v,.mov,.mkv,.avi,.webm,.flv,.wmv,.ts,.m2ts,.mts,.3gp,.3g2,.ogv,.mpg,.mpeg,.vob,.asf,.rmvb"
          className="hidden"
          onChange={(e) => {
            const list = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = '';
            if (list.length) onUploadFiles(list, 'video', true);
          }}
        />
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*,.png,.jpg,.jpeg,.webp,.gif,.bmp,.avif,.svg"
          multiple
          className="hidden"
          onChange={(e) => {
            const list = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = '';
            if (list.length) onUploadFiles(list, 'image', false);
          }}
        />
        <input
          ref={audioInputRef}
          type="file"
          accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.oga,.opus,.flac,.wma,.amr,.aiff,.aif,.ac3"
          multiple
          className="hidden"
          onChange={(e) => {
            const list = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = '';
            if (list.length) onUploadFiles(list, 'audio', false);
          }}
        />
      </div>

      {/* Temporary Media List */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2">
        {items.length === 0 ? (
          <div className="text-center py-8 px-3">
            <p className="text-xs font-medium text-slate-300">
              Tu biblioteca temporal está vacía
            </p>
            <p className="text-[11px] text-slate-500 mt-1">
              Admite MP4, MOV, MKV, AVI, WebM, WMV, FLV, TS, 3GP y más. Los archivos incompatibles se optimizan automáticamente.
            </p>
          </div>
        ) : (
          items.map((item) => (
            <div
              key={item.id}
              className="p-2.5 rounded-lg bg-[#151B26] border border-[#222A3A] space-y-2"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-11 h-9 rounded-md bg-[#0E121A] border border-[#222A3A] flex items-center justify-center shrink-0 overflow-hidden">
                    {item.kind === 'video' && item.objectUrl ? (
                      <LibraryVideoThumb
                        itemId={item.id}
                        objectUrl={item.objectUrl}
                        isCamera={item.isCameraSource}
                      />
                    ) : item.kind === 'image' && item.objectUrl ? (
                      <img
                        src={item.objectUrl}
                        alt={item.name}
                        className="w-full h-full object-cover pointer-events-none"
                      />
                    ) : item.kind === 'video' ? (
                      item.isCameraSource ? (
                        <Camera className="w-4 h-4 text-rose-400" />
                      ) : (
                        <Film className="w-4 h-4 text-indigo-400" />
                      )
                    ) : item.kind === 'image' ? (
                      <ImageIcon className="w-4 h-4 text-emerald-400" />
                    ) : (
                      <Music className="w-4 h-4 text-teal-400" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-100 truncate">
                      {item.name}
                    </div>
                    <div className="text-[11px] font-mono-tabular text-slate-400 truncate">
                      {item.kind === 'image'
                        ? `${item.width || '?'}×${item.height || '?'}`
                        : `${item.duration.toFixed(1)}s`}{' '}
                      · {formatBytes(item.sizeBytes)}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onDeleteItem(item.id)}
                  className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 shrink-0"
                  title="Eliminar de biblioteca temporal"
                  aria-label="Eliminar archivo temporal"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {item.kind === 'video' ? (
                  <>
                    {onAutoClipVideo && (
                      <button
                        type="button"
                        onClick={() => onAutoClipVideo(item)}
                        className="w-full min-h-[34px] flex items-center justify-center gap-1 px-2 py-1 rounded bg-[#E11D48]/15 hover:bg-[#E11D48]/25 border border-[#E11D48]/35 text-[11px] font-semibold text-rose-200 whitespace-nowrap"
                        title="Detecta cámara y juego y acomoda el clip automáticamente"
                      >
                        <Sparkles className="w-3 h-3" />
                        <span>Auto-acomodar Cámara + Juego</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onAddToTimeline(item, false)}
                      className="flex-1 min-h-[34px] flex items-center justify-center gap-1 px-2 py-1 rounded bg-[#1E2636] hover:bg-[#2A354B] text-[11px] font-medium text-slate-100 whitespace-nowrap"
                    >
                      <Plus className="w-3 h-3" />
                      <span>Usar como Juego</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onAddToTimeline(item, true)}
                      className="flex-1 min-h-[34px] flex items-center justify-center gap-1 px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 text-[11px] font-medium text-rose-200 whitespace-nowrap"
                    >
                      <Camera className="w-3 h-3" />
                      <span>Usar como Cámara</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => onAddToTimeline(item, false)}
                    className="flex-1 min-h-[34px] flex items-center justify-center gap-1 px-2 py-1 rounded bg-[#1E2636] hover:bg-[#2A354B] text-[11px] font-medium text-slate-100 whitespace-nowrap"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Montar capa</span>
                  </button>
                )}

                {(item.kind === 'video' || item.kind === 'audio') && (
                  <button
                    type="button"
                    onClick={() => onGenerateSubtitlesFromItem(item)}
                    className="min-h-[34px] flex items-center justify-center gap-1 px-2 py-1 rounded bg-amber-500/15 hover:bg-amber-500/25 text-[11px] font-medium text-amber-200 whitespace-nowrap"
                    title="Transcribir voz a subtítulos"
                  >
                    <Captions className="w-3 h-3" />
                    <span>Subtítulos</span>
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
