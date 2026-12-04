import { getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  inMemoryPersistence,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { YouTubeChannelInfo } from '../types/editor';

export const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
];

// Dedicated isolated Firebase App & Auth instance for YouTube OAuth so connecting
// a YouTube channel with a different Google account never alters the main profile session.
const ytApp =
  getApps().find((a) => a.name === 'youtube-oauth') ||
  initializeApp(firebaseConfig, 'youtube-oauth');
const ytAuth = getAuth(ytApp);
void setPersistence(ytAuth, inMemoryPersistence).catch(() => {});

const provider = new GoogleAuthProvider();
for (const scope of YOUTUBE_SCOPES) {
  provider.addScope(scope);
}
provider.setCustomParameters({
  prompt: 'select_account',
});

let isSigningIn = false;
// Keep OAuth access token strictly in memory (never in localStorage or sessionStorage)
let cachedAccessToken: string | null = null;

export function getYouTubeAccessToken(): string | null {
  return cachedAccessToken;
}

export function clearYouTubeAccessToken(): void {
  cachedAccessToken = null;
}

export function initYouTubeAuth(
  onAuthReady?: (user: User, token: string) => void,
  onAuthMissing?: (user: User | null) => void
): () => void {
  return onAuthStateChanged(ytAuth, (user) => {
    if (user) {
      if (cachedAccessToken) {
        onAuthReady?.(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        onAuthMissing?.(user);
      }
    } else {
      cachedAccessToken = null;
      onAuthMissing?.(null);
    }
  });
}

export async function fetchLinkedYouTubeChannel(
  accessToken: string
): Promise<YouTubeChannelInfo | null> {
  const resp = await fetch(
    'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );

  if (resp.status === 401) {
    cachedAccessToken = null;
    throw new Error('Tu sesión de YouTube expiró. Vuelve a conectar tu canal.');
  }
  if (!resp.ok) {
    let detail = '';
    try {
      const errJson = (await resp.json()) as { error?: { message?: string } };
      detail = errJson.error?.message || '';
    } catch {
      // ignore
    }
    throw new Error(detail || 'No se pudo consultar el canal de YouTube vinculado.');
  }

  const data = (await resp.json()) as {
    items?: Array<{
      id?: string;
      snippet?: {
        title?: string;
        customUrl?: string;
        thumbnails?: {
          default?: { url?: string };
          medium?: { url?: string };
        };
      };
    }>;
  };

  const first = data.items?.[0];
  if (!first?.id) return null;

  return {
    id: first.id,
    title: first.snippet?.title || 'Canal de YouTube',
    customUrl: first.snippet?.customUrl,
    thumbnailUrl:
      first.snippet?.thumbnails?.medium?.url || first.snippet?.thumbnails?.default?.url,
  };
}

export async function connectYouTubeChannel(): Promise<{
  user: User;
  accessToken: string;
  channel: YouTubeChannelInfo;
}> {
  isSigningIn = true;
  try {
    await setPersistence(ytAuth, inMemoryPersistence).catch(() => {});
    const result = await signInWithPopup(ytAuth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('No se recibió el permiso de acceso de Google para YouTube.');
    }
    cachedAccessToken = credential.accessToken;

    const channel = await fetchLinkedYouTubeChannel(cachedAccessToken);
    if (!channel) {
      cachedAccessToken = null;
      throw new Error(
        'Esta cuenta de Google no tiene un canal de YouTube activo. Crea tu canal en YouTube o elige otra cuenta.'
      );
    }

    return {
      user: result.user,
      accessToken: cachedAccessToken,
      channel,
    };
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      throw new Error('Conexión cancelada. Vuelve a intentarlo cuando quieras vincular tu canal.');
    }
    if (code === 'auth/popup-blocked') {
      throw new Error(
        'El navegador bloqueó la ventana de inicio de sesión. Permite ventanas emergentes e inténtalo de nuevo.'
      );
    }
    throw err;
  } finally {
    isSigningIn = false;
  }
}

export async function disconnectYouTubeChannel(): Promise<void> {
  cachedAccessToken = null;
  await ytAuth.signOut();
}
