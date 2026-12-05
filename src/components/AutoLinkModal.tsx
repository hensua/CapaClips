import React, { useState } from 'react';
import {
  CheckCircle2,
  ClipboardPaste,
  Cookie,
  Film,
  Flame,
  Link2,
  Loader2,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import {
  AspectOrientation,
  ClipCandidate,
  ResolveLinkResult,
} from '../types/editor';
import { apiUrl, formatApiErrorMessage, safeParseJson } from '../utils/api';

interface AutoLinkModalProps {
  open: boolean;
  orientation: AspectOrientation;
  geminiConfigured: boolean;
  isProcessingClip: boolean;
  processingStatus: string | null;
  processingError?: string | null;
  onClose: () => void;
  onExtractAndMount: (
    candidates: ClipCandidate[],
    options: { youtubeCookies?: string; autoSubtitles: boolean }
  ) => Promise<void>;
}

function formatDurationBadge(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function formatTimeMark(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export const AutoLinkModal: React.FC<AutoLinkModalProps> = ({
  open,
  orientation,
  geminiConfigured,
  isProcessingClip,
  processingStatus,
  processingError,
  onClose,
  onExtractAndMount,
}) => {
  const [url, setUrl] = useState('');
  const [youtubeCookies, setYoutubeCookies] = useState('');
  const [showCookiesInput, setShowCookiesInput] = useState(false);
  const [autoSubtitles, setAutoSubtitles] = useState(false);

  const [isResolving, setIsResolving] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resolved, setResolved] = useState<ResolveLinkResult | null>(null);
  const [candidates, setCandidates] = useState<ClipCandidate[]>([]);

  if (!open) return null;

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) setUrl(text.trim());
    } catch {
      // Clipboard permission denied; user can paste natively
    }
  };

  const handleResolve = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = url.trim();
    if (!trimmed) {
      setError('Pega un link de Kick, YouTube, Twitch o video directo.');
      return;
    }

    setIsResolving(true);
    setError(null);
    setResolved(null);
    setCandidates([]);

    try {
      const resp = await fetch(apiUrl('/api/resolve-link'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: trimmed,
          youtubeCookies: youtubeCookies.trim() || undefined,
        }),
      });
      const parsed = await safeParseJson<ResolveLinkResult>(resp);
      const data = parsed.data;
      if (!resp.ok || !data || !data.ok) {
        if (data?.needsYouTubeCookies) {
          setShowCookiesInput(true);
        }
        if (data) setResolved(data);
        setError(formatApiErrorMessage(resp, parsed, 'No se pudo analizar este enlace'));
        return;
      }

      setResolved(data);
      setCandidates(data.candidates || []);

      // If it's a long Kick/Direct VOD with no pre-cut clips yet, auto-scan highlights right away!
      if (
        (!data.candidates || data.candidates.length === 0) &&
        data.vodStreamUrl &&
        data.vodDuration
      ) {
        await runHighlightScan(data);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error de red al analizar el link.');
    } finally {
      setIsResolving(false);
    }
  };

  const runHighlightScan = async (targetResult?: ResolveLinkResult) => {
    const src = targetResult || resolved;
    if (!src?.vodStreamUrl || !src.vodDuration) return;

    setIsScanning(true);
    setError(null);
    try {
      const resp = await fetch(apiUrl('/api/scan-highlights'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          streamUrl: src.vodStreamUrl,
          sourceKind: src.platform === 'direct' ? 'direct' : 'kick-vod',
          duration: src.vodDuration,
          count: 4,
          clipLength: 32,
          thumbnailUrl: src.thumbnailUrl,
          sourceTitle: src.sourceTitle,
        }),
      });
      const parsed = await safeParseJson<{
        ok?: boolean;
        candidates?: ClipCandidate[];
        error?: string;
      }>(resp);
      const data = parsed.data;
      if (!resp.ok || !data?.ok || !data.candidates) {
        throw new Error(formatApiErrorMessage(resp, parsed, 'No se pudieron escanear momentos del VOD'));
      }

      setCandidates((prev) => {
        const existingIds = new Set(prev.map((c) => c.id));
        const merged = [...prev];
        for (const c of data.candidates!) {
          if (!existingIds.has(c.id)) merged.push(c);
        }
        return merged;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error escaneando momentos.');
    } finally {
      setIsScanning(false);
    }
  };

  const busy = isResolving || isScanning || isProcessingClip;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-3 sm:p-4">
      <div className="w-full max-w-2xl max-h-[92dvh] flex flex-col rounded-2xl bg-[#11151E] border border-[#252D3D] overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-[#1E2430] bg-[#141925]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#E11D48]/15 border border-[#E11D48]/35 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4 text-rose-400" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-white truncate">
                Clips Automáticos desde Link
              </h2>
              <p className="text-[11px] text-slate-400 truncate">
                Kick, YouTube, Twitch o MP4 · Acomoda cámara y juego automáticamente en{' '}
                {orientation === 'vertical' ? '9:16 Vertical' : '16:9 Horizontal'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isProcessingClip}
            onClick={onClose}
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-[#1E2636] disabled:opacity-40"
            aria-label="Cerrar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
          {/* URL Form */}
          <form onSubmit={handleResolve} className="space-y-2.5">
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1 flex items-center">
                <Link2 className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
                <input
                  type="url"
                  inputMode="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://kick.com/streamer  o  youtube.com/watch?v=..."
                  disabled={busy}
                  className="w-full min-h-[44px] pl-9 pr-10 rounded-xl bg-[#0B0E14] border border-[#273042] text-xs sm:text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#E11D48]"
                />
                {url ? (
                  <button
                    type="button"
                    onClick={() => setUrl('')}
                    className="absolute right-2 p-1.5 rounded-md text-slate-400 hover:text-white"
                    aria-label="Limpiar enlace"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handlePasteClipboard}
                    className="absolute right-2 p-1.5 rounded-md text-slate-400 hover:text-white"
                    title="Pegar del portapapeles"
                    aria-label="Pegar enlace"
                  >
                    <ClipboardPaste className="w-4 h-4" />
                  </button>
                )}
              </div>

              <button
                type="submit"
                disabled={busy}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] text-xs sm:text-sm font-semibold text-white flex items-center justify-center gap-2 transition-colors disabled:opacity-50 shrink-0"
              >
                {isResolving ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Analizando...</span>
                  </>
                ) : (
                  <>
                    <Wand2 className="w-4 h-4" />
                    <span>Buscar clips</span>
                  </>
                )}
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <span>
                Soporta canales, VODs y clips de <strong className="text-emerald-400">Kick</strong>, clips de{' '}
                <strong className="text-purple-400">Twitch</strong> y videos de{' '}
                <strong className="text-rose-400">YouTube</strong>.
              </span>
              <button
                type="button"
                onClick={() => setShowCookiesInput((s) => !s)}
                className="inline-flex items-center gap-1 text-slate-400 hover:text-slate-200 underline underline-offset-2"
              >
                <Cookie className="w-3 h-3" />
                <span>{showCookiesInput ? 'Ocultar cookies YouTube' : 'Cookies YouTube (opcional)'}</span>
              </button>
            </div>

            {showCookiesInput && (
              <div className="p-3 rounded-xl bg-[#161B26] border border-[#263044] space-y-1.5">
                <label className="block text-[11px] font-medium text-slate-300">
                  Cookies de YouTube en formato Netscape (solo si YouTube pide verificación)
                </label>
                <textarea
                  rows={3}
                  value={youtubeCookies}
                  onChange={(e) => setYoutubeCookies(e.target.value)}
                  placeholder="# Netscape HTTP Cookie File..."
                  className="w-full rounded-lg bg-[#0B0E14] border border-[#252E40] p-2 text-[11px] font-mono-tabular text-slate-200 focus:outline-none focus:border-[#E11D48]"
                />
              </div>
            )}
          </form>

          {/* Auto-subtitles toggle when Gemini is configured */}
          {geminiConfigured && (
            <label className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-[#161B26] border border-[#232B3D] cursor-pointer">
              <div className="min-w-0">
                <span className="text-xs font-semibold text-white block">
                  Generar subtítulos por voz automáticamente
                </span>
                <span className="text-[11px] text-slate-400">
                  Transcribe lo hablado y coloca subtítulos estilo viral al sacar el clip
                </span>
              </div>
              <input
                type="checkbox"
                checked={autoSubtitles}
                onChange={(e) => setAutoSubtitles(e.target.checked)}
                className="w-4 h-4 accent-[#E11D48] shrink-0"
              />
            </label>
          )}

          {/* Error banner */}
          {(processingError || error) && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
              {processingError || error}
            </div>
          )}

          {/* Processing indicator */}
          {isProcessingClip && processingStatus && (
            <div className="p-3.5 rounded-xl bg-indigo-500/15 border border-indigo-400/35 flex items-center gap-3">
              <Loader2 className="w-5 h-5 text-indigo-300 animate-spin shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white">Procesando clip automático...</p>
                <p className="text-[11px] text-indigo-200 truncate">{processingStatus}</p>
              </div>
            </div>
          )}

          {/* Resolved Source Header */}
          {resolved && resolved.ok && (
            <div className="p-3 rounded-xl bg-[#161B26] border border-[#242C3D] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                {resolved.thumbnailUrl ? (
                  <img
                    src={resolved.thumbnailUrl}
                    alt={resolved.sourceTitle}
                    className="w-20 h-12 rounded-lg object-cover bg-black shrink-0"
                  />
                ) : (
                  <div className="w-20 h-12 rounded-lg bg-[#0B0E14] flex items-center justify-center shrink-0">
                    <Film className="w-5 h-5 text-slate-500" />
                  </div>
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-[#E11D48]/20 text-rose-300">
                      {resolved.platform}
                    </span>
                    {resolved.channelName && (
                      <span className="text-[11px] text-slate-400 truncate">
                        @{resolved.channelName}
                      </span>
                    )}
                  </div>
                  <p className="text-xs sm:text-sm font-semibold text-white truncate mt-0.5">
                    {resolved.sourceTitle}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {resolved.vodStreamUrl && resolved.vodDuration && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => runHighlightScan()}
                    className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#1E2636] hover:bg-[#273248] border border-[#303C54] text-xs font-medium text-amber-300 flex items-center gap-1.5 disabled:opacity-40"
                  >
                    {isScanning ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Escaneando VOD...</span>
                      </>
                    ) : (
                      <>
                        <Flame className="w-3.5 h-3.5" />
                        <span>Escanear momentos VOD</span>
                      </>
                    )}
                  </button>
                )}

                {candidates.length >= 2 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      onExtractAndMount(candidates.slice(0, 3), {
                        youtubeCookies: youtubeCookies.trim() || undefined,
                        autoSubtitles,
                      })
                    }
                    className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-40"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Sacar Top 3 clips</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Candidates List */}
          {candidates.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-slate-300">
                <span className="font-semibold">
                  Momentos listos ({candidates.length})
                </span>
                <span className="text-[11px] text-slate-400">
                  Cada clip detecta y acomoda cámara + juego automáticamente
                </span>
              </div>

              <div className="space-y-2">
                {candidates.map((cand) => (
                  <div
                    key={cand.id}
                    className="p-2.5 rounded-xl bg-[#151A24] border border-[#222A3A] hover:border-[#323E56] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="relative w-24 h-14 rounded-lg overflow-hidden bg-black shrink-0">
                        {cand.thumbnailUrl ? (
                          <img
                            src={cand.thumbnailUrl}
                            alt={cand.title}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center">
                            <Film className="w-4 h-4 text-slate-500" />
                          </div>
                        )}
                        <span className="absolute bottom-1 right-1 px-1 py-0.5 rounded bg-black/80 text-[10px] font-mono-tabular text-white">
                          {formatDurationBadge(cand.duration)}
                        </span>
                      </div>

                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-white truncate">
                          {cand.title}
                        </p>
                        <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[11px] text-slate-400">
                          {cand.reason && (
                            <span className="text-amber-300 font-medium">{cand.reason}</span>
                          )}
                          {typeof cand.startTime === 'number' && (
                            <span className="font-mono-tabular">
                              @{formatTimeMark(cand.startTime)}
                            </span>
                          )}
                          {typeof cand.score === 'number' && (
                            <span className="inline-flex items-center gap-0.5 text-emerald-400 font-mono-tabular">
                              <CheckCircle2 className="w-3 h-3" />
                              {cand.score}%
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        onExtractAndMount([cand], {
                          youtubeCookies: youtubeCookies.trim() || undefined,
                          autoSubtitles,
                        })
                      }
                      className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 shrink-0"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Sacar clip</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Helpful empty prompt before first link search */}
          {!resolved && !error && (
            <div className="p-4 rounded-xl bg-[#151A24] border border-dashed border-[#283246] text-center space-y-2">
              <p className="text-xs font-semibold text-slate-200">
                ¿Cómo funciona el modo automático?
              </p>
              <p className="text-[11px] text-slate-400 max-w-md mx-auto leading-relaxed">
                1. Pega el link de un directo, VOD, clip o canal de Kick, YouTube o Twitch.{' '}
                2. Elige un momento o escanea los mejores momentos del VOD.{' '}
                3. CapaClip descarga el clip, ubica la cámara del streamer y la acomoda arriba del videojuego lista para exportar.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
