import React, { useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import { apiUrl } from '../utils/api';

export interface FastClipVideoProps {
  src: string;
  startTimeOffset?: number;
  endTimeOffset?: number;
  poster?: string;
  className?: string;
  controls?: boolean;
  autoPlay?: boolean;
  muted?: boolean;
  loop?: boolean;
  playsInline?: boolean;
  preload?: 'auto' | 'metadata' | 'none';
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  onStreamFatalError?: () => void;
  onLoadedMetadata?: React.ReactEventHandler<HTMLVideoElement>;
  onLoadedData?: React.ReactEventHandler<HTMLVideoElement>;
  onCanPlay?: React.ReactEventHandler<HTMLVideoElement>;
  onPlay?: React.ReactEventHandler<HTMLVideoElement>;
  onPause?: React.ReactEventHandler<HTMLVideoElement>;
  onSeeked?: React.ReactEventHandler<HTMLVideoElement>;
  onEnded?: React.ReactEventHandler<HTMLVideoElement>;
  onTimeUpdate?: React.ReactEventHandler<HTMLVideoElement>;
  onError?: React.ReactEventHandler<HTMLVideoElement>;
}

function isHlsUrl(url: string): boolean {
  if (!url) return false;
  if (/\.m3u8(\?|$)/i.test(url)) return true;
  if (url.includes('/api/kick/clip-stream')) {
    try {
      const decoded = decodeURIComponent(url);
      return /\.m3u8(\?|$)/i.test(decoded);
    } catch {
      return url.includes('.m3u8');
    }
  }
  return false;
}

export const FastClipVideo: React.FC<FastClipVideoProps> = ({
  src,
  startTimeOffset,
  endTimeOffset,
  poster,
  className,
  controls = true,
  autoPlay = false,
  muted = false,
  loop = false,
  playsInline = true,
  preload = 'auto',
  videoRef,
  onStreamFatalError,
  onLoadedMetadata,
  onLoadedData,
  onCanPlay,
  onPlay,
  onPause,
  onSeeked,
  onEnded,
  onTimeUpdate,
  onError,
}) => {
  const internalRef = useRef<HTMLVideoElement | null>(null);
  const [useProxyFallback, setUseProxyFallback] = useState(false);
  const fatalReportedRef = useRef(false);
  const seekAppliedRef = useRef(false);

  // Keep latest callbacks and autoPlay in refs so parent re-renders never destroy an active HLS playback instance
  const onStreamFatalErrorRef = useRef(onStreamFatalError);
  onStreamFatalErrorRef.current = onStreamFatalError;
  const autoPlayRef = useRef(autoPlay);
  autoPlayRef.current = autoPlay;

  useEffect(() => {
    setUseProxyFallback(false);
    fatalReportedRef.current = false;
    seekAppliedRef.current = false;
  }, [src, startTimeOffset]);

  const effectiveSrc = useMemo(() => {
    if (!src) return '';
    if (useProxyFallback && /^https:\/\//i.test(src)) {
      return apiUrl(`/api/kick/clip-stream?url=${encodeURIComponent(src)}`);
    }
    return src.startsWith('/api/') ? apiUrl(src) : src;
  }, [src, useProxyFallback]);

  const setCombinedRef = (node: HTMLVideoElement | null) => {
    internalRef.current = node;
    if (videoRef) {
      (videoRef as React.MutableRefObject<HTMLVideoElement | null>).current = node;
    }
  };

  useEffect(() => {
    const el = internalRef.current;
    if (!el || !effectiveSrc) return;

    const hlsSource = isHlsUrl(effectiveSrc);
    let hlsInstance: Hls | null = null;
    let cancelled = false;
    let networkRecoveries = 0;
    let mediaRecoveries = 0;

    const triggerProxyOrFatal = () => {
      if (cancelled) return;
      if (!useProxyFallback && /^https:\/\//i.test(src)) {
        setUseProxyFallback(true);
        return;
      }
      if (!fatalReportedRef.current) {
        fatalReportedRef.current = true;
        onStreamFatalErrorRef.current?.();
      }
    };

    if (hlsSource && Hls.isSupported()) {
      hlsInstance = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        maxBufferLength: 24,
        maxMaxBufferLength: 45,
        fragLoadingMaxRetry: 3,
        fragLoadingTimeOut: 20000,
        manifestLoadingMaxRetry: 2,
        startPosition:
          typeof startTimeOffset === 'number' && startTimeOffset > 0 ? startTimeOffset : -1,
      });

      hlsInstance.on(Hls.Events.MANIFEST_PARSED, () => {
        if (cancelled) return;
        if (autoPlayRef.current) {
          el.play().catch(() => {});
        }
      });

      hlsInstance.on(Hls.Events.ERROR, (_event, data) => {
        if (!data?.fatal || cancelled || !hlsInstance) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRecoveries < 1) {
          networkRecoveries += 1;
          try {
            hlsInstance.startLoad();
            return;
          } catch {
            // Fall through to destroy
          }
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 1) {
          mediaRecoveries += 1;
          try {
            hlsInstance.recoverMediaError();
            return;
          } catch {
            // Fall through to destroy
          }
        }
        hlsInstance.destroy();
        hlsInstance = null;
        triggerProxyOrFatal();
      });

      hlsInstance.loadSource(effectiveSrc);
      hlsInstance.attachMedia(el);
    } else {
      const currentAttr = el.getAttribute('src') || '';
      if (el.src !== effectiveSrc && currentAttr !== effectiveSrc) {
        el.src = effectiveSrc;
      }
      if (autoPlayRef.current && el.paused) {
        el.play().catch(() => {});
      }
    }

    return () => {
      cancelled = true;
      if (hlsInstance) {
        hlsInstance.destroy();
        hlsInstance = null;
      }
    };
  }, [effectiveSrc, src, useProxyFallback, startTimeOffset]);

  return (
    <video
      ref={setCombinedRef}
      poster={poster}
      className={className}
      controls={controls}
      autoPlay={autoPlay}
      muted={muted}
      loop={loop}
      playsInline={playsInline}
      preload={preload}
      crossOrigin="anonymous"
      onLoadedMetadata={(e) => {
        const el = e.currentTarget;
        if (
          !seekAppliedRef.current &&
          typeof startTimeOffset === 'number' &&
          Number.isFinite(startTimeOffset) &&
          startTimeOffset > 0.25 &&
          Math.abs(el.currentTime - startTimeOffset) > 1.2
        ) {
          seekAppliedRef.current = true;
          try {
            el.currentTime = startTimeOffset;
          } catch {
            // ignore seek restrictions before buffer
          }
        }
        onLoadedMetadata?.(e);
      }}
      onLoadedData={onLoadedData}
      onCanPlay={onCanPlay}
      onPlay={onPlay}
      onPause={onPause}
      onSeeked={onSeeked}
      onEnded={onEnded}
      onTimeUpdate={(e) => {
        const el = e.currentTarget;
        if (
          typeof startTimeOffset === 'number' &&
          typeof endTimeOffset === 'number' &&
          endTimeOffset > startTimeOffset + 1 &&
          el.currentTime >= endTimeOffset
        ) {
          if (loop) {
            el.currentTime = startTimeOffset;
          } else {
            el.pause();
          }
        }
        onTimeUpdate?.(e);
      }}
      onError={(e) => {
        if (!useProxyFallback && /^https:\/\//i.test(src) && !isHlsUrl(effectiveSrc)) {
          setUseProxyFallback(true);
        } else if (!isHlsUrl(effectiveSrc)) {
          if (!fatalReportedRef.current) {
            fatalReportedRef.current = true;
            onStreamFatalError?.();
          }
        }
        onError?.(e);
      }}
    />
  );
};
