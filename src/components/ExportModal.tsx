import React from 'react';
import { CheckCircle2, Download, Film, Loader2, X } from 'lucide-react';
import {
  AspectOrientation,
  ExportProgress,
  ExportResolution,
} from '../types/editor';
import { getExportDimensions } from '../utils/exporter';

interface ExportModalProps {
  open: boolean;
  orientation: AspectOrientation;
  resolution: ExportResolution;
  totalDuration: number;
  exportState: ExportProgress;
  onChangeResolution: (res: ExportResolution) => void;
  onStartExport: () => void;
  onCancelExport: () => void;
  onClose: () => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  open,
  orientation,
  resolution,
  totalDuration,
  exportState,
  onChangeResolution,
  onStartExport,
  onCancelExport,
  onClose,
}) => {
  if (!open) return null;

  const dims1080 = getExportDimensions(orientation, '1080p');
  const dims4k = getExportDimensions(orientation, '4k');
  const isBusy =
    exportState.active &&
    (exportState.stage === 'preparing' ||
      exportState.stage === 'rendering' ||
      exportState.stage === 'finalizing');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-2xl bg-[#12161F] border border-[#252C3B] overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#1E2430]">
          <div className="flex items-center gap-2">
            <Film className="w-4 h-4 text-rose-400" />
            <h3 className="text-sm font-semibold text-white">Exportar Clip</h3>
          </div>
          <button
            type="button"
            onClick={isBusy ? onCancelExport : onClose}
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-[#1D2432]"
            aria-label="Cerrar exportación"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          {/* Resolution Selector */}
          <div className="space-y-2">
            <span className="text-xs font-medium text-slate-300">
              Calidad de exportación ({orientation === 'vertical' ? 'Vertical 9:16' : 'Horizontal 16:9'})
            </span>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onChangeResolution('1080p')}
                className={`p-3 rounded-xl border text-left transition-colors ${
                  resolution === '1080p'
                    ? 'bg-[#E11D48]/15 border-[#E11D48] text-white'
                    : 'bg-[#161B26] border-[#252E40] text-slate-300 hover:bg-[#1C2332]'
                } disabled:opacity-50`}
              >
                <div className="text-sm font-bold">Full HD 1080p</div>
                <div className="text-[11px] font-mono-tabular text-slate-400 mt-0.5">
                  {dims1080.width}×{dims1080.height} · 12 Mbps
                </div>
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => onChangeResolution('4k')}
                className={`p-3 rounded-xl border text-left transition-colors ${
                  resolution === '4k'
                    ? 'bg-[#E11D48]/15 border-[#E11D48] text-white'
                    : 'bg-[#161B26] border-[#252E40] text-slate-300 hover:bg-[#1C2332]'
                } disabled:opacity-50`}
              >
                <div className="text-sm font-bold">Ultra HD 4K</div>
                <div className="text-[11px] font-mono-tabular text-slate-400 mt-0.5">
                  {dims4k.width}×{dims4k.height} · 35 Mbps
                </div>
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between text-xs text-slate-400 px-1">
            <span>Duración del clip</span>
            <span className="font-mono-tabular text-slate-200">{totalDuration.toFixed(1)}s · 30 FPS</span>
          </div>

          {/* Progress / Error / Done State */}
          {exportState.active && (
            <div className="p-3 rounded-xl bg-[#161B26] border border-[#242D3F] space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-slate-200 truncate">{exportState.message}</span>
                <span className="font-mono-tabular font-semibold text-white shrink-0">
                  {exportState.progress}%
                </span>
              </div>
              <div className="h-2 rounded-full bg-[#0B0E14] overflow-hidden">
                <div
                  style={{ width: `${exportState.progress}%` }}
                  className={`h-full transition-all duration-200 ${
                    exportState.stage === 'error'
                      ? 'bg-rose-500'
                      : exportState.stage === 'done'
                      ? 'bg-emerald-500'
                      : 'bg-[#E11D48]'
                  }`}
                />
              </div>

              {exportState.stage === 'done' && exportState.downloadUrl && (
                <div className="pt-2 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs text-emerald-400">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>Render completado con éxito.</span>
                  </div>
                  <video
                    src={exportState.downloadUrl}
                    controls
                    playsInline
                    className="w-full max-h-56 rounded-lg bg-black border border-[#252C3B]"
                  />
                  <a
                    href={exportState.downloadUrl}
                    download={exportState.fileName || 'capaclip.webm'}
                    className="w-full min-h-[44px] flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white transition-colors"
                  >
                    <Download className="w-4 h-4" />
                    <span>Descargar video {exportState.resolution.toUpperCase()}</span>
                  </a>
                </div>
              )}
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex items-center justify-end gap-2 pt-1">
            {isBusy ? (
              <button
                type="button"
                onClick={onCancelExport}
                className="w-full min-h-[44px] px-4 py-2 rounded-xl bg-[#1C2332] hover:bg-[#273146] text-xs font-semibold text-rose-300"
              >
                Cancelar renderizado
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#1A2130] hover:bg-[#232C40] text-xs font-medium text-slate-200"
                >
                  Cerrar
                </button>
                <button
                  type="button"
                  onClick={onStartExport}
                  className="min-h-[44px] flex-1 flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white transition-colors"
                >
                  {isBusy ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Download className="w-4 h-4" />
                  )}
                  <span>Exportar en {resolution.toUpperCase()}</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
