import { FacebookAccountInfo, TikTokAccountInfo } from '../types/editor';
import { apiUrl, formatApiErrorMessage, safeParseJson } from './api';

export type ThirdPartyPlatform = 'tiktok' | 'facebook';

// Keep server-issued session tokens strictly in JS memory (never in localStorage or sessionStorage)
const socialSessionTokens: Partial<Record<ThirdPartyPlatform, string>> = {};

export function getSocialSessionToken(platform: ThirdPartyPlatform): string | null {
  return socialSessionTokens[platform] || null;
}

export function clearSocialSessionToken(platform: ThirdPartyPlatform): void {
  delete socialSessionTokens[platform];
}

function isTrustedPopupOrigin(origin: string): boolean {
  if (!origin) return false;
  if (origin === window.location.origin) return true;
  try {
    const parsed = new URL(origin);
    return (
      parsed.hostname.endsWith('.run.app') ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1'
    );
  } catch {
    return false;
  }
}

export async function connectSocialPlatform(
  platform: 'tiktok',
  options?: { reauth?: boolean }
): Promise<{ sessionToken: string; account: TikTokAccountInfo }>;
export async function connectSocialPlatform(
  platform: 'facebook',
  options?: { reauth?: boolean }
): Promise<{ sessionToken: string; account: FacebookAccountInfo }>;
export async function connectSocialPlatform(
  platform: ThirdPartyPlatform,
  options?: { reauth?: boolean }
): Promise<{
  sessionToken: string;
  account: TikTokAccountInfo | FacebookAccountInfo;
}> {
  const qs = options?.reauth ? '?reauth=1' : '';
  const urlResp = await fetch(apiUrl(`/api/oauth/${platform}/url${qs}`));
  const parsedUrl = await safeParseJson<{
    ok?: boolean;
    url?: string;
    configured?: boolean;
    redirectUri?: string;
    error?: string;
  }>(urlResp);
  const urlData = parsedUrl.data;

  if (!urlResp.ok || !urlData?.ok || !urlData.url) {
    throw new Error(
      formatApiErrorMessage(
        urlResp,
        parsedUrl,
        `Falta configurar las credenciales de ${platform === 'tiktok' ? 'TikTok' : 'Facebook'} en el servidor`
      )
    );
  }

  const popup = window.open(
    urlData.url,
    `${platform}_oauth_popup`,
    'width=600,height=720,menubar=no,toolbar=no,status=no'
  );

  if (!popup) {
    throw new Error(
      'El navegador bloqueó la ventana de autorización. Permite ventanas emergentes e inténtalo de nuevo.'
    );
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      window.clearInterval(pollTimer);
      window.clearTimeout(timeoutTimer);
    };

    const fail = (msg: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(msg));
    };

    const onMessage = async (event: MessageEvent) => {
      if (!isTrustedPopupOrigin(event.origin)) return;
      const data = event.data as {
        type?: string;
        platform?: string;
        handoffCode?: string;
        error?: string;
      } | null;
      if (!data || data.platform !== platform) return;

      if (data.type === 'OAUTH_AUTH_ERROR') {
        fail(data.error || `No se pudo completar la conexión con ${platform}.`);
        return;
      }

      if (data.type === 'OAUTH_AUTH_SUCCESS' && data.handoffCode) {
        settled = true;
        cleanup();
        try {
          const sessResp = await fetch(apiUrl('/api/oauth/session'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ handoffCode: data.handoffCode }),
          });
          const parsedSess = await safeParseJson<{
            ok?: boolean;
            sessionToken?: string;
            account?: TikTokAccountInfo | FacebookAccountInfo;
            error?: string;
          }>(sessResp);
          const sessData = parsedSess.data;
          if (!sessResp.ok || !sessData?.ok || !sessData.sessionToken || !sessData.account) {
            throw new Error(formatApiErrorMessage(sessResp, parsedSess, 'No se pudo obtener la sesión conectada'));
          }
          socialSessionTokens[platform] = sessData.sessionToken;
          resolve({
            sessionToken: sessData.sessionToken,
            account: sessData.account,
          });
        } catch (err) {
          reject(err instanceof Error ? err : new Error('Error completando la conexión.'));
        }
      }
    };

    window.addEventListener('message', onMessage);

    const pollTimer = window.setInterval(() => {
      if (popup.closed && !settled) {
        fail('Ventana de conexión cerrada antes de completar la autorización.');
      }
    }, 500);

    const timeoutTimer = window.setTimeout(() => {
      fail('Tiempo de espera agotado al conectar la cuenta.');
    }, 180_000);
  });
}

export async function disconnectSocialPlatform(platform: ThirdPartyPlatform): Promise<void> {
  const token = socialSessionTokens[platform];
  delete socialSessionTokens[platform];
  if (token) {
    await fetch(apiUrl('/api/oauth/disconnect'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }).catch(() => {});
  }
}
