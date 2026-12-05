import { SubtitleCue } from '../types/editor';
import { apiUrl, formatApiErrorMessage, safeParseJson } from './api';

function encodeWavMono16k(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeString(36, 'data');
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = reader.result as string;
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function extractAudioPayload(
  sourceBlob: Blob,
  maxDurationSec = 180
): Promise<{ audioBase64: string; mimeType: string; duration: number }> {
  try {
    const arrayBuffer = await sourceBlob.arrayBuffer();
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const decodeCtx = new AudioCtx();
    const decoded = await decodeCtx.decodeAudioData(arrayBuffer.slice(0));
    await decodeCtx.close();

    const duration = Math.min(decoded.duration, maxDurationSec);
    const targetRate = 16000;
    const frameCount = Math.max(1, Math.floor(duration * targetRate));

    const offlineCtx = new OfflineAudioContext(1, frameCount, targetRate);
    const bufferSource = offlineCtx.createBufferSource();
    bufferSource.buffer = decoded;
    bufferSource.connect(offlineCtx.destination);
    bufferSource.start(0, 0, duration);

    const rendered = await offlineCtx.startRendering();
    const monoSamples = rendered.getChannelData(0);
    const wavBlob = encodeWavMono16k(monoSamples, targetRate);
    const audioBase64 = await blobToBase64(wavBlob);

    return {
      audioBase64,
      mimeType: 'audio/wav',
      duration,
    };
  } catch (err) {
    // Fallback if browser cannot decode container directly via WebAudio
    if (sourceBlob.size <= 16 * 1024 * 1024) {
      const audioBase64 = await blobToBase64(sourceBlob);
      return {
        audioBase64,
        mimeType: sourceBlob.type || 'audio/mp3',
        duration: 15,
      };
    }
    throw new Error(
      err instanceof Error
        ? `No se pudo extraer el audio del archivo: ${err.message}`
        : 'No se pudo extraer el audio del archivo.'
    );
  }
}

export async function generateSubtitlesFromBlob(
  blob: Blob,
  durationHint: number,
  language = 'español'
): Promise<{ cues: SubtitleCue[]; rawText: string }> {
  const payload = await extractAudioPayload(blob);
  const response = await fetch(apiUrl('/api/transcribe'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      audioBase64: payload.audioBase64,
      mimeType: payload.mimeType,
      duration: payload.duration || durationHint || 10,
      language,
    }),
  });

  const parsed = await safeParseJson<{ cues?: SubtitleCue[]; rawText?: string; error?: string }>(response);
  if (!response.ok || !parsed.data) {
    throw new Error(formatApiErrorMessage(response, parsed, 'Error al generar subtítulos con la voz'));
  }
  return parsed.data as { cues: SubtitleCue[]; rawText: string };
}
