import React, { useEffect, useRef, useState } from 'react';
import { Camera, Circle, Square, X } from 'lucide-react';

interface CameraRecorderModalProps {
  open: boolean;
  onClose: () => void;
  onSaveRecording: (blob: Blob, name: string) => void;
}

export const CameraRecorderModal: React.FC<CameraRecorderModalProps> = ({
  open,
  onClose,
  onSaveRecording,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const [isRecording, setIsRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;

    let active = true;
    setError(null);
    setElapsed(0);
    setIsRecording(false);

    navigator.mediaDevices
      ?.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: true,
      })
      .then((stream) => {
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
      })
      .catch((err) => {
        setError(
          err instanceof Error
            ? `No se pudo acceder a la cámara/micrófono: ${err.message}`
            : 'Permiso de cámara denegado o dispositivo no disponible.'
        );
      });

    return () => {
      active = false;
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [open]);

  useEffect(() => {
    if (!isRecording) return;
    const id = window.setInterval(() => {
      setElapsed((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [isRecording]);

  if (!open) return null;

  const startRecording = () => {
    const stream = streamRef.current;
    if (!stream) return;
    chunksRef.current = [];
    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
      ? 'video/webm;codecs=vp8,opus'
      : 'video/webm';
    const recorder = new MediaRecorder(stream, { mimeType });
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunksRef.current.push(e.data);
    };
    recorder.onstop = () => {
      const blob = new Blob(chunksRef.current, { type: mimeType });
      if (blob.size > 0) {
        const stamp = new Date().toLocaleTimeString('es-ES', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        });
        onSaveRecording(blob, `Cámara ${stamp}.webm`);
        onClose();
      }
    };
    recorderRef.current = recorder;
    recorder.start(200);
    setElapsed(0);
    setIsRecording(true);
  };

  const stopRecording = () => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    setIsRecording(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-lg rounded-2xl bg-[#12161F] border border-[#252C3B] overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#1E2430]">
          <div className="flex items-center gap-2">
            <Camera className="w-4 h-4 text-rose-400" />
            <h3 className="text-sm font-semibold text-white">Grabar capa de Cámara</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-[#1D2432]"
            aria-label="Cerrar grabadora"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <div className="relative aspect-video bg-black rounded-xl overflow-hidden border border-[#222A3A]">
            <video
              ref={videoRef}
              autoPlay
              muted
              playsInline
              className="w-full h-full object-cover -scale-x-100"
            />
            {isRecording && (
              <div className="absolute top-3 left-3 px-2.5 py-1 rounded bg-rose-600 text-white text-xs font-mono-tabular font-semibold">
                REC · {String(Math.floor(elapsed / 60)).padStart(2, '0')}:
                {String(elapsed % 60).padStart(2, '0')}
              </div>
            )}
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] px-4 py-2 rounded-lg bg-[#1A2130] hover:bg-[#232C40] text-xs font-medium text-slate-200"
            >
              Cancelar
            </button>
            {!isRecording ? (
              <button
                type="button"
                disabled={Boolean(error)}
                onClick={startRecording}
                className="min-h-[42px] flex items-center gap-2 px-4 py-2 rounded-lg bg-[#E11D48] hover:bg-[#F43F5E] text-xs font-semibold text-white disabled:opacity-40"
              >
                <Circle className="w-3.5 h-3.5 fill-current" />
                <span>Iniciar grabación</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={stopRecording}
                className="min-h-[42px] flex items-center gap-2 px-4 py-2 rounded-lg bg-white text-slate-900 hover:bg-slate-200 text-xs font-semibold"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                <span>Detener y montar cámara</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
