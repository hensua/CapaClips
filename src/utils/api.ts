const rawBase =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL
    ? String(import.meta.env.VITE_API_BASE_URL).trim().replace(/\/+$/, '')
    : '';

export const API_BASE_URL = rawBase;

export function apiUrl(path: string): string {
  if (!path) return API_BASE_URL || '/';
  if (/^https?:\/\//i.test(path)) return path;
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return API_BASE_URL ? `${API_BASE_URL}${normalized}` : normalized;
}

export function isStaticOnlyHost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  if (host.endsWith('.github.io') && !API_BASE_URL) return true;
  return false;
}

export function isHtmlResponse(resp: Response): boolean {
  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  return ct.includes('text/html');
}

export async function safeParseJson<T = Record<string, any>>(
  resp: Response
): Promise<{ ok: boolean; data: T | null; rawText: string; isHtml: boolean }> {
  const isHtml = isHtmlResponse(resp);
  const rawText = await resp.text().catch(() => '');
  if (!rawText) {
    return { ok: resp.ok, data: null, rawText: '', isHtml };
  }
  const trimmed = rawText.trim();
  if (isHtml || trimmed.startsWith('<!DOCTYPE') || trimmed.startsWith('<html')) {
    return { ok: false, data: null, rawText, isHtml: true };
  }
  try {
    const data = JSON.parse(trimmed) as T;
    return { ok: resp.ok, data, rawText, isHtml: false };
  } catch {
    return { ok: false, data: null, rawText, isHtml: false };
  }
}

export function formatApiErrorMessage(
  resp: Response,
  parsed: { data: any; rawText: string; isHtml: boolean },
  fallback: string
): string {
  if (parsed.isHtml) {
    return 'El servidor de procesamiento (Node/FFmpeg) no está disponible en este hosting estático. Configura VITE_API_BASE_URL o ejecuta el servidor completo.';
  }
  const apiErr = parsed.data?.error || parsed.data?.message;
  if (apiErr && typeof apiErr === 'string') return apiErr;
  if (parsed.rawText && parsed.rawText.length < 220 && !parsed.rawText.startsWith('<')) {
    return `${fallback}: ${parsed.rawText}`;
  }
  return `${fallback} (HTTP ${resp.status})`;
}
