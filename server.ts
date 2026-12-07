import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import https from 'https';
import net from 'net';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import readline from 'readline';
import { Readable } from 'stream';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { getApps as getFirebaseAdminApps, initializeApp as initializeFirebaseAdminApp } from 'firebase-admin/app';
import { getAuth as getFirebaseAdminAuth } from 'firebase-admin/auth';
import firebaseConfig from './firebase-applet-config.json';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const firebaseAdminApp =
  getFirebaseAdminApps().find((app) => app.name === 'capaclip-api-auth') ||
  initializeFirebaseAdminApp({ projectId: firebaseConfig.projectId }, 'capaclip-api-auth');
const firebaseAdminAuth = getFirebaseAdminAuth(firebaseAdminApp);

const portArgIdx = process.argv.indexOf('--port');
const cliPort = portArgIdx >= 0 ? Number(process.argv[portArgIdx + 1]) : 0;
const PORT = (Number.isFinite(cliPort) && cliPort > 0 ? cliPort : Number(process.env.PORT)) || 3000;

interface ParsedCue {
  id: string;
  start: number;
  end: number;
  text: string;
}

function parseTimeToken(token: string): number | null {
  const clean = token.trim().replace(',', '.');
  const parts = clean.split(':').map((p) => Number(p));
  if (parts.some((n) => Number.isNaN(n))) return null;
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function buildSubtitleCues(rawText: string, totalDuration: number): ParsedCue[] {
  const safeDuration = Math.max(1, totalDuration || 10);
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const timestampRegex =
    /^[\[\(]?(\d{1,2}:?\d{0,2}:?\d{1,2}(?:[.,]\d{1,3})?)\s*(?:-->|-|–|to|a)\s*(\d{1,2}:?\d{0,2}:?\d{1,2}(?:[.,]\d{1,3})?)[\]\)]?\s*[:\-]?\s*(.+)$/i;

  const parsed: ParsedCue[] = [];
  for (const line of lines) {
    const match = line.match(timestampRegex);
    if (match) {
      const start = parseTimeToken(match[1]);
      const end = parseTimeToken(match[2]);
      const text = match[3].trim();
      if (start !== null && end !== null && text) {
        parsed.push({
          id: `cue-${parsed.length + 1}-${Date.now()}`,
          start: Math.max(0, Number(start.toFixed(2))),
          end: Math.max(Number((start + 0.4).toFixed(2)), Number(end.toFixed(2))),
          text,
        });
      }
    }
  }

  if (parsed.length > 0) {
    return parsed;
  }

  // Fallback: split plain transcript into punchy short-form subtitle chunks
  const plain = rawText.replace(/\[[^\]]+\]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!plain) return [];

  const words = plain.split(' ');
  const chunks: string[] = [];
  const wordsPerCue = 4;
  for (let i = 0; i < words.length; i += wordsPerCue) {
    chunks.push(words.slice(i, i + wordsPerCue).join(' '));
  }

  const totalWords = Math.max(1, words.length);
  let cursor = 0;
  return chunks.map((chunk, idx) => {
    const chunkWords = chunk.split(' ').length;
    const chunkDuration = Math.max(0.7, (chunkWords / totalWords) * safeDuration);
    const start = Number(cursor.toFixed(2));
    const end = Number(Math.min(safeDuration, cursor + chunkDuration).toFixed(2));
    cursor = end;
    return {
      id: `cue-${idx + 1}-${Date.now()}`,
      start,
      end: end <= start ? Number((start + 0.8).toFixed(2)) : end,
      text: chunk,
    };
  });
}

function getYtDlpReleaseAsset(): string {
  if (process.platform === 'win32') return 'yt-dlp.exe';
  if (process.platform === 'darwin') return 'yt-dlp_macos';
  if (process.platform === 'linux') {
    if (process.arch === 'x64') return 'yt-dlp_linux';
    if (process.arch === 'arm64') return 'yt-dlp_linux_aarch64';
  }
  throw new Error(`yt-dlp no está disponible para esta plataforma (${process.platform}/${process.arch}).`);
}

const YT_DLP_ASSET = getYtDlpReleaseAsset();
const configuredYtDlpPath = process.env.YT_DLP_PATH?.trim();
const YT_DLP_PATH = configuredYtDlpPath || path.join(os.tmpdir(), `capaclip-${YT_DLP_ASSET}`);
let ytDlpInstallPromise: Promise<string> | null = null;

function runExec(
  bin: string,
  args: string[],
  timeoutMs = 120_000
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn(bin, args);
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve({ code: 124, stdout, stderr: `${stderr}\nTiempo límite excedido.`.trim() });
      }
    }, timeoutMs);

    proc.stdout.on('data', (d) => {
      if (stdout.length < 4_000_000) stdout += d.toString();
    });
    proc.stderr.on('data', (d) => {
      stderr = (stderr + d.toString()).slice(-64_000);
    });
    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const missingFfmpeg =
        'code' in err &&
        err.code === 'ENOENT' &&
        path.basename(bin).toLowerCase() === 'ffmpeg';
      resolve({
        code: 1,
        stdout,
        stderr: missingFfmpeg
          ? 'No se encontró FFmpeg. Instálalo y agrega ffmpeg al PATH para procesar clips.'
          : err.message,
      });
    });
    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

async function ensureYtDlp(): Promise<string> {
  try {
    await fs.promises.access(
      YT_DLP_PATH,
      process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK
    );
    return YT_DLP_PATH;
  } catch {
    if (configuredYtDlpPath) {
      throw new Error(`No se encontró yt-dlp en la ruta empaquetada: ${configuredYtDlpPath}`);
    }
  }
  if (!ytDlpInstallPromise) {
    ytDlpInstallPromise = (async () => {
      const resp = await fetch(
        `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${YT_DLP_ASSET}`
      );
      if (!resp.ok) {
        throw new Error(`No se pudo descargar yt-dlp (${resp.status}).`);
      }
      const buf = Buffer.from(await resp.arrayBuffer());
      const tmpPath = `${YT_DLP_PATH}.${Date.now()}.tmp`;
      await fs.promises.writeFile(tmpPath, buf);
      if (process.platform !== 'win32') {
        await fs.promises.chmod(tmpPath, 0o755);
      }
      await fs.promises.rename(tmpPath, YT_DLP_PATH);
      return YT_DLP_PATH;
    })().finally(() => {
      ytDlpInstallPromise = null;
    });
  }
  return ytDlpInstallPromise;
}

async function pickHlsVariant(
  masterUrl: string,
  target: 'best1080' | 'lowest'
): Promise<string> {
  if (!masterUrl.includes('.m3u8')) return masterUrl;
  try {
    let text = '';
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 6000);
      const resp = await fetch(masterUrl, { signal: ac.signal });
      clearTimeout(timer);
      if (resp.ok) {
        text = await resp.text();
      }
    } catch {
      // fall back to curl below
    }
    if (!text) {
      const c = await runExec('curl', ['-sL', '--max-time', '8', masterUrl], 10_000);
      if (c.code === 0) text = c.stdout;
    }
    if (!text || !text.includes('#EXT-X-STREAM-INF')) return masterUrl;

    const lines = text.split(/\r?\n/);
    const variants: Array<{ uri: string; bandwidth: number; height: number }> = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
      const bwMatch = line.match(/BANDWIDTH=(\d+)/);
      const resMatch = line.match(/RESOLUTION=(\d+)x(\d+)/);
      const bandwidth = bwMatch ? Number(bwMatch[1]) : 0;
      const height = resMatch ? Number(resMatch[2]) : 0;
      let uri = '';
      for (let j = i + 1; j < lines.length; j++) {
        const next = lines[j].trim();
        if (next && !next.startsWith('#')) {
          uri = next;
          break;
        }
      }
      if (uri) {
        variants.push({
          uri: new URL(uri, masterUrl).toString(),
          bandwidth,
          height,
        });
      }
    }
    if (variants.length === 0) return masterUrl;

    if (target === 'lowest') {
      variants.sort((a, b) => a.bandwidth - b.bandwidth);
      return variants[0].uri;
    }

    const under1080 = variants
      .filter((v) => v.height > 0 && v.height <= 1080)
      .sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
    if (under1080.length > 0) return under1080[0].uri;

    variants.sort((a, b) => b.bandwidth - a.bandwidth);
    return variants[0].uri;
  } catch {
    return masterUrl;
  }
}

const KICK_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

async function fetchKickJson<T = Record<string, unknown>>(apiUrl: string): Promise<T | null> {
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 9000);
    const resp = await fetch(apiUrl, {
      signal: ac.signal,
      headers: {
        'User-Agent': KICK_BROWSER_UA,
        Accept: 'application/json, text/plain, */*',
        Referer: 'https://kick.com/',
        Origin: 'https://kick.com',
      },
    });
    clearTimeout(timer);
    if (resp.ok) {
      return (await resp.json()) as T;
    }
    if (resp.status !== 403 && resp.status < 500) {
      return null;
    }
  } catch {
    // Fall back to curl when Edge POP rejects undici TLS fingerprint
  }
  try {
    const c = await runExec(
      'curl',
      [
        '-sL',
        '--max-time',
        '10',
        '-A',
        KICK_BROWSER_UA,
        '-H',
        'Accept: application/json, text/plain, */*',
        '-H',
        'Referer: https://kick.com/',
        apiUrl,
      ],
      12_000
    );
    if (c.code === 0 && (c.stdout.trim().startsWith('{') || c.stdout.trim().startsWith('['))) {
      return JSON.parse(c.stdout) as T;
    }
  } catch {
    // ignore
  }
  return null;
}

function extractKickChannelSlug(rawInput: string): string | null {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return null;
  if (!/[./:]/.test(trimmed)) {
    const bare = trimmed.replace(/^@+/, '').replace(/[^a-zA-Z0-9_-]/g, '');
    return bare || null;
  }
  try {
    const parsed = normalizeHttpUrl(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== 'kick.com' && !host.endsWith('.kick.com')) return null;
    const segments = parsed.pathname.split('/').filter(Boolean);
    const cleanSegments =
      segments.length > 1 && ['es', 'en', 'pt', 'fr', 'de'].includes(segments[0].toLowerCase())
        ? segments.slice(1)
        : segments;
    if (
      cleanSegments.length >= 1 &&
      !['categories', 'browse', 'following', 'videos', 'video', 'clips', 'clip'].includes(
        cleanSegments[0].toLowerCase()
      )
    ) {
      return cleanSegments[0];
    }
  } catch {
    return null;
  }
  return null;
}

function normalizeHttpUrl(raw: string): URL {
  const trimmed = raw.trim();
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return new URL(withProto);
}

function sanitizeClipTopicTitle(raw?: string, fallback = 'Clip destacado'): string {
  if (!raw) return fallback;
  let cleaned = raw
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/![\p{L}\p{N}_-]+/gu, ' ')
    .replace(/\[[^\]]{1,24}\]/g, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
    .replace(/[|•·]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || /^untitled$/i.test(cleaned)) return fallback;
  if (cleaned.length > 56) {
    const words = cleaned.split(' ');
    let acc = '';
    for (const w of words) {
      if ((acc + ' ' + w).trim().length > 54) break;
      acc = (acc + ' ' + w).trim();
    }
    cleaned = acc || cleaned.slice(0, 54).trim();
  }
  return cleaned || fallback;
}

function formatClockMark(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`
    : `${m}:${String(rem).padStart(2, '0')}`;
}

async function analyzeClipSignals(
  mediaUrlOrPath: string,
  startSec: number,
  windowSec: number,
  hasAudioHint = true
): Promise<{
  meanDb: number;
  maxDb: number;
  spikeDb: number;
  speechRatio: number;
  sceneCount: number;
  peakOffset: number;
}> {
  const runProbe = (withAudio: boolean) =>
    runExec(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'info',
        ...(startSec > 0 ? ['-ss', String(startSec)] : []),
        '-t',
        String(windowSec),
        '-i',
        mediaUrlOrPath,
        '-vf',
        "fps=2,select='gt(scene,0.14)',showinfo",
        ...(withAudio
          ? ['-af', 'volumedetect,silencedetect=noise=-34dB:d=1.0']
          : ['-an']),
        '-f',
        'null',
        '-',
      ],
      25_000
    );

  let probe = await runProbe(hasAudioHint);
  if (probe.code !== 0 && hasAudioHint && !probe.stderr.includes('mean_volume')) {
    probe = await runProbe(false);
  }

  const meanM = probe.stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  const maxM = probe.stderr.match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  const meanDb = meanM ? Number(meanM[1]) : -32;
  const maxDb = maxM ? Number(maxM[1]) : -14;
  const spikeDb = Math.max(0, maxDb - meanDb);

  let silenceTotal = 0;
  const silMatches = probe.stderr.matchAll(/silence_duration:\s*(\d+(?:\.\d+)?)/g);
  for (const m of silMatches) {
    silenceTotal += Number(m[1]) || 0;
  }
  const speechRatio = meanM
    ? Math.max(0.05, Math.min(1, 1 - silenceTotal / Math.max(4, windowSec)))
    : 0.65;

  const sceneTimes: number[] = [];
  const ptMatches = probe.stderr.matchAll(/pts_time:\s*(\d+(?:\.\d+)?)/g);
  for (const m of ptMatches) {
    const t = Number(m[1]);
    if (Number.isFinite(t)) sceneTimes.push(t);
  }

  let peakOffset = Math.round(windowSec * 0.45);
  if (sceneTimes.length > 0) {
    peakOffset = Math.round(sceneTimes[Math.floor(sceneTimes.length / 2)]);
  }

  return {
    meanDb,
    maxDb,
    spikeDb,
    speechRatio,
    sceneCount: sceneTimes.length,
    peakOffset,
  };
}

function normalizeKickTimestampIso(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const isoCandidate = trimmed.includes('T')
    ? trimmed
    : trimmed.replace(' ', 'T') + (trimmed.endsWith('Z') ? '' : 'Z');
  const ms = Date.parse(isoCandidate);
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms).toISOString();
}

async function probeHlsDurationSec(masterUrl: string): Promise<number | null> {
  try {
    const lowUrl = await pickHlsVariant(masterUrl, 'lowest');
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 7000);
    const resp = await fetch(lowUrl, {
      signal: ac.signal,
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const text = await resp.text();
    let total = 0;
    for (const m of text.matchAll(/#EXTINF:([\d.]+)/g)) {
      total += Number(m[1]) || 0;
    }
    return total > 20 ? Math.round(total) : null;
  } catch {
    return null;
  }
}

interface ChatMessageSample {
  text: string;
  userKey: string;
  createdAtMs: number;
}

interface ChatWindowStats {
  count: number;
  spanSec: number;
  msgsPerSec: number;
  hypeHits: number;
  laughHits: number;
  uniqueRatio: number;
  hypeScore: number;
  topReactions: string[];
}

const HYPE_REACTION_REGEX =
  /\b(ja+j+a*|ha+h+a*|jsjs+|kekw+|widekekw+|omegalul+|lulw?|lmao+|lmfao+|rofl|xd+|muerto|no+o+|que+|wtf+|omg+|www+|clip+|clipeen|pog+|poggers|uff+|god+|cine+|cinema|loco+|brutal|insane|clutch|gg+|rip|f+|monka\w*|pepe\w*|catjam|vibepls|goat)\b/gi;
const LAUGH_REGEX =
  /\b(ja+j+a*|ha+h+a*|jsjs+|kekw+|widekekw+|omegalul+|lulw?|lmao+|lmfao+|rofl|xd+)\b/i;

function scoreChatMessages(rawMessages: ChatMessageSample[]): ChatWindowStats {
  const valid = rawMessages.filter((m) => {
    const t = m.text.trim();
    if (!t) return false;
    if (t.startsWith('!') || /https?:\/\//i.test(t)) return false;
    if (/^(nightbot|streamelements|kickbot|fossabot|moobot)$/i.test(m.userKey)) return false;
    return true;
  });

  if (valid.length === 0) {
    return {
      count: 0,
      spanSec: 5,
      msgsPerSec: 0,
      hypeHits: 0,
      laughHits: 0,
      uniqueRatio: 0,
      hypeScore: 0,
      topReactions: [],
    };
  }

  let minMs = Infinity;
  let maxMs = -Infinity;
  const users = new Set<string>();
  const tokenFreq = new Map<string, number>();
  let hypeHits = 0;
  let laughHits = 0;
  let capsOrBangHits = 0;
  let emoteCount = 0;

  for (const m of valid) {
    if (m.createdAtMs > 0) {
      if (m.createdAtMs < minMs) minMs = m.createdAtMs;
      if (m.createdAtMs > maxMs) maxMs = m.createdAtMs;
    }
    if (m.userKey) users.add(m.userKey);

    let readable = m.text;
    for (const em of m.text.matchAll(/\[emote:\d+:([a-zA-Z0-9_]+)\]/g)) {
      emoteCount++;
      const name = em[1];
      if (name && name.length >= 2) {
        const key = name.slice(0, 18);
        tokenFreq.set(key, (tokenFreq.get(key) || 0) + 1);
        if (HYPE_REACTION_REGEX.test(name)) hypeHits++;
        HYPE_REACTION_REGEX.lastIndex = 0;
      }
    }
    readable = readable.replace(/\[emote:\d+:([a-zA-Z0-9_]+)\]/g, ' $1 ');

    const matches = readable.match(HYPE_REACTION_REGEX);
    if (matches && matches.length > 0) {
      hypeHits += Math.min(3, matches.length);
      for (const tok of matches) {
        const norm = tok.length > 10 ? tok.slice(0, 8).toUpperCase() : tok.toUpperCase();
        tokenFreq.set(norm, (tokenFreq.get(norm) || 0) + 1);
      }
    }
    if (LAUGH_REGEX.test(readable)) laughHits++;

    const alphaOnly = readable.replace(/[^a-zA-Z]/g, '');
    if (
      (alphaOnly.length >= 4 && alphaOnly === alphaOnly.toUpperCase()) ||
      /[!?]{3,}/.test(readable)
    ) {
      capsOrBangHits++;
    }
  }

  const spanSec =
    Number.isFinite(minMs) && Number.isFinite(maxMs) && maxMs >= minMs
      ? Math.max(0.8, (maxMs - minMs) / 1000)
      : 5;
  const msgsPerSec = Number((valid.length / spanSec).toFixed(1));
  const uniqueRatio = users.size / valid.length;
  const hypeDensity = (hypeHits + capsOrBangHits * 0.7 + emoteCount * 0.45) / valid.length;

  // High velocity + many distinct viewers reacting + hype tokens/emotes
  const hypeScore =
    Math.min(48, msgsPerSec * 2.2) +
    Math.min(22, hypeDensity * 16) +
    uniqueRatio * 18 +
    Math.min(12, laughHits * 0.8);

  const topReactions = [...tokenFreq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([tok]) => tok);

  return {
    count: valid.length,
    spanSec,
    msgsPerSec,
    hypeHits,
    laughHits,
    uniqueRatio,
    hypeScore: Math.round(hypeScore),
    topReactions,
  };
}

interface ChatPeakWindow {
  offsetSec: number; // peak chat time relative to VOD start
  clipStartSec: number; // aligned ~14s BEFORE chat exploded
  msgsPerSec: number;
  hypeScore: number;
  topReactions: string[];
  sustained: boolean;
}

async function fetchKickChatWindow(
  channelId: number,
  targetIso: string
): Promise<ChatWindowStats | null> {
  const urls = [
    `https://kick.com/api/v2/channels/${channelId}/messages?start_time=${encodeURIComponent(targetIso)}`,
    `https://web.kick.com/api/v1/chat/${channelId}/history?start_time=${encodeURIComponent(targetIso)}`,
  ];

  for (const url of urls) {
    const json = await fetchKickJson<{
      data?: {
        messages?: Array<{
          content?: string;
          user_id?: number | string;
          sender?: { id?: number | string; username?: string };
          created_at?: string;
        }>;
      };
    }>(url);
    const list = json?.data?.messages;
    if (Array.isArray(list)) {
      if (list.length === 0) return null;
      const mapped: ChatMessageSample[] = list.map((m) => ({
        text: String(m.content || ''),
        userKey: String(m.sender?.username || m.sender?.id || m.user_id || ''),
        createdAtMs: m.created_at ? Date.parse(m.created_at) || 0 : 0,
      }));
      return scoreChatMessages(mapped);
    }
  }
  return null;
}

async function scanKickChatPeaks(params: {
  channelId: number;
  vodStartIso: string;
  durationSec: number;
  clipDur: number;
  excludeRanges: Array<{ start: number; end: number }>;
  seed?: number;
}): Promise<ChatPeakWindow[]> {
  const { channelId, vodStartIso, durationSec, clipDur, excludeRanges, seed } = params;
  const vodStartMs = Date.parse(vodStartIso);
  if (!Number.isFinite(vodStartMs) || durationSec < 45) return [];

  const usableSpan = Math.max(20, durationSec - clipDur - 15);
  const sampleCount = Math.min(30, Math.max(10, Math.floor(usableSpan / 120)));
  const jitterSeed = Number(seed) || Math.floor(Math.random() * 10000);

  const isExcluded = (clipStart: number) =>
    excludeRanges.some(
      (r) =>
        Math.min(clipStart + clipDur, r.end) - Math.max(clipStart, r.start) >
        Math.min(10, clipDur * 0.35)
    );

  const probeOffsets: number[] = [];
  for (let i = 0; i < sampleCount; i++) {
    const frac = (i + 0.35 + (((jitterSeed * 29 + i * 17) % 100) / 100) * 0.35) / sampleCount;
    const off = Math.round(25 + Math.min(0.97, Math.max(0.01, frac)) * usableSpan);
    const clipStart = Math.max(0, off - 14);
    if (!isExcluded(clipStart)) probeOffsets.push(off);
  }

  const samples: Array<{ offsetSec: number; stats: ChatWindowStats }> = [];
  const concurrency = 8;
  for (let i = 0; i < probeOffsets.length; i += concurrency) {
    const batch = probeOffsets.slice(i, i + concurrency);
    const batchRes = await Promise.all(
      batch.map(async (off) => {
        const iso = new Date(vodStartMs + off * 1000).toISOString();
        const stats = await fetchKickChatWindow(channelId, iso);
        return stats && stats.count > 0 ? { offsetSec: off, stats } : null;
      })
    );
    for (const r of batchRes) {
      if (r) samples.push(r);
    }
  }

  if (samples.length === 0) return [];

  // Refine top 5 bursts (+8s / -8s) to confirm sustained chat chaos & catch burst onset
  samples.sort((a, b) => b.stats.hypeScore - a.stats.hypeScore);
  const topCandidates = samples.slice(0, 5);
  const refined: ChatPeakWindow[] = [];

  await Promise.all(
    topCandidates.map(async (cand) => {
      const preOff = Math.max(15, cand.offsetSec - 8);
      const postOff = Math.min(durationSec - 10, cand.offsetSec + 8);
      const [preStats, postStats] = await Promise.all([
        fetchKickChatWindow(channelId, new Date(vodStartMs + preOff * 1000).toISOString()),
        fetchKickChatWindow(channelId, new Date(vodStartMs + postOff * 1000).toISOString()),
      ]);

      const neighborRate = Math.max(preStats?.msgsPerSec || 0, postStats?.msgsPerSec || 0);
      const sustained = neighborRate >= Math.max(3.5, cand.stats.msgsPerSec * 0.45);
      const peakOffset =
        preStats && preStats.hypeScore > cand.stats.hypeScore
          ? preOff
          : postStats && postStats.hypeScore > cand.stats.hypeScore
            ? postOff
            : cand.offsetSec;

      const bestStats =
        preStats && preStats.hypeScore > cand.stats.hypeScore
          ? preStats
          : postStats && postStats.hypeScore > cand.stats.hypeScore
            ? postStats
            : cand.stats;

      const mergedReactions = Array.from(
        new Set([
          ...cand.stats.topReactions,
          ...(preStats?.topReactions || []),
          ...(postStats?.topReactions || []),
        ])
      ).slice(0, 3);

      const finalScore = Math.min(
        99,
        bestStats.hypeScore + (sustained ? 12 : 0)
      );
      const clipStartSec = Math.max(
        0,
        Math.min(durationSec - clipDur, peakOffset - 14)
      );

      refined.push({
        offsetSec: peakOffset,
        clipStartSec,
        msgsPerSec: Math.max(cand.stats.msgsPerSec, bestStats.msgsPerSec),
        hypeScore: finalScore,
        topReactions: mergedReactions,
        sustained,
      });
    })
  );

  // Merge non-top remaining samples cleanly as backups
  for (const s of samples.slice(5)) {
    const clipStartSec = Math.max(0, Math.min(durationSec - clipDur, s.offsetSec - 14));
    refined.push({
      offsetSec: s.offsetSec,
      clipStartSec,
      msgsPerSec: s.stats.msgsPerSec,
      hypeScore: s.stats.hypeScore,
      topReactions: s.stats.topReactions,
      sustained: false,
    });
  }

  refined.sort((a, b) => b.hypeScore - a.hypeScore);
  return refined;
}

async function scanYouTubeLiveChatPeaks(params: {
  youtubeUrl: string;
  durationSec: number;
  clipDur: number;
  excludeRanges: Array<{ start: number; end: number }>;
  cookiePath?: string | null;
}): Promise<ChatPeakWindow[]> {
  const { youtubeUrl, durationSec, clipDur, excludeRanges, cookiePath } = params;
  const tmpDir = path.join(os.tmpdir(), `capaclip-ytchat-${crypto.randomUUID()}`);
  try {
    await fs.promises.mkdir(tmpDir, { recursive: true });
    const ytDlp = await ensureYtDlp();
    const args = [
      '--js-runtimes',
      'node',
      '--write-subs',
      '--sub-langs',
      'live_chat',
      '--skip-download',
      '--no-playlist',
      '--no-warnings',
      ...(cookiePath ? ['--cookies', cookiePath] : []),
      '-o',
      path.join(tmpDir, 'chat.%(ext)s'),
      youtubeUrl,
    ];
    await runExec(ytDlp, args, 28_000);
    const files = await fs.promises.readdir(tmpDir);
    const chatFile = files.find((f) => f.includes('live_chat'));
    if (!chatFile) return [];

    const fullPath = path.join(tmpDir, chatFile);
    interface BucketAcc {
      msgs: ChatMessageSample[];
    }
    const buckets = new Map<number, BucketAcc>();

    const rl = readline.createInterface({
      input: fs.createReadStream(fullPath, { encoding: 'utf8' }),
      crlfDelay: Infinity,
    });

    for await (const line of rl) {
      if (!line || line[0] !== '{') continue;
      try {
        const obj = JSON.parse(line) as {
          replayChatItemAction?: {
            videoOffsetTimeMsec?: string | number;
            actions?: Array<{
              addChatItemAction?: {
                item?: {
                  liveChatTextMessageRenderer?: {
                    authorName?: { simpleText?: string };
                    message?: {
                      runs?: Array<{ text?: string; emoji?: { shortcuts?: string[] } }>;
                    };
                  };
                };
              };
            }>;
          };
        };
        const action = obj.replayChatItemAction;
        if (!action) continue;
        const offsetMs = Number(action.videoOffsetTimeMsec);
        if (!Number.isFinite(offsetMs) || offsetMs < 0) continue;
        const bucketIdx = Math.floor(offsetMs / 10_000);

        for (const a of action.actions || []) {
          const renderer = a.addChatItemAction?.item?.liveChatTextMessageRenderer;
          if (!renderer?.message?.runs) continue;
          const text = renderer.message.runs
            .map((r) => r.text || r.emoji?.shortcuts?.[0] || '')
            .join('')
            .trim();
          if (!text) continue;
          const author = renderer.authorName?.simpleText || '';
          let bucket = buckets.get(bucketIdx);
          if (!bucket) {
            bucket = { msgs: [] };
            buckets.set(bucketIdx, bucket);
          }
          if (bucket.msgs.length < 180) {
            bucket.msgs.push({
              text,
              userKey: author,
              createdAtMs: offsetMs,
            });
          }
        }
      } catch {
        // skip malformed line
      }
    }

    const isExcluded = (clipStart: number) =>
      excludeRanges.some(
        (r) =>
          Math.min(clipStart + clipDur, r.end) - Math.max(clipStart, r.start) >
          Math.min(10, clipDur * 0.35)
      );

    const peaks: ChatPeakWindow[] = [];
    for (const [bIdx, b] of buckets.entries()) {
      if (b.msgs.length < 3) continue;
      const offsetSec = bIdx * 10 + 5;
      if (offsetSec < 15 || offsetSec > durationSec - 10) continue;
      const clipStartSec = Math.max(0, Math.min(durationSec - clipDur, offsetSec - 12));
      if (isExcluded(clipStartSec)) continue;
      const stats = scoreChatMessages(b.msgs);
      if (stats.count === 0) continue;
      peaks.push({
        offsetSec,
        clipStartSec,
        msgsPerSec: Number((stats.count / 10).toFixed(1)),
        hypeScore: Math.min(99, stats.hypeScore + (stats.count >= 20 ? 10 : 0)),
        topReactions: stats.topReactions,
        sustained: stats.count >= 15,
      });
    }

    peaks.sort((a, b) => b.hypeScore - a.hypeScore);
    const deduped: ChatPeakWindow[] = [];
    for (const p of peaks) {
      if (deduped.some((d) => Math.abs(d.clipStartSec - p.clipStartSec) < clipDur)) continue;
      deduped.push(p);
      if (deduped.length >= 10) break;
    }
    return deduped;
  } catch {
    return [];
  } finally {
    fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function createServer() {
  const app = express();
  const ffmpegProbe = await runExec('ffmpeg', ['-version'], 5_000);
  const ffmpegAvailable = ffmpegProbe.code === 0;
  if (!ffmpegAvailable) {
    console.error('FFmpeg is unavailable; clip extraction and rendering are disabled.');
  }

  // Allow optional static hosting (e.g. GitHub Pages + VITE_API_BASE_URL) to talk to the API server
  app.use('/api', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type,Authorization,X-Firebase-ID-Token,Range,X-Server-Clip-Id,X-Render-Spec-Id,X-Render-Spec,X-Return-Meta,X-Upload-Id,X-File-Name,X-Media-Kind'
    );
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range,Content-Length,Accept-Ranges,X-Server-Clip-Id');
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  });

  app.use('/api', async (req, res, next) => {
    const publicPath =
      req.path === '/health' ||
      req.path === '/capabilities' ||
      (req.method === 'GET' &&
        (/^\/media\/[a-zA-Z0-9_-]+$/.test(req.path) || req.path === '/kick/clip-stream'));
    if (publicPath || req.method === 'OPTIONS') return next();

    const token = String(req.headers['x-firebase-id-token'] || '').trim();
    if (!token) {
      return res.status(401).json({ error: 'Inicia sesión con Google para usar el servidor de clips.' });
    }

    try {
      await firebaseAdminAuth.verifyIdToken(token);
      return next();
    } catch (error) {
      const code =
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        typeof error.code === 'string'
          ? error.code
          : '';
      if (code.startsWith('auth/')) {
        return res.status(401).json({ error: 'La sesión de Firebase expiró o no es válida. Inicia sesión de nuevo.' });
      }
      console.error('Firebase API token verification failed:', error);
      return res.status(503).json({ error: 'No se pudo validar la sesión con Firebase.' });
    }
  });

  app.use(express.json({ limit: '35mb' }));

  // Serialize heavy FFmpeg render compositing to prevent container OOM kills (exit 137) when multiple clips render concurrently
  let renderChain: Promise<void> = Promise.resolve();
  const withRenderLock = async <T,>(fn: () => Promise<T>): Promise<T> => {
    const prev = renderChain;
    let release!: () => void;
    renderChain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
    }
  };

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  const getPublicAppUrl = () => {
    const raw = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
    if (raw && /^https?:\/\//i.test(raw)) return raw;
    return `http://localhost:${PORT}`;
  };

  interface PendingOAuthState {
    platform: 'tiktok' | 'facebook';
    codeVerifier?: string;
    createdAt: number;
  }

  interface SocialSessionEntry {
    platform: 'tiktok' | 'facebook';
    createdAt: number;
    accessToken: string;
    tiktokAccount?: { openId: string; displayName: string; avatarUrl?: string };
    facebookAccount?: {
      id: string;
      name: string;
      pictureUrl?: string;
      pages: Array<{ id: string; name: string; pictureUrl?: string; accessToken: string }>;
    };
  }

  interface OAuthHandoffEntry {
    platform: 'tiktok' | 'facebook';
    sessionToken: string;
    account: Record<string, unknown>;
    createdAt: number;
  }

  const pendingOAuthStates = new Map<string, PendingOAuthState>();
  const socialSessions = new Map<string, SocialSessionEntry>();
  const oauthHandoffs = new Map<string, OAuthHandoffEntry>();

  const pruneSocialAuthStores = () => {
    const now = Date.now();
    for (const [k, v] of pendingOAuthStates.entries()) {
      if (now - v.createdAt > 10 * 60_000) pendingOAuthStates.delete(k);
    }
    for (const [k, v] of oauthHandoffs.entries()) {
      if (now - v.createdAt > 60_000) oauthHandoffs.delete(k);
    }
    for (const [k, v] of socialSessions.entries()) {
      if (now - v.createdAt > 12 * 60 * 60_000) socialSessions.delete(k);
    }
  };

  const escapePopupHtml = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const safeJsonForScript = (obj: unknown) =>
    JSON.stringify(obj).replace(/</g, '\\u003c');

  app.get('/api/capabilities', (_req, res) => {
    const baseUrl = getPublicAppUrl();
    res.json({
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      tiktokConfigured: Boolean(
        process.env.TIKTOK_CLIENT_KEY?.trim() && process.env.TIKTOK_CLIENT_SECRET?.trim()
      ),
      facebookConfigured: Boolean(
        process.env.FACEBOOK_APP_ID?.trim() && process.env.FACEBOOK_APP_SECRET?.trim()
      ),
      tiktokRedirectUri: `${baseUrl}/auth/tiktok/callback`,
      facebookRedirectUri: `${baseUrl}/auth/facebook/callback`,
    });
  });

  app.get('/api/oauth/tiktok/url', (req, res) => {
    pruneSocialAuthStores();
    const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim();
    const clientSecret = process.env.TIKTOK_CLIENT_SECRET?.trim();
    const redirectUri = `${getPublicAppUrl()}/auth/tiktok/callback`;
    if (!clientKey || !clientSecret) {
      return res.status(400).json({
        ok: false,
        configured: false,
        redirectUri,
        error:
          'Falta configurar TIKTOK_CLIENT_KEY y TIKTOK_CLIENT_SECRET en Settings > Secrets de AI Studio.',
      });
    }

    const state = crypto.randomBytes(16).toString('hex');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto
      .createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');

    pendingOAuthStates.set(state, {
      platform: 'tiktok',
      codeVerifier,
      createdAt: Date.now(),
    });

    const reauth = req.query.reauth === '1' || req.query.reauth === 'true';
    const params = new URLSearchParams({
      client_key: clientKey,
      scope: 'user.info.basic,video.publish,video.upload',
      response_type: 'code',
      redirect_uri: redirectUri,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      disable_auto_auth: reauth ? '1' : '0',
    });

    return res.json({
      ok: true,
      configured: true,
      url: `https://www.tiktok.com/v2/auth/authorize/?${params.toString()}`,
    });
  });

  app.get(['/auth/tiktok/callback', '/auth/tiktok/callback/'], async (req, res) => {
    pruneSocialAuthStores();
    const sendPopupError = (msg: string) => {
      const payload = safeJsonForScript({
        type: 'OAUTH_AUTH_ERROR',
        platform: 'tiktok',
        error: msg,
      });
      res.status(400).send(
        `<!doctype html><html><body style="font-family:sans-serif;background:#0B0D11;color:#F1F5F9;padding:24px"><p>${escapePopupHtml(msg)}</p><script>if(window.opener){window.opener.postMessage(${payload},'*');setTimeout(()=>window.close(),1200);}</script></body></html>`
      );
    };

    try {
      const code = typeof req.query.code === 'string' ? req.query.code : '';
      const state = typeof req.query.state === 'string' ? req.query.state : '';
      const errParam = typeof req.query.error_description === 'string' ? req.query.error_description : (typeof req.query.error === 'string' ? req.query.error : '');

      if (errParam) {
        return sendPopupError(`TikTok rechazó la autorización: ${errParam}`);
      }
      const pending = state ? pendingOAuthStates.get(state) : undefined;
      if (state) pendingOAuthStates.delete(state);
      if (!code || !pending || pending.platform !== 'tiktok') {
        return sendPopupError('Estado de autorización inválido o expirado en TikTok.');
      }

      const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim() || '';
      const clientSecret = process.env.TIKTOK_CLIENT_SECRET?.trim() || '';
      const redirectUri = `${getPublicAppUrl()}/auth/tiktok/callback`;

      const form = new URLSearchParams({
        client_key: clientKey,
        client_secret: clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        ...(pending.codeVerifier ? { code_verifier: pending.codeVerifier } : {}),
      });

      const tokResp = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      });
      const tokJson = (await tokResp.json()) as {
        access_token?: string;
        open_id?: string;
        error_description?: string;
        error?: string;
      };
      if (!tokResp.ok || !tokJson.access_token) {
        return sendPopupError(
          tokJson.error_description || tokJson.error || 'No se pudo obtener el acceso de TikTok.'
        );
      }

      let displayName = 'Cuenta TikTok';
      let avatarUrl: string | undefined;
      let openId = tokJson.open_id || 'tiktok-user';
      try {
        const userResp = await fetch(
          'https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url',
          {
            headers: { Authorization: `Bearer ${tokJson.access_token}` },
          }
        );
        if (userResp.ok) {
          const userJson = (await userResp.json()) as {
            data?: {
              user?: { open_id?: string; display_name?: string; avatar_url?: string };
            };
          };
          const u = userJson.data?.user;
          if (u?.open_id) openId = u.open_id;
          if (u?.display_name) displayName = u.display_name;
          if (u?.avatar_url) avatarUrl = u.avatar_url;
        }
      } catch {
        // user profile lookup is optional if basic fields suffice
      }

      const sessionToken = crypto.randomBytes(32).toString('hex');
      const handoffCode = crypto.randomBytes(24).toString('hex');
      const safeAccount = { openId, displayName, avatarUrl };

      socialSessions.set(sessionToken, {
        platform: 'tiktok',
        createdAt: Date.now(),
        accessToken: tokJson.access_token,
        tiktokAccount: safeAccount,
      });
      oauthHandoffs.set(handoffCode, {
        platform: 'tiktok',
        sessionToken,
        account: safeAccount,
        createdAt: Date.now(),
      });

      const payload = safeJsonForScript({
        type: 'OAUTH_AUTH_SUCCESS',
        platform: 'tiktok',
        handoffCode,
      });
      return res.send(
        `<!doctype html><html><body style="font-family:sans-serif;background:#0B0D11;color:#F1F5F9;padding:24px"><p>TikTok conectado correctamente. Esta ventana se cerrará automáticamente.</p><script>if(window.opener){window.opener.postMessage(${payload},'*');window.close();}else{window.location.href='/';}</script></body></html>`
      );
    } catch (err: unknown) {
      return sendPopupError(
        err instanceof Error ? err.message : 'Error inesperado al conectar TikTok.'
      );
    }
  });

  app.get('/api/oauth/facebook/url', (_req, res) => {
    pruneSocialAuthStores();
    const appId = process.env.FACEBOOK_APP_ID?.trim();
    const appSecret = process.env.FACEBOOK_APP_SECRET?.trim();
    const redirectUri = `${getPublicAppUrl()}/auth/facebook/callback`;
    if (!appId || !appSecret) {
      return res.status(400).json({
        ok: false,
        configured: false,
        redirectUri,
        error:
          'Falta configurar FACEBOOK_APP_ID y FACEBOOK_APP_SECRET en Settings > Secrets de AI Studio.',
      });
    }

    const state = crypto.randomBytes(16).toString('hex');
    pendingOAuthStates.set(state, {
      platform: 'facebook',
      createdAt: Date.now(),
    });

    const params = new URLSearchParams({
      client_id: appId,
      redirect_uri: redirectUri,
      state,
      response_type: 'code',
      scope: 'pages_show_list,pages_read_engagement,pages_manage_posts,public_profile',
    });

    return res.json({
      ok: true,
      configured: true,
      url: `https://www.facebook.com/v21.0/dialog/oauth?${params.toString()}`,
    });
  });

  app.get(['/auth/facebook/callback', '/auth/facebook/callback/'], async (req, res) => {
    pruneSocialAuthStores();
    const sendPopupError = (msg: string) => {
      const payload = safeJsonForScript({
        type: 'OAUTH_AUTH_ERROR',
        platform: 'facebook',
        error: msg,
      });
      res.status(400).send(
        `<!doctype html><html><body style="font-family:sans-serif;background:#0B0D11;color:#F1F5F9;padding:24px"><p>${escapePopupHtml(msg)}</p><script>if(window.opener){window.opener.postMessage(${payload},'*');setTimeout(()=>window.close(),1200);}</script></body></html>`
      );
    };

    try {
      const code = typeof req.query.code === 'string' ? req.query.code : '';
      const state = typeof req.query.state === 'string' ? req.query.state : '';
      const errMsg =
        typeof req.query.error_description === 'string'
          ? req.query.error_description
          : typeof req.query.error_message === 'string'
            ? req.query.error_message
            : typeof req.query.error === 'string'
              ? req.query.error
              : '';

      if (errMsg) {
        return sendPopupError(`Facebook rechazó la autorización: ${errMsg}`);
      }
      const pending = state ? pendingOAuthStates.get(state) : undefined;
      if (state) pendingOAuthStates.delete(state);
      if (!code || !pending || pending.platform !== 'facebook') {
        return sendPopupError('Estado de autorización inválido o expirado en Facebook.');
      }

      const appId = process.env.FACEBOOK_APP_ID?.trim() || '';
      const appSecret = process.env.FACEBOOK_APP_SECRET?.trim() || '';
      const redirectUri = `${getPublicAppUrl()}/auth/facebook/callback`;

      const tokParams = new URLSearchParams({
        client_id: appId,
        client_secret: appSecret,
        redirect_uri: redirectUri,
        code,
      });
      const tokResp = await fetch(
        `https://graph.facebook.com/v21.0/oauth/access_token?${tokParams.toString()}`
      );
      const tokJson = (await tokResp.json()) as {
        access_token?: string;
        error?: { message?: string };
      };
      if (!tokResp.ok || !tokJson.access_token) {
        return sendPopupError(
          tokJson.error?.message || 'No se pudo obtener el token de Facebook.'
        );
      }

      const meResp = await fetch(
        `https://graph.facebook.com/v21.0/me?fields=id,name,picture&access_token=${encodeURIComponent(
          tokJson.access_token
        )}`
      );
      const meJson = (await meResp.json()) as {
        id?: string;
        name?: string;
        picture?: { data?: { url?: string } };
      };

      const pagesResp = await fetch(
        `https://graph.facebook.com/v21.0/me/accounts?fields=id,name,access_token,picture&access_token=${encodeURIComponent(
          tokJson.access_token
        )}`
      );
      const pagesJson = (await pagesResp.json()) as {
        data?: Array<{
          id?: string;
          name?: string;
          access_token?: string;
          picture?: { data?: { url?: string } };
        }>;
      };

      const pagesWithTokens = (pagesJson.data || [])
        .filter((p) => p.id && p.name && p.access_token)
        .map((p) => ({
          id: p.id!,
          name: p.name!,
          pictureUrl: p.picture?.data?.url,
          accessToken: p.access_token!,
        }));

      const safeAccount = {
        id: meJson.id || 'fb-user',
        name: meJson.name || 'Usuario de Facebook',
        pictureUrl: meJson.picture?.data?.url,
        pages: pagesWithTokens.map(({ id, name, pictureUrl }) => ({
          id,
          name,
          pictureUrl,
        })),
      };

      const sessionToken = crypto.randomBytes(32).toString('hex');
      const handoffCode = crypto.randomBytes(24).toString('hex');

      socialSessions.set(sessionToken, {
        platform: 'facebook',
        createdAt: Date.now(),
        accessToken: tokJson.access_token,
        facebookAccount: {
          id: safeAccount.id,
          name: safeAccount.name,
          pictureUrl: safeAccount.pictureUrl,
          pages: pagesWithTokens,
        },
      });
      oauthHandoffs.set(handoffCode, {
        platform: 'facebook',
        sessionToken,
        account: safeAccount,
        createdAt: Date.now(),
      });

      const payload = safeJsonForScript({
        type: 'OAUTH_AUTH_SUCCESS',
        platform: 'facebook',
        handoffCode,
      });
      return res.send(
        `<!doctype html><html><body style="font-family:sans-serif;background:#0B0D11;color:#F1F5F9;padding:24px"><p>Facebook conectado correctamente. Esta ventana se cerrará automáticamente.</p><script>if(window.opener){window.opener.postMessage(${payload},'*');window.close();}else{window.location.href='/';}</script></body></html>`
      );
    } catch (err: unknown) {
      return sendPopupError(
        err instanceof Error ? err.message : 'Error inesperado al conectar Facebook.'
      );
    }
  });

  app.post('/api/oauth/session', (req, res) => {
    pruneSocialAuthStores();
    const { handoffCode } = (req.body || {}) as { handoffCode?: string };
    const code = typeof handoffCode === 'string' ? handoffCode.trim() : '';
    const entry = code ? oauthHandoffs.get(code) : undefined;
    if (!entry) {
      return res.status(404).json({ ok: false, error: 'Código de sesión expirado o inválido.' });
    }
    oauthHandoffs.delete(code);
    return res.json({
      ok: true,
      platform: entry.platform,
      sessionToken: entry.sessionToken,
      account: entry.account,
    });
  });

  app.post('/api/oauth/disconnect', (req, res) => {
    const authHeader = String(req.headers.authorization || '');
    const m = authHeader.match(/^Bearer\s+(\S+)$/i);
    if (m) {
      socialSessions.delete(m[1]);
    }
    res.json({ ok: true });
  });

  app.post('/api/resolve-link', async (req, res) => {
    try {
      const {
        url: rawInput,
        youtubeCookies,
        excludeRanges = [],
        seed = 0,
      } = req.body as {
        url?: string;
        youtubeCookies?: string;
        excludeRanges?: Array<{ start: number; end: number }>;
        seed?: number;
      };
      if (!rawInput || typeof rawInput !== 'string') {
        return res.status(400).json({ error: 'Ingresa un enlace válido.' });
      }

      let parsed: URL;
      try {
        parsed = normalizeHttpUrl(rawInput);
      } catch {
        return res.status(400).json({ error: 'El formato del enlace no es válido.' });
      }

      const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
      const segments = parsed.pathname.split('/').filter(Boolean);

      // 1. KICK (Clip, VOD, or Channel)
      if (host === 'kick.com' || host.endsWith('.kick.com')) {
        const clipQuery = parsed.searchParams.get('clip');
        const videoQuery = parsed.searchParams.get('video') || parsed.searchParams.get('vod');
        let clipId: string | null = clipQuery;
        let videoId: string | null = videoQuery;
        let channelSlug: string | null = null;

        const cleanSegments =
          segments.length > 1 && ['es', 'en', 'pt', 'fr', 'de'].includes(segments[0].toLowerCase())
            ? segments.slice(1)
            : segments;

        if (!clipId) {
          const clipsIdx = cleanSegments.findIndex((s) => s === 'clips' || s === 'clip');
          if (clipsIdx >= 0 && cleanSegments[clipsIdx + 1]) {
            clipId = cleanSegments[clipsIdx + 1];
            if (clipsIdx > 0) channelSlug = cleanSegments[clipsIdx - 1];
          }
        }
        if (!clipId && !videoId) {
          const vidIdx = cleanSegments.findIndex((s) => s === 'videos' || s === 'video');
          if (vidIdx >= 0 && cleanSegments[vidIdx + 1]) {
            videoId = cleanSegments[vidIdx + 1];
            if (vidIdx > 0) channelSlug = cleanSegments[vidIdx - 1];
          } else if (vidIdx > 0) {
            channelSlug = cleanSegments[vidIdx - 1];
          } else if (
            cleanSegments.length >= 1 &&
            !['categories', 'browse', 'following', 'videos', 'video', 'clips'].includes(cleanSegments[0])
          ) {
            channelSlug = cleanSegments[0];
          }
        }

        if (clipId) {
          const data = await fetchKickJson<{
            clip?: {
              id?: string;
              title?: string;
              clip_url?: string;
              thumbnail_url?: string;
              duration?: number;
              views?: number;
              channel?: { slug?: string; username?: string };
            };
          }>(`https://kick.com/api/v2/clips/${encodeURIComponent(clipId)}`);

          const clip = data?.clip;
          if (!clip?.clip_url) {
            return res.status(404).json({
              ok: false,
              platform: 'kick',
              error: 'No se encontró ese clip en Kick o es privado.',
              candidates: [],
            });
          }

          return res.json({
            ok: true,
            platform: 'kick',
            sourceTitle: clip.title || `Clip de Kick (${clipId})`,
            channelName: clip.channel?.username || clip.channel?.slug || channelSlug || undefined,
            thumbnailUrl: clip.thumbnail_url,
            candidates: [
              {
                id: clip.id || clipId,
                title: clip.title || 'Clip de Kick',
                duration: Math.max(2, Number(clip.duration) || 30),
                views: Number(clip.views) || undefined,
                score: 96,
                reason: 'Clip directo de Kick',
                thumbnailUrl: clip.thumbnail_url,
                streamUrl: clip.clip_url,
                sourceKind: 'kick-clip',
              },
            ],
          });
        }

        if (videoId) {
          interface KickVideoV1 {
            id?: number;
            live_stream_id?: number;
            channel_id?: number;
            uuid?: string;
            views?: number;
            start_time?: string;
            created_at?: string;
            source?: string;
            s3?: string;
            livestream?: {
              id?: number;
              channel_id?: number;
              session_title?: string;
              start_time?: string;
              created_at?: string;
              duration?: number;
              thumbnail?: { url?: string };
              channel?: { id?: number; slug?: string; username?: string; playback_url?: string };
            };
          }
          let vod = await fetchKickJson<KickVideoV1>(
            `https://kick.com/api/v1/video/${encodeURIComponent(videoId)}`
          );

          const lookupSlug = channelSlug || vod?.livestream?.channel?.slug;
          if ((!vod?.source || !vod.source.startsWith('http')) && lookupSlug) {
            const list = await fetchKickJson<
              Array<{
                id?: number;
                channel_id?: number;
                slug?: string;
                start_time?: string;
                created_at?: string;
                session_title?: string;
                duration?: number;
                source?: string;
                views?: number;
                thumbnail?: { src?: string; url?: string };
                video?: { uuid?: string; id?: number; views?: number };
              }>
            >(`https://kick.com/api/v2/channels/${encodeURIComponent(lookupSlug)}/videos`);
            const match = (list || []).find(
              (v) =>
                v.video?.uuid === videoId ||
                String(v.id) === videoId ||
                String(v.video?.id) === videoId ||
                v.slug === videoId
            );
            if (match?.source) {
              vod = {
                id: match.video?.id,
                live_stream_id: match.id,
                channel_id: match.channel_id,
                uuid: match.video?.uuid,
                views: match.views ?? match.video?.views,
                start_time: match.start_time,
                created_at: match.created_at,
                source: match.source,
                livestream: {
                  id: match.id,
                  channel_id: match.channel_id,
                  session_title: match.session_title,
                  start_time: match.start_time,
                  created_at: match.created_at,
                  duration: match.duration,
                  thumbnail: { url: match.thumbnail?.url || match.thumbnail?.src },
                  channel: { id: match.channel_id, slug: lookupSlug },
                },
              };
            }
          }

          // Final fallback via yt-dlp Kick extractor if Kick API endpoints hide or remap the stream URL
          if (!vod?.source) {
            try {
              const ytDlp = await ensureYtDlp();
              const probe = await runExec(
                ytDlp,
                ['--dump-single-json', '--no-warnings', parsed.toString()],
                25_000
              );
              if (probe.code === 0 && probe.stdout.trim().startsWith('{')) {
                const info = JSON.parse(probe.stdout) as {
                  title?: string;
                  duration?: number;
                  thumbnail?: string;
                  uploader?: string;
                  url?: string;
                  manifest_url?: string;
                  formats?: Array<{ url?: string; manifest_url?: string }>;
                };
                const foundUrl =
                  info.manifest_url ||
                  info.url ||
                  info.formats?.find((f) => f.manifest_url || f.url)?.manifest_url ||
                  info.formats?.find((f) => f.url)?.url;
                if (foundUrl) {
                  vod = {
                    source: foundUrl,
                    livestream: {
                      session_title: info.title || 'VOD de Kick',
                      duration: info.duration || 3600,
                      thumbnail: { url: info.thumbnail },
                      channel: { slug: lookupSlug || undefined, username: info.uploader },
                    },
                  };
                }
              }
            } catch {
              // ignore yt-dlp fallback failure
            }
          }

          if (!vod?.source) {
            return res.status(404).json({
              ok: false,
              platform: 'kick',
              error:
                'No se pudo obtener el stream de este VOD en Kick (puede estar en vivo todavía, eliminado o ser exclusivo para suscriptores). Prueba pegar el link del canal para sacar sus clips o último VOD disponible.',
              candidates: [],
            });
          }

          const rawDurMs = Number(vod.livestream?.duration) || 0;
          let vodDuration =
            rawDurMs > 100_000 ? Math.round(rawDurMs / 1000) : Math.max(0, rawDurMs);
          if (vodDuration < 30 && vod.source.includes('.m3u8')) {
            const hlsDur = await probeHlsDurationSec(vod.source);
            if (hlsDur && hlsDur >= 30) vodDuration = hlsDur;
          }
          if (vodDuration < 30) vodDuration = 3600;

          const ownerSlug =
            vod.livestream?.channel?.slug || channelSlug || undefined;
          const livestreamIdStr = String(vod.live_stream_id || vod.livestream?.id || '');
          let vodChannelId = Number(
            vod.channel_id ||
              vod.livestream?.channel_id ||
              vod.livestream?.channel?.id ||
              0
          );
          if (!vodChannelId && ownerSlug) {
            const chInfo = await fetchKickJson<{ id?: number }>(
              `https://kick.com/api/v2/channels/${encodeURIComponent(ownerSlug)}`
            );
            if (chInfo?.id) vodChannelId = Number(chInfo.id);
          }
          const vodStartIso = normalizeKickTimestampIso(
            vod.livestream?.start_time ||
              vod.start_time ||
              vod.livestream?.created_at ||
              vod.created_at
          );

          const candidates: Array<Record<string, unknown>> = [];
          if (ownerSlug) {
            const clipFeed = await fetchKickJson<{
              clips?: Array<{
                id: string;
                livestream_id?: string | number;
                title?: string;
                clip_url?: string;
                thumbnail_url?: string;
                duration?: number;
                views?: number;
              }>;
            }>(`https://kick.com/api/v2/channels/${encodeURIComponent(ownerSlug)}/clips?sort=view&time=month`);
            const matchingClips = (clipFeed?.clips || []).filter(
              (c) => c.clip_url && (!livestreamIdStr || String(c.livestream_id) === livestreamIdStr)
            );
            for (const c of matchingClips.slice(0, 6)) {
              candidates.push({
                id: c.id,
                title: sanitizeClipTopicTitle(c.title, 'Clip popular del directo'),
                duration: Math.max(3, Number(c.duration) || 30),
                views: Number(c.views) || 0,
                score: 92,
                reason: c.views
                  ? `Clip existente en Kick (${c.views.toLocaleString()} vistas)`
                  : 'Clip existente en Kick',
                thumbnailUrl: c.thumbnail_url,
                streamUrl: c.clip_url,
                sourceKind: 'kick-clip',
              });
            }
          }

          return res.json({
            ok: true,
            platform: 'kick',
            sourceTitle: vod.livestream?.session_title || 'VOD de Kick',
            channelName: vod.livestream?.channel?.username || ownerSlug,
            thumbnailUrl: vod.livestream?.thumbnail?.url,
            vodStreamUrl: vod.source,
            vodDuration,
            vodChatContext:
              vodChannelId && vodStartIso
                ? { platform: 'kick', channelId: vodChannelId, vodStartIso }
                : undefined,
            candidates,
          });
        }

        if (channelSlug) {
          interface KickChannelInfoResp {
            id?: number;
            slug?: string;
            playback_url?: string;
            user?: { username?: string; profile_pic?: string };
            livestream?: {
              id?: number;
              is_live?: boolean;
              session_title?: string;
              start_time?: string;
              created_at?: string;
              thumbnail?: { url?: string };
            } | null;
          }

          const [channelData, initialClipsData, videosData] = await Promise.all([
            fetchKickJson<KickChannelInfoResp>(
              `https://kick.com/api/v2/channels/${encodeURIComponent(channelSlug)}`
            ),
            fetchKickJson<{
              clips?: Array<{
                id: string;
                title?: string;
                clip_url?: string;
                thumbnail_url?: string;
                duration?: number;
                views?: number;
                created_at?: string;
                creator?: { username?: string; slug?: string };
              }>;
            }>(
              `https://kick.com/api/v2/channels/${encodeURIComponent(channelSlug)}/clips?sort=view&time=week`
            ),
            fetchKickJson<
              Array<{
                id?: number;
                channel_id?: number;
                start_time?: string;
                created_at?: string;
                session_title?: string;
                duration?: number;
                source?: string;
                thumbnail?: { src?: string; url?: string };
              }>
            >(`https://kick.com/api/v2/channels/${encodeURIComponent(channelSlug)}/videos`),
          ]);

          let clipsData = initialClipsData;
          if (!clipsData?.clips || clipsData.clips.length === 0) {
            clipsData = await fetchKickJson(
              `https://kick.com/api/v2/channels/${encodeURIComponent(channelSlug)}/clips?sort=view&time=all`
            );
          }

          const candidates = (clipsData?.clips || [])
            .filter((c) => Boolean(c.clip_url))
            .slice(0, 10)
            .map((c, idx) => ({
              id: c.id,
              title: sanitizeClipTopicTitle(c.title, `Clip popular de ${channelSlug} #${idx + 1}`),
              duration: Math.max(3, Number(c.duration) || 30),
              views: Number(c.views) || 0,
              score: Math.max(70, 98 - idx * 3),
              reason: c.views
                ? `Clip existente en Kick (${c.views.toLocaleString()} vistas)`
                : 'Clip existente del canal',
              thumbnailUrl: c.thumbnail_url,
              streamUrl: c.clip_url!,
              sourceKind: 'kick-clip',
            }));

          const latestVod = (videosData || []).find((v) => Boolean(v.source));
          const latestDurMs = Number(latestVod?.duration) || 0;
          let latestVodDur =
            latestDurMs > 100_000 ? Math.round(latestDurMs / 1000) : Math.max(0, latestDurMs);
          if (latestVod?.source && latestVodDur < 30 && latestVod.source.includes('.m3u8')) {
            const hlsDur = await probeHlsDurationSec(latestVod.source);
            if (hlsDur && hlsDur >= 30) latestVodDur = hlsDur;
          }
          if (latestVod && latestVodDur < 30) latestVodDur = 3600;

          const latestVodStartIso = normalizeKickTimestampIso(
            latestVod?.start_time || latestVod?.created_at
          );

          // If channel is live right now and has no VOD or live DVR buffer is available, allow live stream scanning
          const isLiveNow = Boolean(channelData?.livestream?.is_live);
          let resolvedStreamUrl = latestVod?.source;
          let resolvedStreamDur = latestVod ? latestVodDur : undefined;
          let resolvedChatContext =
            latestVod?.channel_id && latestVodStartIso
              ? {
                  platform: 'kick' as const,
                  channelId: Number(latestVod.channel_id),
                  vodStartIso: latestVodStartIso,
                }
              : undefined;

          if (!resolvedStreamUrl && isLiveNow && channelData?.playback_url) {
            const liveBufDur = await probeHlsDurationSec(channelData.playback_url);
            if (liveBufDur && liveBufDur >= 20) {
              resolvedStreamUrl = channelData.playback_url;
              resolvedStreamDur = liveBufDur;
              const liveStartIso = normalizeKickTimestampIso(
                channelData.livestream?.start_time || channelData.livestream?.created_at
              );
              if (channelData.id && liveStartIso) {
                resolvedChatContext = {
                  platform: 'kick',
                  channelId: Number(channelData.id),
                  vodStartIso: liveStartIso,
                };
              }
            }
          }

          if (candidates.length === 0 && !resolvedStreamUrl) {
            return res.status(404).json({
              ok: false,
              platform: 'kick',
              error: `No se encontraron clips ni directos/VODs públicos para el canal "${channelSlug}".`,
              candidates: [],
            });
          }

          return res.json({
            ok: true,
            platform: 'kick',
            sourceTitle:
              (isLiveNow ? channelData?.livestream?.session_title : undefined) ||
              latestVod?.session_title ||
              `Canal de Kick: ${channelData?.user?.username || channelSlug}`,
            channelName: channelData?.user?.username || channelSlug,
            isLiveNow,
            thumbnailUrl:
              channelData?.livestream?.thumbnail?.url ||
              candidates[0]?.thumbnailUrl ||
              latestVod?.thumbnail?.url ||
              latestVod?.thumbnail?.src ||
              channelData?.user?.profile_pic,
            vodStreamUrl: resolvedStreamUrl,
            vodDuration: resolvedStreamDur,
            vodChatContext: resolvedChatContext,
            candidates,
          });
        }

        return res.status(400).json({
          ok: false,
          platform: 'kick',
          error: 'Pega un link de canal, VOD o clip de Kick (ej: https://kick.com/streamer).',
          candidates: [],
        });
      }

      // 2. TWITCH CLIPS
      if (host === 'twitch.tv' || host === 'clips.twitch.tv' || host.endsWith('.twitch.tv')) {
        let clipSlug = '';
        if (host === 'clips.twitch.tv' && segments[0]) {
          clipSlug = segments[0];
        } else {
          const clipIdx = segments.findIndex((s) => s === 'clip');
          if (clipIdx >= 0 && segments[clipIdx + 1]) {
            clipSlug = segments[clipIdx + 1];
          }
        }
        if (!clipSlug) {
          return res.status(400).json({
            ok: false,
            platform: 'twitch',
            error: 'Por ahora para Twitch pega el enlace directo de un clip (clips.twitch.tv/... o .../clip/...).',
            candidates: [],
          });
        }

        const gqlResp = await fetch('https://gql.twitch.tv/gql', {
          method: 'POST',
          headers: {
            'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            query: `query {
              clip(slug: "${clipSlug.replace(/[^a-zA-Z0-9_-]/g, '')}") {
                id
                title
                durationSeconds
                viewCount
                thumbnailURL
                broadcaster { displayName }
                videoQualities { quality sourceURL }
                playbackAccessToken(params: { isLive: false, isVod: false, playerType: "embed" }) {
                  signature
                  value
                }
              }
            }`,
          }),
        });

        const gqlJson = (await gqlResp.json()) as {
          data?: {
            clip?: {
              id?: string;
              title?: string;
              durationSeconds?: number;
              viewCount?: number;
              thumbnailURL?: string;
              broadcaster?: { displayName?: string };
              videoQualities?: Array<{ quality: string; sourceURL: string }>;
              playbackAccessToken?: { signature: string; value: string };
            };
          };
        };

        const clip = gqlJson.data?.clip;
        if (!clip || !clip.videoQualities?.length || !clip.playbackAccessToken) {
          return res.status(404).json({
            ok: false,
            platform: 'twitch',
            error: 'No se encontró ese clip en Twitch.',
            candidates: [],
          });
        }

        const sortedQ = [...clip.videoQualities].sort(
          (a, b) => Number(b.quality) - Number(a.quality)
        );
        const bestQ =
          sortedQ.find((q) => Number(q.quality) <= 1080) || sortedQ[0];
        const signedMp4 = `${bestQ.sourceURL}?sig=${encodeURIComponent(
          clip.playbackAccessToken.signature
        )}&token=${encodeURIComponent(clip.playbackAccessToken.value)}`;

        return res.json({
          ok: true,
          platform: 'twitch',
          sourceTitle: clip.title || 'Clip de Twitch',
          channelName: clip.broadcaster?.displayName,
          thumbnailUrl: clip.thumbnailURL,
          candidates: [
            {
              id: clip.id || clipSlug,
              title: clip.title || 'Clip de Twitch',
              duration: Math.max(2, Number(clip.durationSeconds) || 30),
              views: clip.viewCount,
              score: 95,
              reason: 'Clip directo de Twitch',
              thumbnailUrl: clip.thumbnailURL,
              streamUrl: signedMp4,
              sourceKind: 'twitch-clip',
            },
          ],
        });
      }

      // 3. YOUTUBE
      if (
        host === 'youtube.com' ||
        host === 'm.youtube.com' ||
        host === 'youtu.be'
      ) {
        let oembedTitle = 'Video de YouTube';
        let oembedThumb: string | undefined;
        try {
          const oeResp = await fetch(
            `https://www.youtube.com/oembed?url=${encodeURIComponent(parsed.toString())}&format=json`
          );
          if (oeResp.ok) {
            const oe = (await oeResp.json()) as { title?: string; thumbnail_url?: string };
            if (oe.title) oembedTitle = oe.title;
            if (oe.thumbnail_url) oembedThumb = oe.thumbnail_url;
          }
        } catch {
          // optional
        }

        const ytDlp = await ensureYtDlp();
        const cookiePath =
          youtubeCookies && youtubeCookies.trim()
            ? path.join(os.tmpdir(), `capaclip-cookies-${crypto.randomUUID()}.txt`)
            : null;
        try {
          if (cookiePath && youtubeCookies) {
            await fs.promises.writeFile(cookiePath, youtubeCookies.trim(), 'utf8');
          }
          const args = [
            '--js-runtimes',
            'node',
            '--dump-single-json',
            '--no-playlist',
            '--no-warnings',
            ...(cookiePath ? ['--cookies', cookiePath] : []),
            parsed.toString(),
          ];
          const probe = await runExec(ytDlp, args, 35_000);
          if (probe.code !== 0 || !probe.stdout.trim()) {
            const msg = probe.stderr || 'No se pudo leer este video de YouTube.';
            const needsCookies = /sign in to confirm|not a bot|cookies/i.test(msg);
            return res.json({
              ok: false,
              platform: 'youtube',
              sourceTitle: oembedTitle,
              thumbnailUrl: oembedThumb,
              needsYouTubeCookies: needsCookies,
              candidates: [],
              error: needsCookies
                ? 'YouTube pidió verificación anti-bot en el servidor. Pega tus cookies de YouTube (formato Netscape) o usa un enlace de Kick / video MP4.'
                : msg.slice(0, 220),
            });
          }

          const info = JSON.parse(probe.stdout) as {
            id?: string;
            title?: string;
            uploader?: string;
            duration?: number;
            thumbnail?: string;
            subtitles?: Record<string, unknown>;
            heatmap?: Array<{ start_time: number; end_time: number; value: number }>;
          };

          const duration = Math.max(5, Math.round(Number(info.duration) || 30));
          const title = info.title || oembedTitle;
          const thumb = info.thumbnail || oembedThumb;
          const hasLiveChat = Boolean(info.subtitles && info.subtitles.live_chat);

          const overlapsExcluded = (start: number, end: number) =>
            excludeRanges.some((r) => Math.min(end, r.end) - Math.max(start, r.start) > 10);

          const candidates: Array<Record<string, unknown>> = [];
          if (info.heatmap && info.heatmap.length > 0 && duration > 45) {
            const sortedPeaks = [...info.heatmap]
              .sort((a, b) => b.value - a.value)
              .slice(0, 30);
            const picked: Array<{ start: number; end: number; score: number }> = [];
            for (const p of sortedPeaks) {
              const center = (p.start_time + p.end_time) / 2;
              const start = Math.max(0, Math.round(center - 16));
              const end = Math.min(duration, start + 35);
              if (overlapsExcluded(start, end)) continue;
              if (picked.some((ex) => Math.abs(ex.start - start) < 28)) continue;
              picked.push({ start, end, score: Math.round(70 + p.value * 30) });
              if (picked.length >= 6) break;
            }
            picked.forEach((p, idx) => {
              const cleanBase = sanitizeClipTopicTitle(title, 'Video de YouTube');
              candidates.push({
                id: `yt-peak-${p.start}-${p.end}`,
                title: `Pico de audiencia (${formatClockMark(p.start)}) · ${cleanBase}`,
                duration: Math.max(8, p.end - p.start),
                startTime: p.start,
                endTime: p.end,
                score: p.score,
                reason: `Zona más repetida por la audiencia en YouTube (${formatClockMark(p.start)}–${formatClockMark(p.end)})`,
                thumbnailUrl: thumb,
                streamUrl: parsed.toString(),
                sourceKind: 'youtube',
              });
            });
          }

          if (candidates.length === 0) {
            if (duration <= 90) {
              candidates.push({
                id: `yt-full-${info.id || Date.now()}`,
                title: sanitizeClipTopicTitle(title, 'Clip de YouTube'),
                duration,
                startTime: 0,
                endTime: duration,
                score: 92,
                reason: 'Video corto completo de YouTube',
                thumbnailUrl: thumb,
                streamUrl: parsed.toString(),
                sourceKind: 'youtube',
              });
            } else {
              const clipDur = 35;
              const maxStart = Math.max(10, duration - clipDur - 5);
              const slots = 8;
              const pickedStarts: number[] = [];
              const phase = ((Number(seed) || Date.now()) % 97) / 97;
              for (let i = 0; i < slots; i++) {
                const frac = (i / slots + phase * 0.14) % 0.94;
                const st = Math.max(0, Math.min(maxStart, Math.round(maxStart * (0.04 + frac * 0.9))));
                const en = Math.min(duration, st + clipDur);
                if (overlapsExcluded(st, en)) continue;
                if (pickedStarts.some((prev) => Math.abs(prev - st) < clipDur * 0.85)) continue;
                pickedStarts.push(st);
                if (pickedStarts.length >= 5) break;
              }
              if (pickedStarts.length === 0) {
                pickedStarts.push(
                  Math.round(duration * 0.12),
                  Math.round(duration * 0.45),
                  Math.round(duration * 0.78)
                );
              }
              const cleanBase = sanitizeClipTopicTitle(title, 'Video de YouTube');
              pickedStarts.forEach((st) => {
                const safeStart = Math.max(0, Math.min(duration - 15, st));
                const safeEnd = Math.min(duration, safeStart + clipDur);
                candidates.push({
                  id: `yt-seg-${safeStart}-${safeEnd}`,
                  title: `Extracto (${formatClockMark(safeStart)}) · ${cleanBase}`,
                  duration: safeEnd - safeStart,
                  startTime: safeStart,
                  endTime: safeEnd,
                  score: 82,
                  reason: `Segmento automático del video (${formatClockMark(safeStart)}–${formatClockMark(safeEnd)})`,
                  thumbnailUrl: thumb,
                  streamUrl: parsed.toString(),
                  sourceKind: 'youtube',
                });
              });
            }
          }

          return res.json({
            ok: true,
            platform: 'youtube',
            sourceTitle: title,
            channelName: info.uploader,
            thumbnailUrl: thumb,
            vodDuration: hasLiveChat && duration > 45 ? duration : undefined,
            vodChatContext:
              hasLiveChat && duration > 45
                ? { platform: 'youtube', youtubeUrl: parsed.toString() }
                : undefined,
            candidates,
          });
        } finally {
          if (cookiePath) fs.promises.unlink(cookiePath).catch(() => {});
        }
      }

      // 4. DIRECT VIDEO / HLS LINK
      const directProbe = await runExec(
        'ffprobe',
        [
          '-v',
          'quiet',
          '-print_format',
          'json',
          '-show_format',
          '-show_streams',
          parsed.toString(),
        ],
        15_000
      );
      if (directProbe.code !== 0 || !directProbe.stdout) {
        return res.status(422).json({
          ok: false,
          platform: 'direct',
          error: 'No se pudo leer este enlace de video. Verifica que sea público y directo.',
          candidates: [],
        });
      }
      const parsedProbe = JSON.parse(directProbe.stdout) as {
        format?: { duration?: string };
      };
      const dur = Math.max(3, Math.round(Number(parsedProbe.format?.duration) || 30));

      return res.json({
        ok: true,
        platform: 'direct',
        sourceTitle: path.basename(parsed.pathname) || 'Video desde enlace',
        vodStreamUrl: dur > 75 ? parsed.toString() : undefined,
        vodDuration: dur > 75 ? dur : undefined,
        candidates:
          dur <= 90
            ? [
                {
                  id: `direct-${Date.now()}`,
                  title: path.basename(parsed.pathname) || 'Clip directo',
                  duration: dur,
                  startTime: 0,
                  endTime: dur,
                  score: 90,
                  reason: 'Video directo desde URL',
                  streamUrl: parsed.toString(),
                  sourceKind: 'direct',
                },
              ]
            : [],
      });
    } catch (err: unknown) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Error al analizar el enlace.',
        candidates: [],
      });
    }
  });

  const kickClipsResponseCache = new Map<
    string,
    { expiresAt: number; payload: Record<string, unknown> }
  >();

  app.post('/api/kick/clips', async (req, res) => {
    try {
      const {
        url: rawInput,
        sort = 'date',
        time = 'month',
        cursor,
      } = (req.body || {}) as {
        url?: string;
        sort?: string;
        time?: string;
        cursor?: string;
      };

      const channelSlug = extractKickChannelSlug(String(rawInput || ''));
      if (!channelSlug) {
        return res.status(400).json({
          ok: false,
          error:
            'Pega el enlace de un canal de Kick (ej: https://kick.com/westcol) o escribe el nombre del canal.',
        });
      }

      const safeSort = sort === 'view' ? 'view' : 'date';
      const safeTime = ['day', 'week', 'month', 'all'].includes(String(time))
        ? String(time)
        : 'month';
      const cleanCursor = typeof cursor === 'string' && cursor.trim() ? cursor.trim() : '';
      const cursorParam = cleanCursor ? `&cursor=${encodeURIComponent(cleanCursor)}` : '';

      const cacheKey = `${channelSlug.toLowerCase()}:${safeSort}:${safeTime}:${cleanCursor}`;
      const cached = kickClipsResponseCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return res.json(cached.payload);
      }

      interface KickCommunityClipsResp {
        clips?: Array<{
          id?: string;
          title?: string;
          clip_url?: string;
          thumbnail_url?: string;
          duration?: number;
          views?: number;
          created_at?: string;
          started_at?: string;
          creator?: { username?: string; slug?: string };
          category?: { name?: string };
          channel?: { username?: string; slug?: string; profile_picture?: string };
        }>;
        nextCursor?: string | null;
      }

      interface KickChannelBasicResp {
        id?: number;
        slug?: string;
        user?: { username?: string; profile_pic?: string };
        livestream?: { is_live?: boolean; session_title?: string } | null;
      }

      const [channelInfo, initialClipsResp] = await Promise.all([
        !cursorParam
          ? fetchKickJson<KickChannelBasicResp>(
              `https://kick.com/api/v2/channels/${encodeURIComponent(channelSlug)}`
            )
          : Promise.resolve(null),
        fetchKickJson<KickCommunityClipsResp>(
          `https://kick.com/api/v2/channels/${encodeURIComponent(
            channelSlug
          )}/clips?sort=${safeSort}&time=${safeTime}${cursorParam}`
        ),
      ]);

      let clipsResp = initialClipsResp;
      let appliedTime = safeTime;
      if ((!clipsResp?.clips || clipsResp.clips.length === 0) && !cursorParam && safeTime !== 'all') {
        const fallbackResp = await fetchKickJson<KickCommunityClipsResp>(
          `https://kick.com/api/v2/channels/${encodeURIComponent(
            channelSlug
          )}/clips?sort=${safeSort}&time=all`
        );
        if (fallbackResp?.clips && fallbackResp.clips.length > 0) {
          clipsResp = fallbackResp;
          appliedTime = 'all';
        }
      }

      const rawClips = (clipsResp?.clips || []).filter((c) => Boolean(c?.id && c?.clip_url));
      if (!clipsResp && !channelInfo) {
        return res.status(502).json({
          ok: false,
          error: `No se pudo conectar con el canal "${channelSlug}" en Kick. Verifica el nombre o inténtalo en unos segundos.`,
        });
      }

      const mappedClips = rawClips.map((c, idx) => {
        const clipId = String(c.id || `kick-clip-${idx}`);
        const creatorName = c.creator?.username || c.creator?.slug || undefined;
        const categoryName = c.category?.name || undefined;
        const views = Number(c.views) || 0;
        const createdAtIso = normalizeKickTimestampIso(c.created_at || c.started_at);
        const reasonParts: string[] = [];
        if (creatorName) reasonParts.push(`por @${creatorName}`);
        if (views > 0) reasonParts.push(`${views.toLocaleString()} vistas`);
        if (categoryName) reasonParts.push(categoryName);

        return {
          id: clipId,
          title: sanitizeClipTopicTitle(c.title, `Clip de la comunidad #${idx + 1}`),
          duration: Math.max(2, Number(c.duration) || 30),
          views,
          score: safeSort === 'view' ? Math.max(70, 99 - idx * 2) : 95,
          reason:
            reasonParts.length > 0
              ? `Clip de la comunidad (${reasonParts.join(' · ')})`
              : 'Clip de la comunidad en Kick',
          thumbnailUrl: c.thumbnail_url,
          streamUrl: c.clip_url!,
          sourceKind: 'kick-clip' as const,
          creatorName,
          createdAtIso,
          categoryName,
          clipWebUrl: `https://kick.com/${encodeURIComponent(channelSlug)}?clip=${encodeURIComponent(
            clipId
          )}`,
        };
      });

      const responsePayload = {
        ok: true,
        channelSlug,
        channelName:
          channelInfo?.user?.username ||
          rawClips[0]?.channel?.username ||
          channelSlug,
        channelAvatar:
          channelInfo?.user?.profile_pic || rawClips[0]?.channel?.profile_picture || undefined,
        isLive: Boolean(channelInfo?.livestream?.is_live),
        liveTitle: channelInfo?.livestream?.session_title || undefined,
        sort: safeSort,
        appliedTime,
        nextCursor: clipsResp?.nextCursor || null,
        clips: mappedClips,
      };

      kickClipsResponseCache.set(cacheKey, {
        expiresAt: Date.now() + 45_000,
        payload: responsePayload,
      });
      if (kickClipsResponseCache.size > 60) {
        const oldestKey = kickClipsResponseCache.keys().next().value;
        if (oldestKey) kickClipsResponseCache.delete(oldestKey);
      }

      return res.json(responsePayload);
    } catch (err: unknown) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Error al consultar clips de Kick.',
      });
    }
  });

  function isBlockedStreamHost(hostname: string): boolean {
    const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !clean ||
      clean === 'localhost' ||
      clean.endsWith('.local') ||
      clean.endsWith('.internal') ||
      clean === 'metadata.google.internal'
    ) {
      return true;
    }
    const ipVer = net.isIP(clean);
    if (ipVer === 4) {
      const parts = clean.split('.').map(Number);
      const [a, b] = parts;
      if (
        a === 0 ||
        a === 10 ||
        a === 127 ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 100 && b >= 64 && b <= 127)
      ) {
        return true;
      }
    } else if (ipVer === 6) {
      if (
        clean === '::1' ||
        clean === '::' ||
        clean.startsWith('fe80:') ||
        clean.startsWith('fc') ||
        clean.startsWith('fd')
      ) {
        return true;
      }
    }
    return false;
  }

  app.get('/api/kick/clip-stream', async (req, res) => {
    const rawTarget = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawTarget) {
      return res.status(400).send('Falta parámetro url');
    }
    let parsedTarget: URL;
    try {
      parsedTarget = new URL(rawTarget);
    } catch {
      return res.status(400).send('URL inválida');
    }
    if (parsedTarget.protocol !== 'https:' || isBlockedStreamHost(parsedTarget.hostname)) {
      return res.status(403).send('Origen de stream no permitido');
    }

    const upstreamController = new AbortController();
    const onReqClose = () => upstreamController.abort();
    req.on('close', onReqClose);

    try {
      const forwardHeaders: Record<string, string> = {
        'User-Agent': KICK_BROWSER_UA,
        Referer: 'https://kick.com/',
        Origin: 'https://kick.com',
      };
      if (typeof req.headers.range === 'string' && req.headers.range.trim()) {
        forwardHeaders.Range = req.headers.range.trim();
      }

      const upstream = await fetch(parsedTarget.toString(), {
        headers: forwardHeaders,
        redirect: 'follow',
        signal: upstreamController.signal,
      });

      if (!upstream.ok && upstream.status !== 206) {
        return res.status(upstream.status).send('No se pudo obtener el stream remoto');
      }

      const finalUrl = upstream.url || parsedTarget.toString();
      const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
      const isPlaylist =
        contentType.includes('mpegurl') ||
        finalUrl.toLowerCase().split('?')[0].endsWith('.m3u8');

      res.setHeader('Access-Control-Allow-Origin', '*');

      if (isPlaylist) {
        const manifest = await upstream.text();
        const rewriteUri = (ref: string) => {
          try {
            const abs = new URL(ref.trim(), finalUrl);
            if (abs.protocol !== 'https:' || isBlockedStreamHost(abs.hostname)) return ref;
            return `/api/kick/clip-stream?url=${encodeURIComponent(abs.toString())}`;
          } catch {
            return ref;
          }
        };
        const rewritten = manifest
          .split(/\r?\n/)
          .map((line) => {
            const trimmed = line.trim();
            if (!trimmed) return line;
            if (trimmed.startsWith('#')) {
              return line.replace(/URI="([^"]+)"/g, (_m, uri) => `URI="${rewriteUri(uri)}"`);
            }
            return rewriteUri(trimmed);
          })
          .join('\n');

        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=60');
        return res.status(200).send(rewritten);
      }

      if (!upstream.body) {
        return res.status(502).send('Stream vacío');
      }

      res.status(upstream.status === 206 ? 206 : 200);
      if (contentType) res.setHeader('Content-Type', contentType);
      const acceptRanges = upstream.headers.get('accept-ranges') || 'bytes';
      res.setHeader('Accept-Ranges', acceptRanges);
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);
      const contentLength = upstream.headers.get('content-length');
      if (contentLength) res.setHeader('Content-Length', contentLength);
      res.setHeader('Cache-Control', 'public, max-age=120');

      const nodeStream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
      res.on('close', () => {
        nodeStream.destroy();
      });
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.end();
      });
      nodeStream.pipe(res);
    } catch (err: unknown) {
      if (!res.headersSent) {
        res
          .status(502)
          .send(err instanceof Error ? err.message : 'Error al transmitir el clip');
      }
    } finally {
      req.off('close', onReqClose);
    }
  });

  app.post('/api/scan-highlights', async (req, res) => {
    try {
      const {
        streamUrl,
        sourceKind = 'kick-vod',
        duration,
        count = 4,
        clipLength = 32,
        thumbnailUrl,
        sourceTitle,
        excludeRanges = [],
        seed,
        criteria = 'auto',
        vodChatContext,
        youtubeCookies,
      } = req.body as {
        streamUrl?: string;
        sourceKind?: string;
        duration?: number;
        count?: number;
        clipLength?: number;
        thumbnailUrl?: string;
        sourceTitle?: string;
        excludeRanges?: Array<{ start: number; end: number }>;
        seed?: number;
        criteria?: 'auto' | 'chat' | 'reactions' | 'action' | 'talk';
        vodChatContext?: {
          platform?: 'kick' | 'youtube';
          channelId?: number;
          vodStartIso?: string;
          youtubeUrl?: string;
        };
        youtubeCookies?: string;
      };

      const safeDur = Math.max(30, Number(duration) || 0);
      const clipDur = Math.max(12, Math.min(180, Number(clipLength) || 32));
      const targetCount = Math.max(1, Math.min(6, Number(count) || 4));

      // YouTube Live Chat Replay path (when YouTube VOD has archived live_chat)
      if (vodChatContext?.platform === 'youtube' && vodChatContext.youtubeUrl && safeDur >= 30) {
        let cookiePath: string | null = null;
        try {
          if (youtubeCookies && youtubeCookies.trim()) {
            cookiePath = path.join(os.tmpdir(), `capaclip-ytc-${crypto.randomUUID()}.txt`);
            await fs.promises.writeFile(cookiePath, youtubeCookies.trim(), 'utf8');
          }
          const ytPeaks = await scanYouTubeLiveChatPeaks({
            youtubeUrl: vodChatContext.youtubeUrl,
            durationSec: safeDur,
            clipDur,
            excludeRanges,
            cookiePath,
          });
          const cleanContext = sanitizeClipTopicTitle(sourceTitle, '');
          const ytCandidates = ytPeaks.slice(0, targetCount).map((p, idx) => {
            const endSec = Math.min(safeDur, p.clipStartSec + clipDur);
            const reactionWords = p.topReactions.length
              ? ` · "${p.topReactions.join('", "')}"`
              : '';
            const rateLabel = `${p.msgsPerSec} msgs/s`;
            const title = cleanContext
              ? `Chat en llamas (${formatClockMark(p.clipStartSec)}) · ${cleanContext}`
              : `Chat en llamas (${formatClockMark(p.clipStartSec)})`;
            return {
              id: `yt-chat-${p.clipStartSec}-${clipDur}-${idx}`,
              title: sanitizeClipTopicTitle(title, `Chat en llamas (${formatClockMark(p.clipStartSec)})`),
              duration: Math.max(10, endSec - p.clipStartSec),
              startTime: p.clipStartSec,
              endTime: endSec,
              score: Math.max(75, Math.min(99, p.hypeScore)),
              reason: `Chat en llamas (${formatClockMark(p.clipStartSec)}–${formatClockMark(endSec)}): ${rateLabel}${reactionWords}`,
              thumbnailUrl,
              streamUrl: vodChatContext.youtubeUrl!,
              sourceKind: 'youtube',
            };
          });
          return res.json({ ok: true, candidates: ytCandidates });
        } finally {
          if (cookiePath) fs.promises.unlink(cookiePath).catch(() => {});
        }
      }

      if (!streamUrl || !duration || duration < 15) {
        return res.status(400).json({ error: 'Se requiere streamUrl y duración válida del VOD.' });
      }

      const isExcluded = (st: number) =>
        excludeRanges.some(
          (r) =>
            Math.min(st + clipDur, r.end) - Math.max(st, r.start) >
            Math.min(10, clipDur * 0.35)
        );

      // Scan Kick VOD chat history in parallel when available (boosts 'auto' and leads 'chat')
      const chatPeaksPromise =
        vodChatContext?.platform === 'kick' &&
        vodChatContext.channelId &&
        vodChatContext.vodStartIso &&
        (criteria === 'chat' || criteria === 'auto' || criteria === 'reactions')
          ? scanKickChatPeaks({
              channelId: vodChatContext.channelId,
              vodStartIso: vodChatContext.vodStartIso,
              durationSec: safeDur,
              clipDur,
              excludeRanges,
              seed,
            }).catch(() => [] as ChatPeakWindow[])
          : Promise.resolve([] as ChatPeakWindow[]);

      const [lowUrl, chatPeaks] = await Promise.all([
        streamUrl.includes('.m3u8') ? pickHlsVariant(streamUrl, 'lowest') : Promise.resolve(streamUrl),
        chatPeaksPromise,
      ]);

      const usableSpan = Math.max(20, safeDur - clipDur - 20);
      const jitterSeed = Number(seed) || Math.floor(Math.random() * 10000);
      const isLongHls = safeDur > 14_400 && lowUrl.includes('.m3u8');
      const desiredSamples = isLongHls
        ? 8
        : Math.min(12, Math.max(6, Math.floor(usableSpan / 35)));

      // Seed candidate timestamps with the strongest chat explosions FIRST, plus evenly spread AV samples
      const candidateEntries: Array<{ start: number; chatPeak?: ChatPeakWindow }> = [];
      const maxChatSeeds = criteria === 'chat' ? Math.min(6, targetCount + 2) : 5;
      for (const cp of chatPeaks.slice(0, maxChatSeeds)) {
        if (isExcluded(cp.clipStartSec)) continue;
        if (candidateEntries.some((e) => Math.abs(e.start - cp.clipStartSec) < clipDur * 0.75)) continue;
        candidateEntries.push({ start: cp.clipStartSec, chatPeak: cp });
      }

      const avFallbackTarget =
        criteria === 'chat' && candidateEntries.length >= Math.max(2, targetCount)
          ? 0
          : Math.max(0, desiredSamples - candidateEntries.length);
      let addedAv = 0;
      for (let i = 0; i < desiredSamples * 2 && addedAv < avFallbackTarget; i++) {
        const baseFrac = i / (desiredSamples * 2);
        const jitter = (((jitterSeed * 37 + i * 19) % 100) / 100 - 0.5) * (1 / desiredSamples);
        const frac = Math.max(0.01, Math.min(0.98, baseFrac + jitter));
        const st = Math.round(10 + frac * usableSpan);
        if (!isExcluded(st) && !candidateEntries.some((p) => Math.abs(p.start - st) < clipDur * 0.8)) {
          const matchingChat = chatPeaks.find((cp) => Math.abs(cp.clipStartSec - st) < 22);
          candidateEntries.push({ start: st, chatPeak: matchingChat });
          addedAv++;
        }
      }

      if (candidateEntries.length === 0) {
        for (let i = 0; i < Math.min(6, desiredSamples); i++) {
          const frac = (i + 0.5) / Math.min(6, desiredSamples);
          candidateEntries.push({ start: Math.round(10 + frac * usableSpan) });
        }
      }

      interface ScoredMoment {
        start: number;
        score: number;
        meanDb: number;
        maxDb: number;
        spikeDb: number;
        speechRatio: number;
        sceneCount: number;
        chatPeak?: ChatPeakWindow;
      }

      const results: ScoredMoment[] = [];
      const concurrency = 6;
      const probeWin = isLongHls || criteria === 'chat' ? 14 : 20;
      for (let i = 0; i < candidateEntries.length; i += concurrency) {
        const batch = candidateEntries.slice(i, i + concurrency);
        const batchOut = await Promise.all(
          batch.map(async (entry) => {
            const st = entry.start;
            const sig = await analyzeClipSignals(lowUrl, st, probeWin, true);
            const preBuffer = Math.min(10, Math.round(clipDur * 0.3));
            // Keep chat-aligned start close to the pre-explosion lead-in when chat peak is strong
            const centeredStart = entry.chatPeak
              ? entry.chatPeak.clipStartSec
              : Math.max(0, Math.min(safeDur - clipDur, st + sig.peakOffset - preBuffer));
            const finalStart = isExcluded(centeredStart) ? st : centeredStart;
            const chatScore = entry.chatPeak?.hypeScore || 0;

            let rawScore = 0;
            if (criteria === 'chat') {
              rawScore =
                chatScore * 1.35 +
                sig.spikeDb * 1.1 +
                sig.speechRatio * 14 +
                Math.min(8, sig.sceneCount) * 1.5;
            } else if (criteria === 'reactions') {
              rawScore =
                sig.spikeDb * 2.4 +
                (sig.maxDb + 26) * 1.3 +
                sig.speechRatio * 18 +
                Math.min(8, sig.sceneCount) * 1.4 +
                chatScore * 0.45;
            } else if (criteria === 'action') {
              rawScore =
                Math.min(12, sig.sceneCount) * 6.0 +
                (sig.meanDb + 42) * 0.9 +
                sig.spikeDb * 1.1 +
                sig.speechRatio * 12 +
                chatScore * 0.25;
            } else if (criteria === 'talk') {
              const speechBandBonus = sig.meanDb >= -32 && sig.meanDb <= -10 ? 22 : 6;
              rawScore =
                sig.speechRatio * 48 +
                speechBandBonus +
                Math.min(16, sig.spikeDb) * 0.9 +
                Math.min(6, sig.sceneCount) * 1.2 +
                chatScore * 0.25;
            } else {
              // Balanced 'auto': voice presence + reaction spikes + visual activity + chat hype
              rawScore =
                sig.speechRatio * 22 +
                sig.spikeDb * 1.5 +
                (sig.maxDb + 26) * 0.9 +
                Math.min(10, sig.sceneCount) * 2.4 +
                chatScore * 0.75;
            }

            // Penalize near-silence (AFK/BRB) or completely static screens
            if (sig.meanDb < -44 || sig.speechRatio < 0.18) {
              rawScore -= 35;
            }
            if (sig.sceneCount === 0 && sig.spikeDb < 3.5 && chatScore < 35) {
              rawScore -= 18;
            }

            const score = Math.max(35, Math.min(99, Math.round(rawScore)));
            return {
              start: finalStart,
              score,
              meanDb: sig.meanDb,
              maxDb: sig.maxDb,
              spikeDb: sig.spikeDb,
              speechRatio: sig.speechRatio,
              sceneCount: sig.sceneCount,
              chatPeak: entry.chatPeak,
            };
          })
        );
        results.push(...batchOut);
      }

      results.sort((a, b) => b.score - a.score);
      const picked: ScoredMoment[] = [];
      for (const item of results) {
        if (picked.some((p) => Math.abs(p.start - item.start) < clipDur)) continue;
        picked.push(item);
        if (picked.length >= targetCount) break;
      }

      const cleanContext = sanitizeClipTopicTitle(sourceTitle, '');
      const candidates = picked.map((p, idx) => {
        const endSec = Math.min(safeDur, p.start + clipDur);
        const speechPct = Math.round(p.speechRatio * 100);
        const hasHotChat = Boolean(p.chatPeak && (p.chatPeak.msgsPerSec >= 3 || p.chatPeak.hypeScore >= 40));
        const isHighReaction = p.spikeDb >= 14 || p.maxDb >= -8;
        const isHighAction = p.sceneCount >= 4;
        const isTalkMoment = speechPct >= 70 && p.spikeDb < 14;

        let kindLabel = 'Momento destacado';
        if (criteria === 'chat' || (hasHotChat && (p.chatPeak?.hypeScore || 0) >= 55)) {
          kindLabel = 'Chat en llamas';
        } else if (criteria === 'reactions' || (criteria === 'auto' && isHighReaction)) {
          kindLabel = 'Reacción intensa';
        } else if (criteria === 'action' || (criteria === 'auto' && isHighAction)) {
          kindLabel = 'Acción y ritmo visual';
        } else if (criteria === 'talk' || isTalkMoment) {
          kindLabel = 'Charla / comentario clave';
        }

        const timeLabel = `${formatClockMark(p.start)}–${formatClockMark(endSec)}`;
        const details: string[] = [];
        if (hasHotChat && p.chatPeak) {
          const words = p.chatPeak.topReactions.length
            ? ` (${p.chatPeak.topReactions.join(', ')})`
            : '';
          details.push(`chat ${p.chatPeak.msgsPerSec} msgs/s${words}`);
        }
        if (p.spikeDb >= 6) details.push(`pico +${Math.round(p.spikeDb)} dB`);
        details.push(`${speechPct}% voz/audio activo`);
        if (p.sceneCount > 0) details.push(`${p.sceneCount} cambios visuales`);

        const title = cleanContext
          ? `${kindLabel} (${formatClockMark(p.start)}) · ${cleanContext}`
          : `${kindLabel} (${formatClockMark(p.start)})`;

        return {
          id: `vod-hl-${p.start}-${clipDur}-${idx}`,
          title: sanitizeClipTopicTitle(title, `${kindLabel} (${formatClockMark(p.start)})`),
          duration: clipDur,
          startTime: p.start,
          endTime: endSec,
          score: p.score,
          reason: `${kindLabel} (${timeLabel}): ${details.join(' · ')}`,
          thumbnailUrl,
          streamUrl,
          sourceKind: sourceKind === 'direct' ? 'direct' : 'kick-vod',
        };
      });

      return res.json({ ok: true, candidates });
    } catch (err: unknown) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Error al escanear momentos del VOD.',
      });
    }
  });

  const MEDIA_CACHE_DIR = path.join(process.cwd(), '.capaclip-media');
  fs.mkdirSync(MEDIA_CACHE_DIR, { recursive: true });
  const WATERMARKS_DIR = path.join(MEDIA_CACHE_DIR, 'watermarks');
  fs.mkdirSync(WATERMARKS_DIR, { recursive: true });

  const pendingChunks = new Map<string, { path: string; createdAt: number }>();
  const extractedClipCache = new Map<string, { path: string; createdAt: number }>();
  const candidateExtractCache = new Map<
    string,
    {
      serverClipId: string;
      sizeBytes: number;
      duration: number;
      width: number;
      height: number;
    }
  >();
  const inFlightCandidateExtracts = new Map<
    string,
    Promise<{
      serverClipId: string;
      sizeBytes: number;
      duration: number;
      width: number;
      height: number;
    }>
  >();

  const buildCandidateCacheKey = (
    sourceKind: string | undefined,
    streamUrl: string,
    startTime: number | undefined,
    duration: number
  ) => {
    const startPart =
      typeof startTime === 'number' && Number.isFinite(startTime) && startTime > 0
        ? startTime.toFixed(1)
        : 'full';
    return `${sourceKind || 'auto'}::${streamUrl}::${startPart}::${Math.round(duration)}`;
  };

  const resolveWatermarkPath = (rawId: string): string | null => {
    const cleanId = String(rawId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
    if (!cleanId) return null;
    for (const ext of ['png', 'webp', 'jpg', 'jpeg']) {
      const p = path.join(WATERMARKS_DIR, `wm-${cleanId}.${ext}`);
      if (fs.existsSync(p) && fs.statSync(p).size > 0) return p;
    }
    return null;
  };

  app.post('/api/watermarks/save', async (req, res) => {
    try {
      const { id, imageDataUrl } = (req.body || {}) as {
        id?: string;
        imageDataUrl?: string;
      };
      const cleanId = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
      if (!cleanId) {
        return res.status(400).json({ ok: false, error: 'ID de marca de agua inválido.' });
      }
      const rawUrl = String(imageDataUrl || '').replace(/\s+/g, '');
      const m = rawUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i);
      if (!m) {
        return res.status(400).json({ ok: false, error: 'Formato de imagen de marca de agua no válido.' });
      }
      const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
      const buf = Buffer.from(m[2], 'base64');
      if (buf.length === 0 || buf.length > 4 * 1024 * 1024) {
        return res.status(400).json({ ok: false, error: 'Tamaño de imagen fuera de rango.' });
      }
      for (const oldExt of ['png', 'webp', 'jpg', 'jpeg']) {
        const oldPath = path.join(WATERMARKS_DIR, `wm-${cleanId}.${oldExt}`);
        if (oldExt !== ext && fs.existsSync(oldPath)) {
          await fs.promises.unlink(oldPath).catch(() => {});
        }
      }
      const outFile = path.join(WATERMARKS_DIR, `wm-${cleanId}.${ext}`);
      await fs.promises.writeFile(outFile, buf);
      return res.json({ ok: true, serverWatermarkId: cleanId });
    } catch (err: unknown) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo guardar la marca de agua.',
      });
    }
  });

  app.post('/api/watermarks/check', (req, res) => {
    try {
      const { ids } = (req.body || {}) as { ids?: string[] };
      const missing: string[] = [];
      if (Array.isArray(ids)) {
        for (const rawId of ids.slice(0, 64)) {
          const cleanId = String(rawId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
          if (!cleanId) continue;
          if (!resolveWatermarkPath(cleanId)) {
            missing.push(cleanId);
          }
        }
      }
      return res.json({ ok: true, missing });
    } catch {
      return res.json({ ok: true, missing: [] });
    }
  });

  app.post('/api/watermarks/delete', async (req, res) => {
    try {
      const { id } = (req.body || {}) as { id?: string };
      const cleanId = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
      if (cleanId) {
        for (const ext of ['png', 'webp', 'jpg', 'jpeg']) {
          const p = path.join(WATERMARKS_DIR, `wm-${cleanId}.${ext}`);
          if (fs.existsSync(p)) {
            await fs.promises.unlink(p).catch(() => {});
          }
        }
      }
      return res.json({ ok: true });
    } catch {
      return res.json({ ok: false });
    }
  });

  const pendingRenderSpecs = new Map<string, { spec: unknown; createdAt: number }>();
  const prunePendingRenderSpecs = () => {
    const cutoff = Date.now() - 15 * 60_000;
    for (const [k, entry] of pendingRenderSpecs.entries()) {
      if (entry.createdAt < cutoff) pendingRenderSpecs.delete(k);
    }
  };

  app.post('/api/render-spec', (req, res) => {
    try {
      prunePendingRenderSpecs();
      const body = (req.body || {}) as { spec?: unknown };
      const spec = body?.spec;
      if (!spec || typeof spec !== 'object' || !Array.isArray((spec as { layers?: unknown }).layers)) {
        return res.status(400).json({ ok: false, error: 'Configuración de renderizado inválida.' });
      }
      const specId = crypto.randomUUID();
      pendingRenderSpecs.set(specId, { spec, createdAt: Date.now() });
      return res.json({ ok: true, specId });
    } catch (err: unknown) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo preparar la configuración de render.',
      });
    }
  });

  const getClipCandidateDiskPaths = (clipId: string): string[] => {
    const fileName = clipId.startsWith('ren-')
      ? `capaclip-ren-out-${clipId.slice(4)}.mp4`
      : `capaclip-ext-${clipId}.mp4`;
    return [
      path.join(MEDIA_CACHE_DIR, fileName),
      path.join(os.tmpdir(), fileName),
    ];
  };

  const resolveCachedClipPath = (rawClipId: string): string | null => {
    const clipId = String(rawClipId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!clipId) return null;
    const entry = extractedClipCache.get(clipId);
    if (entry && fs.existsSync(entry.path) && fs.statSync(entry.path).size > 0) {
      entry.createdAt = Date.now();
      return entry.path;
    }
    for (const diskPath of getClipCandidateDiskPaths(clipId)) {
      if (fs.existsSync(diskPath) && fs.statSync(diskPath).size > 0) {
        extractedClipCache.set(clipId, { path: diskPath, createdAt: Date.now() });
        return diskPath;
      }
    }
    return null;
  };

  const pruneExtractedClipCache = () => {
    // Only drop broken/missing cache entries; keep valid clips until the user explicitly deletes them.
    for (const [id, entry] of extractedClipCache.entries()) {
      if (!fs.existsSync(entry.path)) {
        extractedClipCache.delete(id);
      }
    }
  };

  const probeVideoSummary = async (
    filePath: string
  ): Promise<{ width: number; height: number; duration: number; hasAudio: boolean }> => {
    let width = 1280;
    let height = 720;
    let duration = 30;
    let hasAudio = false;
    const probe = await runExec('ffprobe', [
      '-v',
      'quiet',
      '-print_format',
      'json',
      '-show_streams',
      '-show_format',
      filePath,
    ]);
    if (probe.code === 0 && probe.stdout) {
      try {
        const parsed = JSON.parse(probe.stdout) as {
          streams?: Array<{
            codec_type?: string;
            width?: number;
            height?: number;
            duration?: string;
            tags?: { rotate?: string };
            side_data_list?: Array<{ rotation?: number }>;
          }>;
          format?: { duration?: string };
        };
        const vStream = (parsed.streams || []).find((s) => s.codec_type === 'video');
        if (vStream?.width && vStream?.height) {
          width = vStream.width;
          height = vStream.height;
          const tagRot = Number(vStream.tags?.rotate || 0);
          const sideRot = Number(
            vStream.side_data_list?.find((sd) => typeof sd.rotation === 'number')?.rotation || 0
          );
          const rot = Math.abs(tagRot || sideRot) % 360;
          if (rot === 90 || rot === 270) {
            [width, height] = [height, width];
          }
        }
        hasAudio = (parsed.streams || []).some((s) => s.codec_type === 'audio');
        const rawDur = Number(parsed.format?.duration || vStream?.duration || 0);
        if (Number.isFinite(rawDur) && rawDur > 0) {
          duration = Number(rawDur.toFixed(2));
        }
      } catch {
        // use defaults
      }
    }
    return { width, height, duration, hasAudio };
  };

  const runExecBuffer = (
    bin: string,
    args: string[],
    timeoutMs = 20_000
  ): Promise<{ code: number; buffer: Buffer }> =>
    new Promise((resolve) => {
      const proc = spawn(bin, args);
      const chunks: Buffer[] = [];
      let total = 0;
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            proc.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve({ code: 124, buffer: Buffer.alloc(0) });
        }
      }, timeoutMs);
      proc.stdout.on('data', (d: Buffer) => {
        if (total < 16_000_000) {
          chunks.push(d);
          total += d.length;
        }
      });
      proc.on('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ code: 1, buffer: Buffer.alloc(0) });
      });
      proc.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ code: code ?? 1, buffer: Buffer.concat(chunks) });
      });
    });

  app.post('/api/extract-clip', async (req, res) => {
    const jobId = crypto.randomUUID();
    const outPath = path.join(MEDIA_CACHE_DIR, `capaclip-ext-${jobId}.mp4`);
    const tmpRawPath = path.join(os.tmpdir(), `capaclip-ext-raw-${jobId}.mp4`);
    let cookiePath: string | null = null;
    let keepOutPathInCache = false;

    const cleanup = () => {
      if (!keepOutPathInCache) {
        fs.promises.unlink(outPath).catch(() => {});
      }
      fs.promises.unlink(tmpRawPath).catch(() => {});
      if (cookiePath) fs.promises.unlink(cookiePath).catch(() => {});
    };

    try {
      if (!ffmpegAvailable) {
        return res.status(503).json({
          error: 'FFmpeg no está instalado o no está en PATH. Instálalo, reinicia la terminal y vuelve a ejecutar npm run dev.',
        });
      }

      const body = req.body as {
        candidate?: {
          streamUrl?: string;
          sourceKind?: string;
          startTime?: number;
          duration?: number;
        };
        streamUrl?: string;
        sourceKind?: string;
        startTime?: number;
        duration?: number;
        youtubeCookies?: string;
        returnMeta?: boolean;
      };
      const streamUrl = body.streamUrl ?? body.candidate?.streamUrl;
      const sourceKind = body.sourceKind ?? body.candidate?.sourceKind;
      const startTime = body.startTime ?? body.candidate?.startTime;
      const duration = body.duration ?? body.candidate?.duration;
      const youtubeCookies = body.youtubeCookies;
      const returnMeta = Boolean(body.returnMeta);

      if (!streamUrl) {
        return res.status(400).json({ error: 'Falta streamUrl para descargar el clip.' });
      }

      const clipDur = Math.max(3, Math.min(300, Number(duration) || 40));
      const hasStart = typeof startTime === 'number' && startTime > 0;
      const cacheKey =
        returnMeta && !youtubeCookies?.trim()
          ? buildCandidateCacheKey(sourceKind, streamUrl, startTime, clipDur)
          : null;

      if (cacheKey) {
        const cached = candidateExtractCache.get(cacheKey);
        if (cached && resolveCachedClipPath(cached.serverClipId)) {
          return res.json({
            ok: true,
            cached: true,
            serverClipId: cached.serverClipId,
            sizeBytes: cached.sizeBytes,
            duration: cached.duration,
            width: cached.width,
            height: cached.height,
            mediaUrl: `/api/media/${cached.serverClipId}`,
          });
        }
        const pendingExtract = inFlightCandidateExtracts.get(cacheKey);
        if (pendingExtract) {
          const resolvedMeta = await pendingExtract;
          return res.json({
            ok: true,
            cached: true,
            serverClipId: resolvedMeta.serverClipId,
            sizeBytes: resolvedMeta.sizeBytes,
            duration: resolvedMeta.duration,
            width: resolvedMeta.width,
            height: resolvedMeta.height,
            mediaUrl: `/api/media/${resolvedMeta.serverClipId}`,
          });
        }
      }

      interface CandidateExtractMeta {
        serverClipId: string;
        sizeBytes: number;
        duration: number;
        width: number;
        height: number;
      }
      const inFlightDeferred: {
        settled: boolean;
        resolve?: (val: CandidateExtractMeta) => void;
        reject?: (err: Error) => void;
      } = { settled: false };
      if (cacheKey) {
        const p = new Promise<CandidateExtractMeta>((resolve, reject) => {
          inFlightDeferred.resolve = resolve;
          inFlightDeferred.reject = reject;
        });
        inFlightCandidateExtracts.set(cacheKey, p);
      }

      try {
        if (sourceKind === 'youtube') {
        const ytDlp = await ensureYtDlp();
        if (youtubeCookies && youtubeCookies.trim()) {
          cookiePath = path.join(os.tmpdir(), `capaclip-cookies-${jobId}.txt`);
          await fs.promises.writeFile(cookiePath, youtubeCookies.trim(), 'utf8');
        }
        const endSec = (hasStart ? startTime! : 0) + clipDur;
        const args = [
          '--js-runtimes',
          'node',
          '--no-playlist',
          '-f',
          'bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[height<=1080][ext=mp4]/b[height<=1080]',
          '--merge-output-format',
          'mp4',
          ...(hasStart || clipDur < 240
            ? ['--download-sections', `*${Math.max(0, startTime || 0)}-${endSec}`]
            : []),
          ...(cookiePath ? ['--cookies', cookiePath] : []),
          '-o',
          tmpRawPath,
          streamUrl,
        ];
        const dl = await runExec(ytDlp, args, 240_000);
        if (dl.code !== 0 || !fs.existsSync(tmpRawPath)) {
          cleanup();
          return res.status(422).json({
            error: 'No se pudo descargar el fragmento de YouTube.',
          });
        }
        const remux = await runExec('ffmpeg', [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-i',
          tmpRawPath,
          '-c',
          'copy',
          '-movflags',
          '+faststart',
          outPath,
        ]);
        if (remux.code !== 0 || !fs.existsSync(outPath)) {
          await fs.promises.rename(tmpRawPath, outPath);
        }
      } else {
        const targetUrl = streamUrl.includes('.m3u8')
          ? await pickHlsVariant(streamUrl, 'best1080')
          : streamUrl;

        const seekArgs = hasStart ? ['-ss', String(startTime)] : [];
        const isHlsOrTs = targetUrl.includes('.m3u8') || targetUrl.includes('.ts');
        const isRemoteHttp = /^https?:\/\//i.test(targetUrl);
        const ffmpegHttpArgs = isRemoteHttp
          ? [
              '-user_agent',
              KICK_BROWSER_UA,
              '-headers',
              'Referer: https://kick.com/\r\nOrigin: https://kick.com\r\n',
              '-rw_timeout',
              '15000000',
            ]
          : [];

        const tryCopy = async (inputSource: string, withAdtsBsf: boolean, withHttpOpts: boolean) => {
          const resCopy = await runExec(
            'ffmpeg',
            [
              '-hide_banner',
              '-loglevel',
              'error',
              '-y',
              ...(withHttpOpts ? ffmpegHttpArgs : []),
              ...seekArgs,
              '-i',
              inputSource,
              '-t',
              String(clipDur),
              '-map',
              '0:V:0',
              '-map',
              '0:a:0?',
              '-c:v',
              'copy',
              '-c:a',
              'copy',
              ...(withAdtsBsf ? ['-bsf:a', 'aac_adtstoasc'] : []),
              '-movflags',
              '+faststart',
              outPath,
            ],
            180_000
          );
          return (
            resCopy.code === 0 &&
            fs.existsSync(outPath) &&
            fs.statSync(outPath).size > 2048
          );
        };

        const tryTranscode = async (inputSource: string, withHttpOpts: boolean) => {
          const transcode = await runExec(
            'ffmpeg',
            [
              '-hide_banner',
              '-loglevel',
              'error',
              '-y',
              '-fflags',
              '+genpts',
              '-err_detect',
              'ignore_err',
              ...(withHttpOpts ? ffmpegHttpArgs : []),
              ...seekArgs,
              '-i',
              inputSource,
              '-t',
              String(clipDur),
              '-map',
              '0:V:0',
              '-map',
              '0:a:0?',
              '-vf',
              "scale='min(1920,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1,format=yuv420p",
              '-c:v',
              'libx264',
              '-preset',
              clipDur > 90 ? 'ultrafast' : 'superfast',
              '-threads',
              '2',
              '-crf',
              '22',
              '-maxrate',
              '5000k',
              '-bufsize',
              '10000k',
              '-c:a',
              'aac',
              '-b:a',
              '160k',
              '-ar',
              '44100',
              '-ac',
              '2',
              '-movflags',
              '+faststart',
              outPath,
            ],
            300_000
          );
          return (
            transcode.code === 0 &&
            fs.existsSync(outPath) &&
            fs.statSync(outPath).size > 2048
          );
        };

        let ok = await tryCopy(targetUrl, isHlsOrTs, isRemoteHttp);
        if (!ok && isHlsOrTs) {
          ok = await tryCopy(targetUrl, false, isRemoteHttp);
        }
        if (!ok) {
          ok = await tryTranscode(targetUrl, isRemoteHttp);
        }

        // Fallback via curl / yt-dlp if remote CDN rejects ffmpeg HTTP TLS fingerprint
        if (!ok && isRemoteHttp) {
          if (!isHlsOrTs) {
            const c = await runExec(
              'curl',
              [
                '-sL',
                '--max-time',
                '90',
                '-A',
                KICK_BROWSER_UA,
                '-H',
                'Referer: https://kick.com/',
                '-o',
                tmpRawPath,
                targetUrl,
              ],
              95_000
            );
            if (c.code === 0 && fs.existsSync(tmpRawPath) && fs.statSync(tmpRawPath).size > 2048) {
              ok =
                (await tryCopy(tmpRawPath, false, false)) ||
                (await tryTranscode(tmpRawPath, false));
            }
          }
          if (!ok) {
            try {
              const ytDlp = await ensureYtDlp();
              const secStart = hasStart && startTime !== undefined ? Math.max(0, startTime) : 0;
              const sectionArgs =
                hasStart || clipDur <= 300
                  ? [
                      '--download-sections',
                      `*${secStart}-${Math.max(1, secStart + clipDur)}`,
                    ]
                  : [];
              const dl = await runExec(
                ytDlp,
                [
                  '--no-playlist',
                  '--add-header',
                  'Referer:https://kick.com/',
                  ...sectionArgs,
                  '--merge-output-format',
                  'mp4',
                  '-o',
                  tmpRawPath,
                  streamUrl,
                ],
                120_000
              );
              if (dl.code === 0 && fs.existsSync(tmpRawPath) && fs.statSync(tmpRawPath).size > 2048) {
                ok =
                  (await tryCopy(tmpRawPath, false, false)) ||
                  (await tryTranscode(tmpRawPath, false));
              }
            } catch {
              // ignore fallback errors
            }
          }
        }

        if (!ok) {
          cleanup();
          return res.status(422).json({
            error: 'No se pudo extraer y convertir este clip desde el enlace.',
          });
        }
      }

      const stat = await fs.promises.stat(outPath);
      keepOutPathInCache = true;
      pruneExtractedClipCache();
      extractedClipCache.set(jobId, { path: outPath, createdAt: Date.now() });

        if (returnMeta) {
          const meta = await probeVideoSummary(outPath);
          const payload = {
            serverClipId: jobId,
            sizeBytes: stat.size,
            duration: meta.duration,
            width: meta.width,
            height: meta.height,
          };
          if (cacheKey) {
            candidateExtractCache.set(cacheKey, payload);
            inFlightDeferred.settled = true;
            inFlightDeferred.resolve?.(payload);
            inFlightCandidateExtracts.delete(cacheKey);
          }
          return res.json({
            ok: true,
            ...payload,
            mediaUrl: `/api/media/${jobId}`,
          });
        }

        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Content-Length', String(stat.size));
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Server-Clip-Id', jobId);
        res.setHeader('Access-Control-Expose-Headers', 'X-Server-Clip-Id');

        const rs = fs.createReadStream(outPath);
        rs.on('error', () => cleanup());
        res.on('close', () => cleanup());
        res.on('finish', () => cleanup());
        rs.pipe(res);
      } catch (innerErr: unknown) {
        if (cacheKey && !inFlightDeferred.settled) {
          inFlightDeferred.settled = true;
          inFlightDeferred.reject?.(
            innerErr instanceof Error ? innerErr : new Error('Error al extraer el clip.')
          );
          inFlightCandidateExtracts.delete(cacheKey);
        }
        throw innerErr;
      } finally {
        if (cacheKey && !inFlightDeferred.settled) {
          inFlightDeferred.settled = true;
          inFlightDeferred.reject?.(new Error('No se pudo extraer este clip.'));
          inFlightCandidateExtracts.delete(cacheKey);
        }
      }
    } catch (err: unknown) {
      keepOutPathInCache = false;
      cleanup();
      if (!res.headersSent) {
        return res.status(500).json({
          error: err instanceof Error ? err.message : 'Error al extraer el clip.',
        });
      }
    }
  });

  app.post('/api/render-clip', async (req, res) => {
    const jobId = crypto.randomUUID();
    const uploadedInPath = path.join(os.tmpdir(), `capaclip-ren-in-${jobId}.mp4`);
    const outPath = path.join(MEDIA_CACHE_DIR, `capaclip-ren-out-${jobId}.mp4`);
    const assPath = path.join(os.tmpdir(), `capaclip-ren-sub-${jobId}.ass`);
    let chunkInPath: string | null = null;

    const cleanup = () => {
      fs.promises.unlink(uploadedInPath).catch(() => {});
      if (chunkInPath) fs.promises.unlink(chunkInPath).catch(() => {});
      fs.promises.unlink(outPath).catch(() => {});
      fs.promises.unlink(assPath).catch(() => {});
    };

    try {
      interface RenderLayerSpec {
        kind: string;
        x: number;
        y: number;
        width: number;
        height: number;
        cropZoom?: number;
        cropX?: number;
        cropY?: number;
        borderWidth?: number;
        borderColor?: string;
        opacity?: number;
        visible?: boolean;
        subtitleCues?: Array<{ start: number; end: number; text: string }>;
        serverWatermarkId?: string;
      }
      interface RenderSpec {
        orientation: 'vertical' | 'horizontal';
        resolution?: '1080p' | '4k';
        layers: RenderLayerSpec[];
      }

      let spec: RenderSpec | null = null;
      const specIdHeader = req.headers['x-render-spec-id'];
      const specHeader = req.headers['x-render-spec'];
      if (typeof specIdHeader === 'string' && specIdHeader.trim()) {
        const entry = pendingRenderSpecs.get(specIdHeader.trim());
        if (entry) {
          pendingRenderSpecs.delete(specIdHeader.trim());
          spec = entry.spec as RenderSpec;
        } else {
          cleanup();
          return res.status(400).json({
            error: 'La configuración temporal de renderizado expiró; reintenta.',
          });
        }
      } else if (typeof specHeader === 'string' && specHeader.trim()) {
        spec = JSON.parse(
          Buffer.from(specHeader, 'base64').toString('utf8')
        ) as RenderSpec;
      }

      if (!spec || !Array.isArray(spec.layers)) {
        cleanup();
        return res.status(400).json({ error: 'Falta configuración de renderizado válida.' });
      }

      const serverClipId = String(req.headers['x-server-clip-id'] || '').replace(/[^a-zA-Z0-9_-]/g, '');
      const uploadId = String(req.headers['x-upload-id'] || '').replace(/[^a-zA-Z0-9_-]/g, '');

      let inPath = uploadedInPath;
      if (serverClipId) {
        const cachedPath = resolveCachedClipPath(serverClipId);
        if (cachedPath) {
          inPath = cachedPath;
        } else {
          cleanup();
          return res.status(404).json({
            code: 'CLIP_CACHE_EXPIRED',
            error: 'El clip temporal en caché expiró; reintentando envío.',
          });
        }
      } else if (uploadId) {
        const chunkEntry = pendingChunks.get(uploadId);
        if (chunkEntry) {
          pendingChunks.delete(uploadId);
          chunkInPath = chunkEntry.path;
          inPath = chunkEntry.path;
        } else {
          cleanup();
          return res.status(400).json({ error: 'No se encontraron los fragmentos subidos del clip.' });
        }
      } else {
        const MAX_BYTES = 600 * 1024 * 1024;
        await new Promise<void>((resolve, reject) => {
          let received = 0;
          let settled = false;
          const ws = fs.createWriteStream(uploadedInPath);
          const fail = (err: Error) => {
            if (settled) return;
            settled = true;
            ws.destroy();
            reject(err);
          };
          req.on('data', (chunk: Buffer) => {
            received += chunk.length;
            if (received > MAX_BYTES) {
              req.destroy();
              fail(new Error('El clip excede el tamaño máximo de renderizado.'));
            }
          });
          req.on('aborted', () => fail(new Error('Renderizado cancelado.')));
          req.on('error', fail);
          ws.on('error', fail);
          ws.on('finish', () => {
            if (!settled) {
              settled = true;
              resolve();
            }
          });
          req.pipe(ws);
        });
      }

      if (!fs.existsSync(inPath) || fs.statSync(inPath).size === 0) {
        cleanup();
        return res.status(400).json({ error: 'El video enviado está vacío.' });
      }

      const probe = await runExec('ffprobe', [
        '-v',
        'quiet',
        '-print_format',
        'json',
        '-show_streams',
        '-show_format',
        inPath,
      ]);

      let srcW = 1280;
      let srcH = 720;
      let hasAudio = false;
      let srcDur = 30;
      if (probe.code === 0 && probe.stdout) {
        const parsed = JSON.parse(probe.stdout) as {
          streams?: Array<{
            codec_type?: string;
            width?: number;
            height?: number;
            tags?: { rotate?: string };
            side_data_list?: Array<{ rotation?: number }>;
          }>;
          format?: { duration?: string };
        };
        const vStream = (parsed.streams || []).find((s) => s.codec_type === 'video');
        if (vStream?.width && vStream?.height) {
          srcW = Math.max(16, vStream.width);
          srcH = Math.max(16, vStream.height);
          const tagRot = Number(vStream.tags?.rotate || 0);
          const sideRot = Number(
            vStream.side_data_list?.find((sd) => typeof sd.rotation === 'number')?.rotation || 0
          );
          const rot = Math.abs(tagRot || sideRot) % 360;
          if (rot === 90 || rot === 270) {
            [srcW, srcH] = [srcH, srcW];
          }
        }
        hasAudio = (parsed.streams || []).some((s) => s.codec_type === 'audio');
        if (parsed.format?.duration) {
          srcDur = Math.max(1, Number(parsed.format.duration) || 30);
        }
      }

      const is4k = spec.resolution === '4k';
      const outW = spec.orientation === 'vertical' ? (is4k ? 2160 : 1080) : (is4k ? 3840 : 1920);
      const outH = spec.orientation === 'vertical' ? (is4k ? 3840 : 1920) : (is4k ? 2160 : 1080);

      const safeNum = (v: unknown, fallback: number) =>
        typeof v === 'number' && Number.isFinite(v) ? v : fallback;
      const makeEven = (n: number) => Math.max(2, Math.round(n) & ~1);
      const visualLayers = (spec.layers || []).filter(
        (l) => l && l.visible !== false && (l.kind === 'video' || l.kind === 'camera')
      );

      if (visualLayers.length === 0) {
        cleanup();
        return res.status(400).json({ error: 'No hay capas de video visibles para renderizar.' });
      }

      // Compute exact source crop & destination rect matching canvasRenderer.ts with strict bounds clamping
      const calcRect = (layer: RenderLayerSpec) => {
        const lw = Math.max(2, Math.min(100, safeNum(layer.width, 100)));
        const lh = Math.max(2, Math.min(100, safeNum(layer.height, 100)));
        const lx = Math.max(0, Math.min(100, safeNum(layer.x, 50)));
        const ly = Math.max(0, Math.min(100, safeNum(layer.y, 50)));

        const boxW = Math.min(outW, makeEven((lw / 100) * outW));
        const boxH = Math.min(outH, makeEven((lh / 100) * outH));
        const destX = Math.max(0, Math.min(outW - boxW, Math.round(((lx - lw / 2) / 100) * outW)));
        const destY = Math.max(0, Math.min(outH - boxH, Math.round(((ly - lh / 2) / 100) * outH)));

        const srcRatio = srcW / srcH;
        const destRatio = boxW / boxH;
        const zoom = Math.max(1, Math.min(8, safeNum(layer.cropZoom, 1)));
        let sw = srcRatio > destRatio ? srcH * destRatio : srcW;
        let sh = srcRatio > destRatio ? srcH : srcW / destRatio;
        sw = Math.max(2, Math.min(srcW, Math.round(sw / zoom)));
        sh = Math.max(2, Math.min(srcH, Math.round(sh / zoom)));
        const maxOffsetX = Math.max(0, (srcW - sw) / 2);
        const maxOffsetY = Math.max(0, (srcH - sh) / 2);
        const cropX = Math.max(-50, Math.min(50, safeNum(layer.cropX, 0)));
        const cropY = Math.max(-50, Math.min(50, safeNum(layer.cropY, 0)));
        const sx = Math.max(
          0,
          Math.min(srcW - sw, Math.round((srcW - sw) / 2 - (cropX / 50) * maxOffsetX))
        );
        const sy = Math.max(
          0,
          Math.min(srcH - sh, Math.round((srcH - sh) / 2 - (cropY / 50) * maxOffsetY))
        );
        return {
          boxW,
          boxH,
          destX,
          destY,
          sw,
          sh,
          sx,
          sy,
          borderWidth: Math.max(0, Math.min(40, safeNum(layer.borderWidth, 0))),
          borderColor: typeof layer.borderColor === 'string' ? layer.borderColor : '#E11D48',
        };
      };

      // Layers stored top-to-bottom; render bottom-to-top
      const orderedBottomUp = [...visualLayers].reverse();
      const rects = orderedBottomUp.map(calcRect);
      const firstFull =
        rects.length > 0 &&
        rects[0].destX === 0 &&
        rects[0].destY === 0 &&
        rects[0].boxW === outW &&
        rects[0].boxH === outH;
      const baseFilterParts: string[] = [
        rects.length > 1 || !firstFull
          ? '[0:v]setpts=PTS-STARTPTS,fps=30[vin]'
          : '[0:v]setpts=PTS-STARTPTS[vin]',
      ];

      const scaleFlag = srcDur > 90 ? 'bilinear' : 'bicubic';

      const isVerticalStack = (() => {
        if (rects.length < 2) return false;
        const sortedTopToBottom = [...rects].sort((a, b) => a.destY - b.destY);
        let expectedY = 0;
        for (const r of sortedTopToBottom) {
          if (r.boxW !== outW || r.destX !== 0) return false;
          if (Math.abs(r.destY - expectedY) > 4) return false;
          expectedY += r.boxH;
        }
        return Math.abs(expectedY - outH) <= rects.length * 4;
      })();

      const isHorizontalStack = (() => {
        if (rects.length < 2) return false;
        const sortedLeftToRight = [...rects].sort((a, b) => a.destX - b.destX);
        let expectedX = 0;
        for (const r of sortedLeftToRight) {
          if (r.boxH !== outH || r.destY !== 0) return false;
          if (Math.abs(r.destX - expectedX) > 4) return false;
          expectedX += r.boxW;
        }
        return Math.abs(expectedX - outW) <= rects.length * 4;
      })();

      if (rects.length === 1 && firstFull) {
        const r = rects[0];
        baseFilterParts.push(
          `[vin]crop=${r.sw}:${r.sh}:${r.sx}:${r.sy},scale=${outW}:${outH}:flags=${scaleFlag},setsar=1[comp]`
        );
      } else if (isVerticalStack) {
        // Exact vertical stack (2-4 panels top-to-bottom) via fast vstack
        const sortedTopToBottom = [...rects].sort((a, b) => a.destY - b.destY);
        const splitTags = sortedTopToBottom.map((_, idx) => `[vs${idx}]`).join('');
        baseFilterParts.push(`[vin]split=${sortedTopToBottom.length}${splitTags}`);
        let usedH = 0;
        const outTags: string[] = [];
        sortedTopToBottom.forEach((r, idx) => {
          const isLast = idx === sortedTopToBottom.length - 1;
          const sliceH = isLast
            ? Math.max(2, outH - usedH)
            : makeEven(Math.min(outH - usedH - 2 * (sortedTopToBottom.length - 1 - idx), r.boxH));
          usedH += sliceH;
          const outTag = `[vstack${idx}]`;
          outTags.push(outTag);
          baseFilterParts.push(
            `[vs${idx}]crop=${r.sw}:${r.sh}:${r.sx}:${r.sy},scale=${outW}:${sliceH}:flags=${scaleFlag},setsar=1${outTag}`
          );
        });
        baseFilterParts.push(`${outTags.join('')}vstack=inputs=${sortedTopToBottom.length}[comp]`);
      } else if (isHorizontalStack) {
        // Exact horizontal stack (2-3 columns left-to-right in 16:9) via fast hstack
        const sortedLeftToRight = [...rects].sort((a, b) => a.destX - b.destX);
        const splitTags = sortedLeftToRight.map((_, idx) => `[vs${idx}]`).join('');
        baseFilterParts.push(`[vin]split=${sortedLeftToRight.length}${splitTags}`);
        let usedW = 0;
        const outTags: string[] = [];
        sortedLeftToRight.forEach((r, idx) => {
          const isLast = idx === sortedLeftToRight.length - 1;
          const sliceW = isLast
            ? Math.max(2, outW - usedW)
            : makeEven(Math.min(outW - usedW - 2 * (sortedLeftToRight.length - 1 - idx), r.boxW));
          usedW += sliceW;
          const outTag = `[hstack${idx}]`;
          outTags.push(outTag);
          baseFilterParts.push(
            `[vs${idx}]crop=${r.sw}:${r.sh}:${r.sx}:${r.sy},scale=${sliceW}:${outH}:flags=${scaleFlag},setsar=1${outTag}`
          );
        });
        baseFilterParts.push(`${outTags.join('')}hstack=inputs=${sortedLeftToRight.length}[comp]`);
      } else {
        const splitTags = rects.map((_, idx) => `[vs${idx}]`).join('');
        if (rects.length > 1) {
          baseFilterParts.push(`[vin]split=${rects.length}${splitTags}`);
        }
        if (!firstFull) {
          baseFilterParts.push(`color=c=0x07090D:s=${outW}x${outH}:r=30:d=${(srcDur + 5).toFixed(2)}[bg0]`);
        }
        let prevBg = '[bg0]';
        rects.forEach((r, idx) => {
          const inTag = rects.length === 1 ? '[vin]' : `[vs${idx}]`;
          const layerTag = `[vl${idx}]`;
          const rawBw = r.borderWidth > 0 ? Math.max(2, Math.round((r.borderWidth * outW) / 1920)) : 0;
          const bw = rawBw > 0 ? Math.min(rawBw, Math.max(1, Math.floor(Math.min(r.boxW, r.boxH) / 4))) : 0;
          const cleanHex = /^#[0-9a-fA-F]{6}$/.test(r.borderColor)
            ? `0x${r.borderColor.slice(1)}`
            : '0xE11D48';
          const borderFilter =
            bw > 0 ? `,drawbox=x=0:y=0:w=iw:h=ih:color=${cleanHex}:t=${bw}` : '';
          const outTag = idx === 0 && firstFull ? (rects.length === 1 ? '[comp]' : '[bg1]') : layerTag;
          baseFilterParts.push(
            `${inTag}crop=${r.sw}:${r.sh}:${r.sx}:${r.sy},scale=${r.boxW}:${r.boxH}:flags=${scaleFlag},setsar=1${borderFilter}${outTag}`
          );
          if (idx === 0 && firstFull) {
            prevBg = '[bg1]';
          } else {
            const nextBg = idx === rects.length - 1 ? '[comp]' : `[bg${idx + 1}]`;
            baseFilterParts.push(
              `${prevBg}${layerTag}overlay=x=${r.destX}:y=${r.destY}:shortest=1${nextBg}`
            );
            prevBg = nextBg;
          }
        });
      }

      // Optional watermark image overlays (supports both creator watermark & clips-page watermark together)
      const wmLayers = (spec.layers || []).filter(
        (l) => l && l.visible !== false && l.kind === 'image' && l.serverWatermarkId
      );
      const resolvedWms = [...wmLayers]
        .reverse()
        .map((layer) => ({
          layer,
          path: layer.serverWatermarkId ? resolveWatermarkPath(layer.serverWatermarkId) : null,
        }))
        .filter((entry): entry is { layer: RenderLayerSpec; path: string } => Boolean(entry.path));

      let compTag = '[comp]';

      resolvedWms.forEach(({ layer: wmLayer }, idx) => {
        const wmMaxW = makeEven(Math.max(16, Math.min(outW, Math.round((safeNum(wmLayer.width, 70) / 100) * outW))));
        const wmMaxH = makeEven(Math.max(16, Math.min(outH, Math.round((safeNum(wmLayer.height, 50) / 100) * outH))));
        const wmCenterX = Math.max(0, Math.min(outW, Math.round((safeNum(wmLayer.x, 50) / 100) * outW)));
        const wmCenterY = Math.max(0, Math.min(outH, Math.round((safeNum(wmLayer.y, 73.489583) / 100) * outH)));
        const wmOpacity = Math.max(0.05, Math.min(1, safeNum(wmLayer.opacity, 1)));
        const alphaFilter =
          wmOpacity < 0.99 ? `,colorchannelmixer=aa=${wmOpacity.toFixed(2)}` : '';

        const inStream = `[${1 + idx}:v]`;
        const wmTag = `[wm${idx}]`;
        const nextCompTag = `[comp_wm${idx}]`;

        baseFilterParts.push(
          `${inStream}format=rgba,scale=w=${wmMaxW}:h=${wmMaxH}:force_original_aspect_ratio=decrease:flags=lanczos${alphaFilter}${wmTag}`
        );
        baseFilterParts.push(
          `${compTag}${wmTag}overlay=x=${wmCenterX}-w/2:y=${wmCenterY}-h/2:format=auto${nextCompTag}`
        );
        compTag = nextCompTag;
      });

      // Optional burned-in subtitles (.ass) with sanitization and automatic fallback
      const subLayer = (spec.layers || []).find(
        (l) => l && l.visible !== false && l.kind === 'subtitle' && l.subtitleCues?.length
      );
      let hasAssFile = false;
      if (subLayer?.subtitleCues?.length) {
        const sanitizedCues = subLayer.subtitleCues
          .map((c) => {
            const cleanText = String(c?.text || '')
              .replace(/[\\{}\r\n]+/g, ' ')
              .replace(/\s+/g, ' ')
              .trim();
            const start = Math.max(0, safeNum(c?.start, 0));
            const end = Math.max(start + 0.3, safeNum(c?.end, start + 1));
            return { start, end, text: cleanText };
          })
          .filter((c) => c.text.length > 0);

        if (sanitizedCues.length > 0) {
          const toAssTime = (sec: number) => {
            const s = Math.max(0, sec);
            const h = Math.floor(s / 3600);
            const m = Math.floor((s % 3600) / 60);
            const rem = (s % 60).toFixed(2).padStart(5, '0');
            return `${h}:${String(m).padStart(2, '0')}:${rem}`;
          };
          const fontPx = Math.round((spec.orientation === 'vertical' ? 64 : 52) * (is4k ? 2 : 1));
          const marginV = Math.max(
            40,
            Math.round(((100 - safeNum(subLayer.y, 78)) / 100) * outH)
          );
          const marginX = Math.round(outW * 0.08);
          const assLines = [
            '[Script Info]',
            'ScriptType: v4.00+',
            `PlayResX: ${outW}`,
            `PlayResY: ${outH}`,
            '',
            '[V4+ Styles]',
            'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
            `Style: Default,DejaVu Sans,${fontPx},&H0015CCFA,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,${is4k ? 6 : 3},${is4k ? 4 : 2},2,${marginX},${marginX},${marginV},1`,
            '',
            '[Events]',
            'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
            ...sanitizedCues.map(
              (c) =>
                `Dialogue: 0,${toAssTime(c.start)},${toAssTime(c.end)},Default,,0,0,0,,${c.text}`
            ),
          ].join('\n');

          await fs.promises.writeFile(assPath, assLines, 'utf8');
          hasAssFile = true;
        }
      }

      const escAss = assPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
      const preset = is4k
        ? srcDur > 45
          ? 'ultrafast'
          : 'superfast'
        : srcDur > 90
          ? 'ultrafast'
          : 'veryfast';

      const runRenderPass = (
        withSubs: boolean,
        withAudio: boolean,
        overrideOpts?: { preset?: string; threads?: number; lowMem?: boolean }
      ) => {
        const parts = overrideOpts?.lowMem
          ? baseFilterParts.map((p) => p.replace(/flags=(bicubic|lanczos)/g, 'flags=bilinear'))
          : [...baseFilterParts];
        if (withSubs && hasAssFile) {
          parts.push(`${compTag}ass='${escAss}',format=yuv420p[outv]`);
        } else {
          parts.push(`${compTag}format=yuv420p[outv]`);
        }
        const passPreset = overrideOpts?.preset || preset;
        const passThreads = overrideOpts?.threads ?? (is4k ? 2 : 2);
        const args = [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-fflags',
          '+genpts',
          '-err_detect',
          'ignore_err',
          '-i',
          inPath,
          ...resolvedWms.flatMap((entry) => ['-i', entry.path]),
          '-filter_complex',
          parts.join(';'),
          '-map',
          '[outv]',
          ...(withAudio ? ['-map', '0:a:0?', '-af', 'aresample=async=1:first_pts=0'] : []),
          '-r',
          '30',
          '-c:v',
          'libx264',
          '-preset',
          passPreset,
          '-threads',
          String(passThreads),
          '-crf',
          is4k ? '20' : '21',
          '-maxrate',
          is4k ? '20M' : '5500k',
          '-bufsize',
          is4k ? '40M' : '11M',
          '-pix_fmt',
          'yuv420p',
          ...(withAudio ? ['-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2'] : ['-an']),
          '-max_muxing_queue_size',
          '1024',
          '-movflags',
          '+faststart',
          outPath,
        ];
        return runExec('ffmpeg', args, 360_000);
      };

      let renderRes = await withRenderLock(async () => {
        let resPass = await runRenderPass(hasAssFile, hasAudio);
        const isOutOk = () =>
          resPass.code === 0 && fs.existsSync(outPath) && fs.statSync(outPath).size > 2048;

        if (!isOutOk() && hasAssFile) {
          await fs.promises.unlink(outPath).catch(() => {});
          resPass = await runRenderPass(false, hasAudio);
        }
        if (!isOutOk()) {
          await fs.promises.unlink(outPath).catch(() => {});
          resPass = await runRenderPass(false, hasAudio, {
            preset: 'ultrafast',
            threads: 1,
            lowMem: true,
          });
        }
        if (!isOutOk() && hasAudio) {
          await fs.promises.unlink(outPath).catch(() => {});
          resPass = await runRenderPass(false, false, {
            preset: 'ultrafast',
            threads: 1,
            lowMem: true,
          });
        }
        return resPass;
      });

      if (renderRes.code !== 0 || !fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
        cleanup();
        return res.status(422).json({
          error: 'No se pudo renderizar el video compuesto.',
          detail: renderRes.stderr.slice(-400).trim(),
        });
      }

      const stat = await fs.promises.stat(outPath);
      if (req.headers['x-return-meta'] === '1') {
        const renderedId = `ren-${jobId}`;
        pruneExtractedClipCache();
        extractedClipCache.set(renderedId, { path: outPath, createdAt: Date.now() });
        fs.promises.unlink(uploadedInPath).catch(() => {});
        if (chunkInPath) fs.promises.unlink(chunkInPath).catch(() => {});
        fs.promises.unlink(assPath).catch(() => {});
        return res.json({
          ok: true,
          renderedClipId: renderedId,
          sizeBytes: stat.size,
          mediaUrl: `/api/media/${renderedId}`,
        });
      }

      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Cache-Control', 'no-store');

      const rs = fs.createReadStream(outPath);
      rs.on('error', () => cleanup());
      res.on('close', () => cleanup());
      res.on('finish', () => cleanup());
      rs.pipe(res);
    } catch (err: unknown) {
      cleanup();
      if (!res.headersSent) {
        return res.status(500).json({
          error: err instanceof Error ? err.message : 'Error al renderizar el clip.',
        });
      }
    }
  });

  app.post('/api/youtube/upload', async (req, res) => {
    try {
      const authHeader = String(req.headers.authorization || '');
      const tokenMatch = authHeader.match(/^Bearer\s+(\S+)$/i);
      if (!tokenMatch) {
        return res.status(401).json({
          ok: false,
          error: 'Conecta tu canal de YouTube primero para poder subir el Short.',
        });
      }
      const accessToken = tokenMatch[1];

      const {
        renderedClipId,
        title,
        description,
        privacyStatus,
        tags,
      } = (req.body || {}) as {
        renderedClipId?: string;
        title?: string;
        description?: string;
        privacyStatus?: string;
        tags?: unknown;
      };

      const cleanId = String(renderedClipId || '').replace(/[^a-zA-Z0-9_-]/g, '');
      const clipPath = cleanId ? resolveCachedClipPath(cleanId) : null;
      if (!clipPath) {
        return res.status(404).json({
          ok: false,
          error:
            'El MP4 renderizado ya no está en caché. Pulsa "Regenerar MP4" o vuelve a renderizar el clip antes de subirlo.',
        });
      }

      const cleanTitle = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 100);
      if (!cleanTitle) {
        return res.status(400).json({
          ok: false,
          error: 'Ingresa un título para tu YouTube Short.',
        });
      }

      const cleanDescription = String(description || '').trim().slice(0, 5000);
      const cleanPrivacy: 'public' | 'unlisted' | 'private' =
        privacyStatus === 'public' || privacyStatus === 'private' ? privacyStatus : 'unlisted';

      const cleanTags = Array.isArray(tags)
        ? tags
            .map((t) => String(t || '').replace(/^#+/, '').trim().slice(0, 30))
            .filter(Boolean)
            .slice(0, 15)
        : ['Shorts', 'Clips'];

      const stat = await fs.promises.stat(clipPath);
      if (stat.size <= 0) {
        return res.status(400).json({ ok: false, error: 'El archivo MP4 del clip está vacío.' });
      }

      const metadataPayload = {
        snippet: {
          title: cleanTitle,
          description: cleanDescription,
          tags: cleanTags.length > 0 ? cleanTags : ['Shorts', 'Clips'],
          categoryId: '20',
        },
        status: {
          privacyStatus: cleanPrivacy,
          selfDeclaredMadeForKids: false,
        },
      };

      const initResp = await fetch(
        'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Length': String(stat.size),
            'X-Upload-Content-Type': 'video/mp4',
          },
          body: JSON.stringify(metadataPayload),
        }
      );

      if (!initResp.ok) {
        let ytMsg = '';
        let ytReason = '';
        try {
          const errBody = (await initResp.json()) as {
            error?: {
              message?: string;
              errors?: Array<{ reason?: string; message?: string }>;
            };
          };
          ytMsg = errBody.error?.message || '';
          ytReason = errBody.error?.errors?.[0]?.reason || '';
        } catch {
          // ignore parse failure
        }

        if (initResp.status === 401) {
          return res.status(401).json({
            ok: false,
            error: 'La sesión de YouTube expiró. Vuelve a conectar tu canal e inténtalo de nuevo.',
          });
        }
        if (ytReason === 'youtubeSignupRequired') {
          return res.status(403).json({
            ok: false,
            error:
              'Esta cuenta de Google todavía no tiene un canal de YouTube creado. Crea un canal en YouTube primero.',
          });
        }
        if (ytReason === 'quotaExceeded' || ytReason === 'uploadLimitExceeded') {
          return res.status(429).json({
            ok: false,
            error: 'Se alcanzó el límite temporal de subidas o cuota de YouTube API. Inténtalo más tarde.',
          });
        }
        return res.status(initResp.status).json({
          ok: false,
          error: ytMsg || `YouTube rechazó el inicio de subida (${initResp.status}).`,
        });
      }

      const uploadLocation = initResp.headers.get('location');
      if (!uploadLocation || !uploadLocation.startsWith('https://www.googleapis.com/')) {
        return res.status(502).json({
          ok: false,
          error: 'YouTube no devolvió una URL válida para subir el video.',
        });
      }

      const uploadedResult = await new Promise<{ statusCode: number; bodyText: string }>(
        (resolve, reject) => {
          const uploadUrlObj = new URL(uploadLocation);
          const putReq = https.request(
            {
              protocol: uploadUrlObj.protocol,
              hostname: uploadUrlObj.hostname,
              port: uploadUrlObj.port || 443,
              path: `${uploadUrlObj.pathname}${uploadUrlObj.search}`,
              method: 'PUT',
              headers: {
                'Content-Length': stat.size,
                'Content-Type': 'video/mp4',
              },
              timeout: 300_000,
            },
            (putRes) => {
              let bodyText = '';
              putRes.on('data', (chunk) => {
                if (bodyText.length < 1_000_000) {
                  bodyText += chunk.toString('utf8');
                }
              });
              putRes.on('end', () => {
                resolve({ statusCode: putRes.statusCode || 500, bodyText });
              });
            }
          );

          putReq.on('timeout', () => {
            putReq.destroy(new Error('Tiempo límite excedido al subir el video a YouTube.'));
          });
          putReq.on('error', (err) => reject(err));

          const fileStream = fs.createReadStream(clipPath);
          fileStream.on('error', (err) => {
            putReq.destroy(err);
          });
          fileStream.pipe(putReq);
        }
      );

      if (uploadedResult.statusCode < 200 || uploadedResult.statusCode >= 300) {
        let errDetail = '';
        try {
          const errJson = JSON.parse(uploadedResult.bodyText) as {
            error?: { message?: string };
          };
          errDetail = errJson.error?.message || '';
        } catch {
          // ignore
        }
        return res.status(uploadedResult.statusCode).json({
          ok: false,
          error: errDetail || `Error al transferir el video a YouTube (${uploadedResult.statusCode}).`,
        });
      }

      const parsed = JSON.parse(uploadedResult.bodyText || '{}') as { id?: string };
      if (!parsed.id) {
        return res.status(502).json({
          ok: false,
          error: 'YouTube completó la transferencia pero no devolvió el ID del video.',
        });
      }

      return res.json({
        ok: true,
        videoId: parsed.id,
        watchUrl: `https://youtube.com/shorts/${parsed.id}`,
        studioUrl: `https://studio.youtube.com/video/${parsed.id}/edit`,
        privacyStatus: cleanPrivacy,
      });
    } catch (err: unknown) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Error inesperado al subir el Short a YouTube.',
      });
    }
  });

  app.post('/api/tiktok/upload', async (req, res) => {
    try {
      pruneSocialAuthStores();
      const authHeader = String(req.headers.authorization || '');
      const tokenMatch = authHeader.match(/^Bearer\s+(\S+)$/i);
      const session = tokenMatch ? socialSessions.get(tokenMatch[1]) : undefined;
      if (!session || session.platform !== 'tiktok') {
        return res.status(401).json({
          ok: false,
          error: 'Conecta tu cuenta de TikTok primero para poder subir el clip.',
        });
      }

      const {
        renderedClipId,
        caption,
        privacyLevel,
        publishMode,
      } = (req.body || {}) as {
        renderedClipId?: string;
        caption?: string;
        privacyLevel?: string;
        publishMode?: string;
      };

      const cleanId = String(renderedClipId || '').replace(/[^a-zA-Z0-9_-]/g, '');
      const clipPath = cleanId ? resolveCachedClipPath(cleanId) : null;
      if (!clipPath) {
        return res.status(404).json({
          ok: false,
          error:
            'El MP4 renderizado ya no está en caché. Pulsa "Regenerar MP4" o vuelve a renderizar el clip.',
        });
      }

      const cleanCaption = String(caption || '').trim().slice(0, 2200);
      if (!cleanCaption) {
        return res.status(400).json({
          ok: false,
          error: 'Escribe un título o descripción para publicar en TikTok.',
        });
      }

      const validPrivacy =
        privacyLevel === 'PUBLIC_TO_EVERYONE' ||
        privacyLevel === 'MUTUAL_FOLLOW_FRIENDS' ||
        privacyLevel === 'FOLLOWER_OF_CREATOR'
          ? privacyLevel
          : 'SELF_ONLY';
      const isInbox = publishMode === 'inbox';

      const stat = await fs.promises.stat(clipPath);
      if (stat.size <= 0) {
        return res.status(400).json({ ok: false, error: 'El archivo MP4 está vacío.' });
      }

      const maxSingleChunk = 60 * 1024 * 1024;
      const chunkSize = stat.size <= maxSingleChunk ? stat.size : 10 * 1024 * 1024;
      const totalChunkCount = Math.ceil(stat.size / chunkSize);

      const endpoint = isInbox
        ? 'https://open.tiktokapis.com/v2/post/publish/inbox/video/init/'
        : 'https://open.tiktokapis.com/v2/post/publish/video/init/';

      const initPayload = isInbox
        ? {
            source_info: {
              source: 'FILE_UPLOAD',
              video_size: stat.size,
              chunk_size: chunkSize,
              total_chunk_count: totalChunkCount,
            },
          }
        : {
            post_info: {
              title: cleanCaption,
              privacy_level: validPrivacy,
              disable_duet: false,
              disable_comment: false,
              disable_stitch: false,
            },
            source_info: {
              source: 'FILE_UPLOAD',
              video_size: stat.size,
              chunk_size: chunkSize,
              total_chunk_count: totalChunkCount,
            },
          };

      const initResp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: JSON.stringify(initPayload),
      });

      const initJson = (await initResp.json()) as {
        data?: { publish_id?: string; upload_url?: string };
        error?: { code?: string; message?: string };
      };

      if (!initResp.ok || (initJson.error?.code && initJson.error.code !== 'ok')) {
        if (initResp.status === 401 || initJson.error?.code === 'access_token_invalid') {
          socialSessions.delete(tokenMatch![1]);
          return res.status(401).json({
            ok: false,
            error: 'La sesión de TikTok expiró. Vuelve a conectar tu cuenta.',
          });
        }
        const errCode = initJson.error?.code || '';
        let friendlyErr =
          initJson.error?.message ||
          'TikTok rechazó el inicio de subida. Verifica los permisos de publicación de tu app.';
        if (
          errCode === 'unaudited_client_can_only_post_to_private_accounts' ||
          errCode === 'privacy_level_option_mismatch'
        ) {
          friendlyErr =
            'Tu app de TikTok aún está en modo prueba/sin auditar y solo permite publicar en Privado (Solo yo) o Borradores. Cambia la privacidad a "Solo yo" o usa "Enviar a borradores".';
        } else if (errCode === 'scope_not_authorized') {
          friendlyErr =
            'Faltan permisos en tu app de TikTok Developers. Activa Login Kit (user.info.basic) y Content Posting API (video.upload, video.publish) y vuelve a conectar.';
        }
        return res.status(initResp.ok ? 400 : initResp.status).json({
          ok: false,
          error: friendlyErr,
        });
      }

      const uploadUrl = initJson.data?.upload_url;
      const publishId = initJson.data?.publish_id || '';
      if (!uploadUrl) {
        return res.status(502).json({
          ok: false,
          error: 'TikTok no devolvió la URL de subida.',
        });
      }

      const parsedUploadUrl = new URL(uploadUrl);
      if (
        parsedUploadUrl.protocol !== 'https:' ||
        (!parsedUploadUrl.hostname.endsWith('.tiktokapis.com') &&
          !parsedUploadUrl.hostname.endsWith('.tiktokv.com') &&
          !parsedUploadUrl.hostname.endsWith('.tiktokcdn.com'))
      ) {
        return res.status(502).json({
          ok: false,
          error: 'URL de subida de TikTok no autorizada.',
        });
      }

      for (let idx = 0; idx < totalChunkCount; idx++) {
        const start = idx * chunkSize;
        const end = Math.min(stat.size - 1, start + chunkSize - 1);
        const len = end - start + 1;

        const chunkRes = await new Promise<{ statusCode: number; bodyText: string }>(
          (resolve, reject) => {
            const putReq = https.request(
              {
                protocol: parsedUploadUrl.protocol,
                hostname: parsedUploadUrl.hostname,
                port: parsedUploadUrl.port || 443,
                path: `${parsedUploadUrl.pathname}${parsedUploadUrl.search}`,
                method: 'PUT',
                headers: {
                  'Content-Type': 'video/mp4',
                  'Content-Length': len,
                  'Content-Range': `bytes ${start}-${end}/${stat.size}`,
                },
                timeout: 240_000,
              },
              (putRes) => {
                let bodyText = '';
                putRes.on('data', (d) => {
                  if (bodyText.length < 100_000) bodyText += d.toString('utf8');
                });
                putRes.on('end', () => {
                  resolve({ statusCode: putRes.statusCode || 500, bodyText });
                });
              }
            );
            putReq.on('timeout', () => {
              putReq.destroy(new Error('Tiempo límite excedido subiendo a TikTok.'));
            });
            putReq.on('error', reject);
            const rs = fs.createReadStream(clipPath, { start, end });
            rs.on('error', (err) => putReq.destroy(err));
            rs.pipe(putReq);
          }
        );

        if (chunkRes.statusCode < 200 || chunkRes.statusCode >= 300) {
          return res.status(chunkRes.statusCode).json({
            ok: false,
            error: `Error transfiriendo fragmento ${idx + 1}/${totalChunkCount} a TikTok (${chunkRes.statusCode}).`,
          });
        }
      }

      return res.json({
        ok: true,
        publishId,
        statusLabel: isInbox ? 'Enviado a borradores de TikTok' : 'Publicado en TikTok',
        postUrl: 'https://www.tiktok.com/creator-center/content',
      });
    } catch (err: unknown) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Error inesperado al subir a TikTok.',
      });
    }
  });

  app.post('/api/facebook/upload', async (req, res) => {
    try {
      pruneSocialAuthStores();
      const authHeader = String(req.headers.authorization || '');
      const tokenMatch = authHeader.match(/^Bearer\s+(\S+)$/i);
      const session = tokenMatch ? socialSessions.get(tokenMatch[1]) : undefined;
      if (!session || session.platform !== 'facebook' || !session.facebookAccount) {
        return res.status(401).json({
          ok: false,
          error: 'Conecta tu cuenta de Facebook primero para poder publicar el Reel.',
        });
      }

      const { renderedClipId, pageId, description } = (req.body || {}) as {
        renderedClipId?: string;
        pageId?: string;
        description?: string;
      };

      const cleanId = String(renderedClipId || '').replace(/[^a-zA-Z0-9_-]/g, '');
      const clipPath = cleanId ? resolveCachedClipPath(cleanId) : null;
      if (!clipPath) {
        return res.status(404).json({
          ok: false,
          error:
            'El MP4 renderizado ya no está en caché. Pulsa "Regenerar MP4" o vuelve a renderizar el clip.',
        });
      }

      const targetPage =
        session.facebookAccount.pages.find((p) => p.id === String(pageId || '')) ||
        session.facebookAccount.pages[0];
      if (!targetPage) {
        return res.status(400).json({
          ok: false,
          error:
            'Tu cuenta de Facebook no tiene una Página administrada disponible para publicar Reels.',
        });
      }

      const cleanDesc = String(description || '').trim().slice(0, 2200);
      if (!cleanDesc) {
        return res.status(400).json({
          ok: false,
          error: 'Ingresa un texto o descripción para tu Facebook Reel.',
        });
      }

      const stat = await fs.promises.stat(clipPath);
      if (stat.size <= 0) {
        return res.status(400).json({ ok: false, error: 'El archivo MP4 está vacío.' });
      }

      // Step 1: Start Reel upload session
      const startResp = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(targetPage.id)}/video_reels`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            upload_phase: 'start',
            access_token: targetPage.accessToken,
          }),
        }
      );
      const startJson = (await startResp.json()) as {
        video_id?: string;
        upload_url?: string;
        error?: { message?: string; code?: number };
      };
      if (!startResp.ok || !startJson.video_id || !startJson.upload_url) {
        if (startResp.status === 401 || startJson.error?.code === 190) {
          socialSessions.delete(tokenMatch![1]);
          return res.status(401).json({
            ok: false,
            error: 'La sesión de Facebook expiró. Vuelve a conectar tu cuenta.',
          });
        }
        return res.status(startResp.ok ? 400 : startResp.status).json({
          ok: false,
          error: startJson.error?.message || 'No se pudo iniciar la subida del Reel en Facebook.',
        });
      }

      const uploadUrlObj = new URL(startJson.upload_url);
      if (
        uploadUrlObj.protocol !== 'https:' ||
        (uploadUrlObj.hostname !== 'rupload.facebook.com' &&
          !uploadUrlObj.hostname.endsWith('.facebook.com'))
      ) {
        return res.status(502).json({
          ok: false,
          error: 'URL de subida de Facebook no autorizada.',
        });
      }

      // Step 2: Stream MP4 to rupload.facebook.com
      const uploadRes = await new Promise<{ statusCode: number; bodyText: string }>(
        (resolve, reject) => {
          const postReq = https.request(
            {
              protocol: uploadUrlObj.protocol,
              hostname: uploadUrlObj.hostname,
              port: uploadUrlObj.port || 443,
              path: `${uploadUrlObj.pathname}${uploadUrlObj.search}`,
              method: 'POST',
              headers: {
                Authorization: `OAuth ${targetPage.accessToken}`,
                offset: '0',
                file_size: String(stat.size),
                'Content-Type': 'application/octet-stream',
                'Content-Length': stat.size,
              },
              timeout: 300_000,
            },
            (upRes) => {
              let bodyText = '';
              upRes.on('data', (d) => {
                if (bodyText.length < 100_000) bodyText += d.toString('utf8');
              });
              upRes.on('end', () => {
                resolve({ statusCode: upRes.statusCode || 500, bodyText });
              });
            }
          );
          postReq.on('timeout', () => {
            postReq.destroy(new Error('Tiempo límite excedido al subir el Reel a Facebook.'));
          });
          postReq.on('error', reject);
          const rs = fs.createReadStream(clipPath);
          rs.on('error', (err) => postReq.destroy(err));
          rs.pipe(postReq);
        }
      );

      if (uploadRes.statusCode < 200 || uploadRes.statusCode >= 300) {
        return res.status(uploadRes.statusCode).json({
          ok: false,
          error: `Error transfiriendo el video a Facebook (${uploadRes.statusCode}).`,
        });
      }

      // Step 3: Publish Reel
      const finishResp = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(targetPage.id)}/video_reels`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            upload_phase: 'finish',
            video_id: startJson.video_id,
            video_state: 'PUBLISHED',
            description: cleanDesc,
            access_token: targetPage.accessToken,
          }),
        }
      );
      const finishJson = (await finishResp.json()) as {
        success?: boolean;
        error?: { message?: string };
      };
      if (!finishResp.ok || !finishJson.success) {
        return res.status(finishResp.ok ? 400 : finishResp.status).json({
          ok: false,
          error:
            finishJson.error?.message ||
            'Facebook recibió el video pero no pudo finalizar la publicación del Reel.',
        });
      }

      return res.json({
        ok: true,
        postId: startJson.video_id,
        postUrl: `https://www.facebook.com/reel/${startJson.video_id}`,
        statusLabel: `Publicado en ${targetPage.name}`,
      });
    } catch (err: unknown) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Error inesperado al publicar en Facebook.',
      });
    }
  });

  app.get('/api/storage-stats', async (_req, res) => {
    try {
      let diskTotalBytes = 0;
      let diskFreeBytes = 0;
      let diskUsedBytes = 0;

      if (typeof fs.promises.statfs === 'function') {
        const fsStats = await fs.promises.statfs(MEDIA_CACHE_DIR);
        const bsize = Number(fsStats.bsize) || 4096;
        const blocks = Number(fsStats.blocks) || 0;
        const bfree = Number(fsStats.bfree) || 0;
        const bavail = Number(fsStats.bavail) || 0;
        diskTotalBytes = blocks * bsize;
        diskFreeBytes = bavail * bsize;
        diskUsedBytes = Math.max(0, (blocks - bfree) * bsize);
      } else {
        const dfOut = await runExec('df', ['-kP', MEDIA_CACHE_DIR], 5000);
        const lines = dfOut.stdout.trim().split('\n');
        const parts = (lines[lines.length - 1] || '').trim().split(/\s+/);
        if (parts.length >= 4) {
          diskTotalBytes = (Number(parts[1]) || 0) * 1024;
          diskUsedBytes = (Number(parts[2]) || 0) * 1024;
          diskFreeBytes = (Number(parts[3]) || 0) * 1024;
        }
      }

      let renderedClipsBytes = 0;
      let renderedClipsCount = 0;
      let sourceClipsBytes = 0;
      let sourceClipsCount = 0;
      let watermarksBytes = 0;
      let watermarksCount = 0;
      let otherCacheBytes = 0;

      const scanDir = async (dirPath: string, isWatermarks = false) => {
        try {
          const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
          for (const entry of entries) {
            const fullPath = path.join(dirPath, entry.name);
            if (entry.isDirectory()) {
              await scanDir(fullPath, entry.name === 'watermarks' || isWatermarks);
            } else if (entry.isFile()) {
              try {
                const st = await fs.promises.stat(fullPath);
                if (isWatermarks) {
                  watermarksBytes += st.size;
                  watermarksCount += 1;
                } else if (entry.name.startsWith('capaclip-ren-out-')) {
                  renderedClipsBytes += st.size;
                  renderedClipsCount += 1;
                } else if (entry.name.startsWith('capaclip-ext-')) {
                  sourceClipsBytes += st.size;
                  sourceClipsCount += 1;
                } else {
                  otherCacheBytes += st.size;
                }
              } catch {
                // ignore transient files
              }
            }
          }
        } catch {
          // ignore missing dir
        }
      };

      await scanDir(MEDIA_CACHE_DIR);
      const appMediaUsedBytes =
        renderedClipsBytes + sourceClipsBytes + watermarksBytes + otherCacheBytes;

      return res.json({
        ok: true,
        diskTotalBytes,
        diskFreeBytes,
        diskUsedBytes,
        appMediaUsedBytes,
        renderedClipsBytes,
        renderedClipsCount,
        sourceClipsBytes,
        sourceClipsCount,
        watermarksBytes,
        watermarksCount,
        otherCacheBytes,
      });
    } catch (err: unknown) {
      return res.status(500).json({
        ok: false,
        error:
          err instanceof Error ? err.message : 'No se pudo consultar el espacio disponible.',
      });
    }
  });

  app.post('/api/media-availability', async (req, res) => {
    const { clipIds } = (req.body || {}) as { clipIds?: string[] };
    const available: Record<string, boolean> = {};
    const sizes: Record<string, number> = {};
    if (Array.isArray(clipIds)) {
      for (const rawId of clipIds.slice(0, 400)) {
        const id = String(rawId || '').replace(/[^a-zA-Z0-9_-]/g, '');
        if (!id) continue;
        const resolved = resolveCachedClipPath(id);
        available[id] = Boolean(resolved);
        if (resolved) {
          try {
            const st = await fs.promises.stat(resolved);
            sizes[id] = st.size;
          } catch {
            // ignore
          }
        }
      }
    }
    res.json({ ok: true, available, sizes });
  });

  app.post('/api/media/delete', async (req, res) => {
    const { clipIds } = (req.body || {}) as { clipIds?: string[] };
    const unlinks: Promise<void>[] = [];
    if (Array.isArray(clipIds)) {
      for (const rawId of clipIds.slice(0, 400)) {
        const id = String(rawId || '').replace(/[^a-zA-Z0-9_-]/g, '');
        if (!id) continue;
        extractedClipCache.delete(id);
        for (const p of getClipCandidateDiskPaths(id)) {
          unlinks.push(fs.promises.unlink(p).catch(() => {}));
        }
      }
    }
    await Promise.all(unlinks);
    res.json({ ok: true });
  });

  app.post('/api/media/restore', async (req, res) => {
    const rawClipId =
      (typeof req.query.clipId === 'string' ? req.query.clipId : '') ||
      String(req.headers['x-restore-clip-id'] || '');
    const cleanId = String(rawClipId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!cleanId) {
      return res.status(400).json({ ok: false, error: 'ID de clip inválido para restaurar.' });
    }

    const destPath = getClipCandidateDiskPaths(cleanId)[0];
    const tmpWritePath = `${destPath}.${Date.now()}.restore.tmp`;
    const uploadId = String(req.headers['x-upload-id'] || '').replace(/[^a-zA-Z0-9_-]/g, '');

    try {
      if (uploadId) {
        const chunkEntry = pendingChunks.get(uploadId);
        if (!chunkEntry || !fs.existsSync(chunkEntry.path)) {
          return res.status(400).json({ ok: false, error: 'Fragmentos de restauración no encontrados.' });
        }
        pendingChunks.delete(uploadId);
        await fs.promises.copyFile(chunkEntry.path, tmpWritePath);
        await fs.promises.unlink(chunkEntry.path).catch(() => {});
        await fs.promises.rename(tmpWritePath, destPath);
      } else {
        const MAX_BYTES = 600 * 1024 * 1024;
        await new Promise<void>((resolve, reject) => {
          let received = 0;
          let settled = false;
          const ws = fs.createWriteStream(tmpWritePath);
          const fail = (err: Error) => {
            if (settled) return;
            settled = true;
            ws.destroy();
            reject(err);
          };
          req.on('data', (chunk: Buffer) => {
            received += chunk.length;
            if (received > MAX_BYTES) {
              req.destroy();
              fail(new Error('El clip excede el tamaño permitido.'));
            }
          });
          req.on('aborted', () => fail(new Error('Restauración cancelada.')));
          req.on('error', fail);
          ws.on('error', fail);
          ws.on('finish', () => {
            if (!settled) {
              settled = true;
              resolve();
            }
          });
          req.pipe(ws);
        });
        await fs.promises.rename(tmpWritePath, destPath);
      }

      const st = await fs.promises.stat(destPath);
      if (st.size === 0) {
        await fs.promises.unlink(destPath).catch(() => {});
        return res.status(400).json({ ok: false, error: 'El clip restaurado está vacío.' });
      }
      pruneExtractedClipCache();
      extractedClipCache.set(cleanId, { path: destPath, createdAt: Date.now() });
      return res.json({ ok: true, clipId: cleanId, sizeBytes: st.size });
    } catch (err: unknown) {
      await fs.promises.unlink(tmpWritePath).catch(() => {});
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo restaurar el clip en el servidor.',
      });
    }
  });

  app.get('/api/media/:clipId', async (req, res) => {
    const clipPath = resolveCachedClipPath(req.params.clipId);
    if (!clipPath) {
      return res.status(404).json({ error: 'Clip temporal no encontrado o expirado.' });
    }
    const stat = await fs.promises.stat(clipPath);
    const total = stat.size;
    const MAX_RANGE_BYTES = 8 * 1024 * 1024;
    const rangeHeader = req.headers.range;

    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Cache-Control', 'private, max-age=3600');

    if (rangeHeader) {
      const m = rangeHeader.match(/bytes=(\d+)-(\d*)/);
      if (!m) {
        return res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
      }
      const start = Math.min(total - 1, Math.max(0, Number(m[1])));
      const requestedEnd = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
      const end = Math.min(requestedEnd, start + MAX_RANGE_BYTES - 1);
      const chunkSize = Math.max(1, end - start + 1);

      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(chunkSize));
      const rs = fs.createReadStream(clipPath, { start, end });
      rs.on('error', () => res.end());
      res.on('close', () => rs.destroy());
      return rs.pipe(res);
    }

    if (total > 16 * 1024 * 1024) {
      const end = Math.min(total - 1, MAX_RANGE_BYTES - 1);
      res.status(206);
      res.setHeader('Content-Range', `bytes 0-${end}/${total}`);
      res.setHeader('Content-Length', String(end + 1));
      const rs = fs.createReadStream(clipPath, { start: 0, end });
      rs.on('error', () => res.end());
      res.on('close', () => rs.destroy());
      return rs.pipe(res);
    }

    res.setHeader('Content-Length', String(total));
    const rs = fs.createReadStream(clipPath);
    rs.on('error', () => res.end());
    res.on('close', () => rs.destroy());
    return rs.pipe(res);
  });

  app.get('/api/clip-keyframes/:clipId', async (req, res) => {
    const clipPath = resolveCachedClipPath(req.params.clipId);
    if (!clipPath) {
      return res.status(404).json({ error: 'Clip no encontrado.' });
    }
    try {
      const meta = await probeVideoSummary(clipPath);
      const safeDur = Math.max(1, meta.duration || 15);
      const marks = [safeDur * 0.18, safeDur * 0.5, safeDur * 0.8].map((t) =>
        Math.max(0.1, Math.min(safeDur - 0.1, t))
      );

      const frames = await Promise.all(
        marks.map(async (mark) => {
          const out = await runExecBuffer('ffmpeg', [
            '-hide_banner',
            '-loglevel',
            'error',
            '-ss',
            mark.toFixed(2),
            '-i',
            clipPath,
            '-frames:v',
            '1',
            '-vf',
            'scale=320:-2',
            '-q:v',
            '6',
            '-f',
            'image2',
            'pipe:1',
          ]);
          if (out.code === 0 && out.buffer.length > 0) {
            return `data:image/jpeg;base64,${out.buffer.toString('base64')}`;
          }
          return null;
        })
      );

      return res.json({
        ok: true,
        width: meta.width,
        height: meta.height,
        duration: meta.duration,
        framesBase64: frames.filter((f): f is string => Boolean(f)),
      });
    } catch (err: unknown) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudieron extraer fotogramas.',
      });
    }
  });

  app.get('/api/clip-audio/:clipId', async (req, res) => {
    const clipPath = resolveCachedClipPath(req.params.clipId);
    if (!clipPath) {
      return res.status(404).json({ error: 'Clip no encontrado.' });
    }
    const out = await runExecBuffer(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        clipPath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-b:a',
        '48k',
        '-f',
        'mp3',
        'pipe:1',
      ],
      60_000
    );
    if (out.code !== 0 || out.buffer.length === 0) {
      return res.status(422).json({ error: 'No se pudo extraer el audio del clip.' });
    }
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Content-Length', String(out.buffer.length));
    return res.send(out.buffer);
  });

  app.post('/api/detect-layout', async (req, res) => {
    try {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        return res.json({ available: false });
      }

      const { framesBase64 } = req.body as {
        framesBase64?: string[];
      };
      if (!framesBase64 || framesBase64.length === 0) {
        return res.status(400).json({ error: 'Se requieren fotogramas para analizar el encuadre.' });
      }

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const imageParts = framesBase64.slice(0, 3).map((b64) => ({
        inlineData: {
          mimeType: 'image/jpeg',
          data: b64.replace(/^data:image\/\w+;base64,/, ''),
        },
      }));

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: {
          parts: [
            ...imageParts,
            {
              text: [
                'Analiza estos fotogramas de un clip de stream o video de videojuegos.',
                'Determina si hay:',
                '- "dual-cam": 2 personas o 2 cámaras distintas (ej: videollamada/podcast/IRL con 2 personas lado a lado, o 2 webcams en esquinas separadas).',
                '- "cam-corner": 1 webcam/cámara superpuesta en una esquina junto al videojuego.',
                '- "full-cam": todo el cuadro es solo 1 cámara/IRL sin videojuego.',
                '- "game-only": solo videojuego sin cámara.',
                'Si es "cam-corner", devuelve las coordenadas normalizadas exactas (0 a 100%) de la caja de la cámara (cameraLeft, cameraTop, cameraWidth, cameraHeight) y el cuadrante.',
                'Si es "dual-cam", devuelve la caja de la persona/cámara 1 (cameraLeft..Height) para poner arriba y la caja de la persona/cámara 2 (secondaryCameraLeft..Height) para poner abajo.',
                'Devuelve también gameFocusX y gameFocusY (0 a 100%) señalando la zona principal de acción.',
              ].join(' '),
            },
          ],
        },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              layoutType: {
                type: Type.STRING,
                description: 'cam-corner | dual-cam | full-cam | game-only',
              },
              quadrant: {
                type: Type.STRING,
                description: 'top-left | top-right | bottom-left | bottom-right',
              },
              cameraLeft: { type: Type.NUMBER },
              cameraTop: { type: Type.NUMBER },
              cameraWidth: { type: Type.NUMBER },
              cameraHeight: { type: Type.NUMBER },
              secondaryCameraLeft: { type: Type.NUMBER },
              secondaryCameraTop: { type: Type.NUMBER },
              secondaryCameraWidth: { type: Type.NUMBER },
              secondaryCameraHeight: { type: Type.NUMBER },
              gameFocusX: { type: Type.NUMBER },
              gameFocusY: { type: Type.NUMBER },
              reason: { type: Type.STRING },
            },
            required: ['layoutType', 'gameFocusX', 'gameFocusY', 'reason'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        layoutType?: string;
        quadrant?: string;
        cameraLeft?: number;
        cameraTop?: number;
        cameraWidth?: number;
        cameraHeight?: number;
        secondaryCameraLeft?: number;
        secondaryCameraTop?: number;
        secondaryCameraWidth?: number;
        secondaryCameraHeight?: number;
        gameFocusX?: number;
        gameFocusY?: number;
        reason?: string;
      };

      const layoutType =
        parsed.layoutType === 'full-cam' ||
        parsed.layoutType === 'game-only' ||
        parsed.layoutType === 'dual-cam'
          ? parsed.layoutType
          : 'cam-corner';
      const validQuad =
        parsed.quadrant === 'top-left' ||
        parsed.quadrant === 'top-right' ||
        parsed.quadrant === 'bottom-left' ||
        parsed.quadrant === 'bottom-right'
          ? parsed.quadrant
          : 'top-left';

      const clampBox = (
        l?: number,
        t?: number,
        w?: number,
        h?: number,
        maxSize = 55
      ) =>
        typeof w === 'number' && w > 4
          ? {
              left: Math.max(0, Math.min(92, l ?? 2)),
              top: Math.max(0, Math.min(92, t ?? 4)),
              width: Math.max(10, Math.min(maxSize, w)),
              height: Math.max(10, Math.min(96, h ?? 32)),
            }
          : undefined;

      return res.json({
        available: true,
        layout: {
          layoutType,
          quadrant: layoutType === 'cam-corner' ? validQuad : undefined,
          cameraBox:
            layoutType === 'cam-corner'
              ? clampBox(parsed.cameraLeft, parsed.cameraTop, parsed.cameraWidth, parsed.cameraHeight, 55)
              : layoutType === 'dual-cam'
                ? clampBox(parsed.cameraLeft, parsed.cameraTop, parsed.cameraWidth, parsed.cameraHeight, 95) || {
                    left: 0,
                    top: 4,
                    width: 50,
                    height: 92,
                  }
                : undefined,
          secondaryCameraBox:
            layoutType === 'dual-cam'
              ? clampBox(
                  parsed.secondaryCameraLeft,
                  parsed.secondaryCameraTop,
                  parsed.secondaryCameraWidth,
                  parsed.secondaryCameraHeight,
                  95
                ) || {
                  left: 50,
                  top: 4,
                  width: 50,
                  height: 92,
                }
              : undefined,
          gameFocus: {
            x: Math.max(10, Math.min(90, parsed.gameFocusX ?? 50)),
            y: Math.max(10, Math.min(90, parsed.gameFocusY ?? 50)),
          },
          engine: 'gemini-vision',
          reason: parsed.reason || 'Encuadre detectado con Gemini Vision',
        },
      });
    } catch (err: unknown) {
      return res.status(500).json({
        available: false,
        error: err instanceof Error ? err.message : 'Error analizando encuadre con Gemini.',
      });
    }
  });

  app.post('/api/analyze-clip-title', async (req, res) => {
    try {
      const {
        serverClipId,
        fallbackTitle,
        selectionReason,
        sourceTitle,
        criteria = 'auto',
      } = req.body as {
        serverClipId?: string;
        fallbackTitle?: string;
        selectionReason?: string;
        sourceTitle?: string;
        criteria?: 'auto' | 'chat' | 'reactions' | 'action' | 'talk';
      };

      const clipPath = serverClipId ? resolveCachedClipPath(serverClipId) : null;
      if (!clipPath) {
        return res.status(404).json({ ok: false, error: 'Clip no encontrado.' });
      }

      const meta = await probeVideoSummary(clipPath);
      const safeDur = Math.max(2, meta.duration || 15);
      const cleanFallback = sanitizeClipTopicTitle(fallbackTitle, 'Momento destacado');
      const cleanSource = sanitizeClipTopicTitle(sourceTitle, '');

      const sig = await analyzeClipSignals(
        clipPath,
        0,
        Math.min(26, safeDur),
        meta.hasAudio
      ).catch(() => null);

      const signalReason = (() => {
        if (selectionReason && selectionReason.trim().length > 8) return selectionReason.trim();
        if (!sig) return 'Momento destacado seleccionado automáticamente';
        const speechPct = Math.round(sig.speechRatio * 100);
        const parts: string[] = [];
        if (sig.spikeDb >= 6) parts.push(`pico +${Math.round(sig.spikeDb)} dB`);
        if (meta.hasAudio) parts.push(`${speechPct}% voz/audio activo`);
        if (sig.sceneCount > 0) parts.push(`${sig.sceneCount} cambios visuales`);
        let label = 'Momento destacado';
        if (criteria === 'chat') label = 'Chat en llamas';
        else if (criteria === 'reactions' || sig.spikeDb >= 14) label = 'Reacción intensa';
        else if (criteria === 'action' || sig.sceneCount >= 4) label = 'Acción y ritmo visual';
        else if (criteria === 'talk' || speechPct >= 70) label = 'Charla / comentario clave';
        return parts.length > 0 ? `${label}: ${parts.join(' · ')}` : label;
      })();

      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        return res.json({
          ok: true,
          title: cleanFallback,
          reason: signalReason,
          engine: 'signals',
        });
      }

      const marks = [safeDur * 0.18, safeDur * 0.52, safeDur * 0.82].map((t) =>
        Math.max(0.1, Math.min(safeDur - 0.1, t))
      );

      const [frames, audioOut] = await Promise.all([
        Promise.all(
          marks.map(async (mark) => {
            const out = await runExecBuffer('ffmpeg', [
              '-hide_banner',
              '-loglevel',
              'error',
              '-ss',
              mark.toFixed(2),
              '-i',
              clipPath,
              '-frames:v',
              '1',
              '-vf',
              'scale=320:-2',
              '-q:v',
              '6',
              '-f',
              'image2',
              'pipe:1',
            ]);
            return out.code === 0 && out.buffer.length > 0 ? out.buffer : null;
          })
        ),
        meta.hasAudio
          ? runExecBuffer(
              'ffmpeg',
              [
                '-hide_banner',
                '-loglevel',
                'error',
                '-ss',
                Math.max(0, safeDur > 20 ? safeDur * 0.1 : 0).toFixed(2),
                '-t',
                String(Math.min(18, safeDur)),
                '-i',
                clipPath,
                '-vn',
                '-ac',
                '1',
                '-ar',
                '16000',
                '-b:a',
                '32k',
                '-f',
                'mp3',
                'pipe:1',
              ],
              25_000
            )
          : Promise.resolve({ code: 1, buffer: Buffer.alloc(0) }),
      ]);

      const parts: Array<
        { inlineData: { mimeType: string; data: string } } | { text: string }
      > = [];

      for (const frame of frames) {
        if (frame) {
          parts.push({
            inlineData: {
              mimeType: 'image/jpeg',
              data: frame.toString('base64'),
            },
          });
        }
      }

      if (audioOut.code === 0 && audioOut.buffer.length > 0 && audioOut.buffer.length < 4 * 1024 * 1024) {
        parts.push({
          inlineData: {
            mimeType: 'audio/mp3',
            data: audioOut.buffer.toString('base64'),
          },
        });
      }

      if (parts.length === 0) {
        return res.json({
          ok: true,
          title: cleanFallback,
          reason: signalReason,
          engine: 'signals',
        });
      }

      const criteriaHint =
        criteria === 'chat'
          ? 'Se priorizó porque el chat del directo explotó en ese instante.'
          : criteria === 'reactions'
            ? 'Se priorizó por reacción intensa.'
            : criteria === 'action'
              ? 'Se priorizó por acción visual y ritmo.'
              : criteria === 'talk'
                ? 'Se priorizó por comentario o diálogo destacado.'
                : 'Se priorizó en modo balanceado.';

      const chatEvidenceHint =
        selectionReason && /chat/i.test(selectionReason)
          ? `Señal del chat en ese momento: "${selectionReason}".`
          : '';

      parts.push({
        text: [
          'Observa estos fotogramas y escucha el audio de un clip corto extraído de un directo o video.',
          cleanSource ? `Contexto del video original: "${cleanSource}".` : '',
          criteriaHint,
          chatEvidenceHint,
          'Actúa como editor experto en retención viral para YouTube Shorts, TikTok y Reels y genera:',
          '1) "title": Un título gancho de alto impacto en español (4 a 9 palabras, máximo 56 caracteres) fiel al contenido real del clip, diseñado para generar curiosidad y clics sin mentir. Prohibido usar emojis, comandos tipo !redes, hashtags, marcas de tiempo como "Momento 14:22" o nombres genéricos.',
          '2) "description": Una descripción persuasiva de 2 líneas en español (máximo 220 caracteres, sin hashtags ni emojis excesivos) con un gancho fuerte + pregunta breve para invitar comentarios.',
          '3) "reason": Una sola frase breve en español (máximo 110 caracteres) explicando qué hace interesante a este momento y, si el chat explotó, menciónalo brevemente.',
        ]
          .filter(Boolean)
          .join(' '),
      });

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              description: { type: Type.STRING },
              reason: { type: Type.STRING },
            },
            required: ['title', 'description', 'reason'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        title?: string;
        description?: string;
        reason?: string;
      };

      const finalTitle = sanitizeClipTopicTitle(parsed.title, cleanFallback);
      const finalDescription =
        typeof parsed.description === 'string' && parsed.description.trim().length > 8
          ? parsed.description.trim().slice(0, 260)
          : undefined;
      const finalReason =
        typeof parsed.reason === 'string' && parsed.reason.trim().length > 6
          ? parsed.reason.trim().slice(0, 120)
          : signalReason;

      return res.json({
        ok: true,
        title: finalTitle,
        description: finalDescription,
        reason: finalReason,
        engine: 'gemini',
      });
    } catch {
      const cleanFallback = sanitizeClipTopicTitle(
        (req.body as { fallbackTitle?: string })?.fallbackTitle,
        'Momento destacado'
      );
      const fallbackReason =
        (req.body as { selectionReason?: string })?.selectionReason ||
        'Momento destacado detectado automáticamente';
      return res.json({
        ok: true,
        title: cleanFallback,
        reason: fallbackReason,
        engine: 'fallback',
      });
    }
  });

  app.post('/api/ai/optimize-copy', async (req, res) => {
    try {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        return res.status(503).json({
          ok: false,
          error:
            'Configura GEMINI_API_KEY en Settings > Secrets para optimizar títulos y descripciones con IA.',
        });
      }

      const {
        serverClipId,
        renderedClipId,
        currentTitle,
        currentDescription,
        selectionReason,
        platform = 'youtube',
        tone = 'viral',
      } = (req.body || {}) as {
        serverClipId?: string;
        renderedClipId?: string;
        currentTitle?: string;
        currentDescription?: string;
        selectionReason?: string;
        platform?: 'youtube' | 'tiktok' | 'facebook';
        tone?: 'viral' | 'curiosity' | 'direct';
      };

      const cleanClipPath =
        (serverClipId && resolveCachedClipPath(serverClipId)) ||
        (renderedClipId && resolveCachedClipPath(renderedClipId)) ||
        null;

      const parts: Array<
        { inlineData: { mimeType: string; data: string } } | { text: string }
      > = [];

      if (cleanClipPath) {
        try {
          const meta = await probeVideoSummary(cleanClipPath);
          const safeDur = Math.max(2, meta.duration || 15);
          const marks = [safeDur * 0.25, safeDur * 0.72].map((t) =>
            Math.max(0.1, Math.min(safeDur - 0.1, t))
          );
          const [frames, audioOut] = await Promise.all([
            Promise.all(
              marks.map(async (mark) => {
                const out = await runExecBuffer('ffmpeg', [
                  '-hide_banner',
                  '-loglevel',
                  'error',
                  '-ss',
                  mark.toFixed(2),
                  '-i',
                  cleanClipPath,
                  '-frames:v',
                  '1',
                  '-vf',
                  'scale=320:-2',
                  '-q:v',
                  '6',
                  '-f',
                  'image2',
                  'pipe:1',
                ]);
                return out.code === 0 && out.buffer.length > 0 ? out.buffer : null;
              })
            ),
            meta.hasAudio
              ? runExecBuffer(
                  'ffmpeg',
                  [
                    '-hide_banner',
                    '-loglevel',
                    'error',
                    '-t',
                    String(Math.min(14, safeDur)),
                    '-i',
                    cleanClipPath,
                    '-vn',
                    '-ac',
                    '1',
                    '-ar',
                    '16000',
                    '-b:a',
                    '32k',
                    '-f',
                    'mp3',
                    'pipe:1',
                  ],
                  20_000
                )
              : Promise.resolve({ code: 1, buffer: Buffer.alloc(0) }),
          ]);

          for (const frame of frames) {
            if (frame) {
              parts.push({
                inlineData: { mimeType: 'image/jpeg', data: frame.toString('base64') },
              });
            }
          }
          if (
            audioOut.code === 0 &&
            audioOut.buffer.length > 0 &&
            audioOut.buffer.length < 3 * 1024 * 1024
          ) {
            parts.push({
              inlineData: {
                mimeType: 'audio/mp3',
                data: audioOut.buffer.toString('base64'),
              },
            });
          }
        } catch {
          // continue with text context if frame extraction fails
        }
      }

      const platformInstruction =
        platform === 'tiktok'
          ? 'Optimiza para TikTok: gancho inmediato en la primera frase que detenga el scroll.'
          : platform === 'facebook'
            ? 'Optimiza para Facebook Reels: título cercano y descripción conversacional que invite a comentar y compartir.'
            : 'Optimiza para YouTube Shorts: título con alto CTR (máximo 78 caracteres sin contar #Shorts) y descripción clara que refuerce la retención.';

      const toneInstruction =
        tone === 'curiosity'
          ? 'Enfoque de intriga y sorpresa sin hacer spam ni mentir sobre lo que ocurre.'
          : tone === 'direct'
            ? 'Enfoque directo, limpio y contundente al grano.'
            : 'Enfoque viral de alto impacto emocional y dinamismo.';

      parts.push({
        text: [
          'Mejora el título y la descripción de este clip en español para lograr máximo impacto y retención.',
          platformInstruction,
          toneInstruction,
          currentTitle ? `Título actual: "${String(currentTitle).slice(0, 120)}".` : '',
          currentDescription
            ? `Descripción actual: "${String(currentDescription).slice(0, 400)}".`
            : '',
          selectionReason
            ? `Por qué destacó este clip: "${String(selectionReason).slice(0, 200)}".`
            : '',
          'Reglas obligatorias:',
          '- Devuelve "title" (máximo 78 caracteres, sin hashtags ni #Shorts, directo y llamativo).',
          '- Devuelve "description" (2 a 3 líneas cortas en español, máximo 260 caracteres, SIN hashtags al final porque la app agrega los hashtags personalizados del usuario automáticamente).',
          '- Fiel al contenido real del video/audio.',
        ]
          .filter(Boolean)
          .join(' '),
      });

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              description: { type: Type.STRING },
            },
            required: ['title', 'description'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        title?: string;
        description?: string;
      };

      const optimizedTitle = String(parsed.title || currentTitle || 'Momento épico')
        .replace(/#shorts?\b/gi, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 82);
      const optimizedDescription = String(
        parsed.description || currentDescription || selectionReason || ''
      )
        .replace(/(?:^|\s)#[a-zA-Z0-9_\u00C0-\u024F]+/g, ' ')
        .replace(/[ \t]{2,}/g, ' ')
        .trim()
        .slice(0, 320);

      return res.json({
        ok: true,
        title: optimizedTitle,
        description: optimizedDescription,
      });
    } catch (err: unknown) {
      return res.status(500).json({
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'No se pudo optimizar el título y la descripción con IA.',
      });
    }
  });

  app.post('/api/transcribe', async (req, res) => {
    try {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        return res.status(500).json({
          error:
            'Falta configurar GEMINI_API_KEY en el servidor (Settings > Secrets).',
        });
      }

      const { audioBase64, mimeType, duration, language } = req.body as {
        audioBase64?: string;
        mimeType?: string;
        duration?: number;
        language?: string;
      };

      if (!audioBase64 || !mimeType) {
        return res.status(400).json({
          error: 'Se requiere audioBase64 y mimeType para generar subtítulos.',
        });
      }

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const targetLang = language || 'el idioma original hablado (prioriza español si se habla español)';
      const prompt = [
        `Transcribe con exactitud la voz hablada de este audio en ${targetLang}.`,
        'Devuelve cada frase corta (máximo 4 a 6 palabras por línea, ideal para subtítulos de clips verticales/horizontales) con su marca de tiempo exacta en este formato por línea:',
        '[MM:SS.d - MM:SS.d] Texto hablado',
        'Ejemplo:',
        '[00:00.0 - 00:02.4] ¡Qué jugada increíble acabamos de hacer!',
        '[00:02.4 - 00:04.8] Mira justo en la esquina.',
        'No agregues explicaciones ni markdown, solo las líneas con marcas de tiempo.',
      ].join('\n');

      const response = await ai.models.generateContent({
        model: 'gemini-3.5-transcribe',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: audioBase64,
              },
            },
            { text: prompt },
          ],
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        return res.status(422).json({
          error: 'No se detectó voz clara en el audio proporcionado.',
        });
      }

      const cues = buildSubtitleCues(rawText, Number(duration) || 12);
      return res.json({
        rawText,
        cues,
      });
    } catch (err: unknown) {
      console.error('Error in /api/transcribe:', err);
      const message =
        err instanceof Error ? err.message : 'Error al transcribir el audio.';
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/convert-media-chunk', async (req, res) => {
    const uploadId = String(req.headers['x-upload-id'] || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const rawNameHeader = String(req.headers['x-file-name'] || 'upload.bin');
    let originalName = 'upload.bin';
    try {
      originalName = decodeURIComponent(rawNameHeader);
    } catch {
      originalName = rawNameHeader;
    }
    const rawExt = path.extname(originalName).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12) || '.bin';
    if (!uploadId) {
      return res.status(400).json({ error: 'Falta x-upload-id.' });
    }

    let entry = pendingChunks.get(uploadId);
    if (!entry) {
      entry = {
        path: path.join(os.tmpdir(), `capaclip-chunk-${uploadId}${rawExt}`),
        createdAt: Date.now(),
      };
      pendingChunks.set(uploadId, entry);
    }

    try {
      await new Promise<void>((resolve, reject) => {
        const ws = fs.createWriteStream(entry!.path, { flags: 'a' });
        let settled = false;
        const fail = (e: Error) => {
          if (settled) return;
          settled = true;
          ws.destroy();
          reject(e);
        };
        req.on('aborted', () => fail(new Error('Fragmento cancelado.')));
        req.on('error', fail);
        ws.on('error', fail);
        ws.on('finish', () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        });
        req.pipe(ws);
      });
      return res.json({ ok: true });
    } catch (err) {
      pendingChunks.delete(uploadId);
      fs.promises.unlink(entry.path).catch(() => {});
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Error al recibir fragmento.',
      });
    }
  });

  app.post('/api/convert-media', async (req, res) => {
    const rawNameHeader = String(req.headers['x-file-name'] || 'upload.bin');
    let originalName = 'upload.bin';
    try {
      originalName = decodeURIComponent(rawNameHeader);
    } catch {
      originalName = rawNameHeader;
    }
    const kind = req.headers['x-media-kind'] === 'audio' ? 'audio' : 'video';
    const rawExt = path.extname(originalName).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12) || '.bin';
    const uploadId = String(req.headers['x-upload-id'] || '').replace(/[^a-zA-Z0-9_-]/g, '');

    const jobId = crypto.randomUUID();
    const chunkEntry = uploadId ? pendingChunks.get(uploadId) : undefined;
    if (uploadId) pendingChunks.delete(uploadId);

    const inputPath = chunkEntry?.path || path.join(os.tmpdir(), `capaclip-in-${jobId}${rawExt}`);
    const outputExt = kind === 'audio' ? '.m4a' : '.mp4';
    const outputPath = path.join(os.tmpdir(), `capaclip-out-${jobId}${outputExt}`);

    const cleanup = () => {
      fs.promises.unlink(inputPath).catch(() => {});
      fs.promises.unlink(outputPath).catch(() => {});
    };

    const runCmd = (bin: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> =>
      new Promise((resolve) => {
        const proc = spawn(bin, args);
        let stdout = '';
        let stderr = '';
        proc.stdout.on('data', (d) => {
          stdout += d.toString();
        });
        proc.stderr.on('data', (d) => {
          if (stderr.length < 8000) stderr += d.toString();
        });
        proc.on('error', (err) => {
          resolve({ code: 1, stdout, stderr: err.message });
        });
        proc.on('close', (code) => {
          resolve({ code: code ?? 1, stdout, stderr });
        });
      });

    const hasValidOutput = () => {
      try {
        return fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0;
      } catch {
        return false;
      }
    };

    try {
      if (!chunkEntry) {
        const MAX_UPLOAD_BYTES = 600 * 1024 * 1024;
        await new Promise<void>((resolve, reject) => {
          let received = 0;
          let settled = false;
          const ws = fs.createWriteStream(inputPath);

          const fail = (err: Error) => {
            if (settled) return;
            settled = true;
            ws.destroy();
            reject(err);
          };

          req.on('data', (chunk: Buffer) => {
            received += chunk.length;
            if (received > MAX_UPLOAD_BYTES) {
              req.destroy();
              fail(new Error('El archivo supera el límite máximo permitido (600 MB).'));
            }
          });
          req.on('aborted', () => fail(new Error('Subida cancelada por el cliente.')));
          req.on('error', (e) => fail(e));
          ws.on('error', (e) => fail(e));
          ws.on('finish', () => {
            if (!settled) {
              settled = true;
              resolve();
            }
          });
          req.pipe(ws);
        });
      }

      if (!fs.existsSync(inputPath) || fs.statSync(inputPath).size === 0) {
        cleanup();
        return res.status(400).json({ error: 'El archivo recibido está vacío.' });
      }

      const probe = await runCmd('ffprobe', [
        '-v',
        'quiet',
        '-print_format',
        'json',
        '-show_streams',
        '-show_format',
        inputPath,
      ]);

      interface ProbeStream {
        codec_type?: string;
        codec_name?: string;
        pix_fmt?: string;
        width?: number;
        height?: number;
      }

      let streams: ProbeStream[] = [];
      if (probe.code === 0 && probe.stdout) {
        try {
          const parsed = JSON.parse(probe.stdout) as { streams?: ProbeStream[] };
          streams = parsed.streams || [];
        } catch {
          streams = [];
        }
      }

      if (kind === 'audio') {
        const audioConv = await runCmd('ffmpeg', [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-i',
          inputPath,
          '-vn',
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-ar',
          '44100',
          '-ac',
          '2',
          '-movflags',
          '+faststart',
          outputPath,
        ]);
        if (audioConv.code !== 0 || !hasValidOutput()) {
          cleanup();
          return res.status(422).json({
            error: 'No se pudo convertir el archivo de audio a un formato compatible.',
          });
        }
      } else {
        const vStream = streams.find((s) => s.codec_type === 'video');
        const aStream = streams.find((s) => s.codec_type === 'audio');

        if (streams.length > 0 && !vStream) {
          cleanup();
          return res.status(422).json({
            error: 'Este archivo solo contiene audio y no tiene pista de video.',
          });
        }

        const canCopyVideo =
          vStream?.codec_name === 'h264' &&
          (vStream.pix_fmt === 'yuv420p' || vStream.pix_fmt === 'yuvj420p') &&
          typeof vStream.width === 'number' &&
          typeof vStream.height === 'number' &&
          vStream.width > 0 &&
          vStream.height > 0 &&
          vStream.width % 2 === 0 &&
          vStream.height % 2 === 0;

        let convertedOk = false;

        // Tier 1: Ultra-fast lossless remux if already H.264 yuv420p
        if (canCopyVideo) {
          const copyArgs = [
            '-hide_banner',
            '-loglevel',
            'error',
            '-y',
            '-i',
            inputPath,
            '-map',
            '0:V:0',
            '-map',
            '0:a:0?',
            '-c:v',
            'copy',
            ...(aStream?.codec_name === 'aac'
              ? ['-c:a', 'copy']
              : ['-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2']),
            '-movflags',
            '+faststart',
            outputPath,
          ];
          const remuxRes = await runCmd('ffmpeg', copyArgs);
          if (remuxRes.code === 0 && hasValidOutput()) {
            convertedOk = true;
          }
        }

        // Tier 2: Standard universal H.264 + AAC transcode preserving source timestamps
        if (!convertedOk) {
          const t2 = await runCmd('ffmpeg', [
            '-hide_banner',
            '-loglevel',
            'error',
            '-y',
            '-i',
            inputPath,
            '-map',
            '0:V:0?',
            '-map',
            '0:a:0?',
            '-vf',
            "scale='min(1920,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1,format=yuv420p",
            '-c:v',
            'libx264',
            '-preset',
            'superfast',
            '-crf',
            '22',
            '-c:a',
            'aac',
            '-b:a',
            '160k',
            '-ar',
            '44100',
            '-ac',
            '2',
            '-movflags',
            '+faststart',
            '-max_muxing_queue_size',
            '2048',
            outputPath,
          ]);
          if (t2.code === 0 && hasValidOutput()) {
            convertedOk = true;
          } else {
            // Tier 3: Aggressive recovery (constant 30fps, ignore corrupt frames, fallback v:0)
            const t3 = await runCmd('ffmpeg', [
              '-hide_banner',
              '-loglevel',
              'error',
              '-y',
              '-err_detect',
              'ignore_err',
              '-fflags',
              '+genpts+igndts+discardcorrupt',
              '-i',
              inputPath,
              '-map',
              '0:v:0',
              '-map',
              '0:a:0?',
              '-vf',
              "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1,format=yuv420p",
              '-r',
              '30',
              '-c:v',
              'libx264',
              '-preset',
              'ultrafast',
              '-crf',
              '23',
              '-c:a',
              'aac',
              '-b:a',
              '128k',
              '-ar',
              '44100',
              '-ac',
              '2',
              '-movflags',
              '+faststart',
              '-max_muxing_queue_size',
              '4096',
              outputPath,
            ]);
            if (t3.code === 0 && hasValidOutput()) {
              convertedOk = true;
            } else {
              // Tier 4: Video-only recovery if broken/exotic audio stream prevented muxing
              const t4 = await runCmd('ffmpeg', [
                '-hide_banner',
                '-loglevel',
                'error',
                '-y',
                '-err_detect',
                'ignore_err',
                '-fflags',
                '+genpts+igndts+discardcorrupt',
                '-i',
                inputPath,
                '-map',
                '0:v:0',
                '-an',
                '-vf',
                "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1,format=yuv420p",
                '-r',
                '30',
                '-c:v',
                'libx264',
                '-preset',
                'ultrafast',
                '-crf',
                '23',
                '-movflags',
                '+faststart',
                '-max_muxing_queue_size',
                '4096',
                outputPath,
              ]);
              if (t4.code === 0 && hasValidOutput()) {
                convertedOk = true;
              } else {
                const reason = (t4.stderr || t3.stderr || t2.stderr).replace(/\s+/g, ' ').trim();
                console.warn('FFmpeg transcode failed:', reason || 'unknown error');
              }
            }
          }
        }

        if (!convertedOk) {
          cleanup();
          return res.status(422).json({
            error: 'No se pudo convertir este video. Verifica que el archivo no esté dañado.',
          });
        }
      }

      const stat = await fs.promises.stat(outputPath);
      res.setHeader('Content-Type', kind === 'audio' ? 'audio/mp4' : 'video/mp4');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Cache-Control', 'no-store');

      const rs = fs.createReadStream(outputPath);
      rs.on('error', () => cleanup());
      res.on('close', () => cleanup());
      res.on('finish', () => cleanup());
      rs.pipe(res);
    } catch (err: unknown) {
      cleanup();
      const message =
        err instanceof Error ? err.message : 'Error al procesar el archivo de video.';
      if (!res.headersSent) {
        return res.status(500).json({ error: message });
      }
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vitePromise = createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: process.env.DISABLE_HMR === 'true' ? null : undefined,
      },
      appType: 'spa',
    }).catch((err) => {
      console.error('Failed to initialize Vite dev middleware:', err);
      process.exit(1);
    });

    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const vite = await vitePromise;
        const result = await vite.transformRequest('/@vite/client');
        if (!result?.code) return next();
        const patched = result.code.replace(
          /transport\.connect\([^;]*\);/g,
          '/* HMR WebSocket disabled in preview */'
        );
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        return res.send(patched);
      } catch {
        return next();
      }
    });

    app.use(async (req, res, next) => {
      const vite = await vitePromise;
      return vite.middlewares(req, res, next);
    });
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CapaClip server running at http://localhost:${PORT} (listening on 0.0.0.0:${PORT})`);
  });
}

createServer();
