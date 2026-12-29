/**
 * BitChord HTTP Source Addon - Citrus Lossless
 * Author: Asphyx
 * Platform: Cloudflare Workers (Module Worker)
 */

const BASE_URL = "https://tracks.monochrome.st";
const SEARCH_PATH = "/search";
const SEARCH_PARAM = "q";
const TRACK_PATH = "/track/";

const OWNER = "Asphyx";
const CHECK_VALID_LOSSLESS = 0;
const ALLOW_DOWNLOADS = 1;
const MEDIA_TTL_SECONDS = 3600;

const MANIFEST = {
  id: "dev.asphyx.citrus",
  name: "Citrus Lossless",
  version: "2.4.1-native",
  author: OWNER,
  owner: OWNER,
  description: "Citrus Lossless - Powered By Monochrome (FLAC / Lossless / Hi-Res)",
  resources: ["search", "stream"],
  allowDownloads: ALLOW_DOWNLOADS,
  checkValidLossless: CHECK_VALID_LOSSLESS,
  qualities: ["FLAC", "Lossless", "Hi-Res"],
  bitchordAuth: true,
};

const UPSTREAM_HEADERS = {
  Origin: "https://monochrome.st",
  Referer: "https://monochrome.st/",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept: "*/*",
  "Accept-Language": "en-US,en;q=0.9",
  Connection: "keep-alive",
  "Sec-Fetch-Dest": "audio",
  "Sec-Fetch-Mode": "no-cors",
  "Sec-Fetch-Site": "same-site",
};

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS, HEAD",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Expose-Headers":
    "Content-Length, Content-Range, Accept-Ranges, Content-Type",
};

// Helpers

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...CORS_HEADERS,
      ...extra,
    },
  });
}

function errorResponse(status, message, extra = {}) {
  return json({ error: message, status }, status, extra);
}

class UpstreamError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function upstreamFetch(url, extraHeaders = {}, retry = true) {
  let res;
  try {
    res = await fetch(url, {
      headers: { ...UPSTREAM_HEADERS, ...extraHeaders },
      cf: { cacheTtl: 0 },
    });
  } catch {
    throw new UpstreamError(502, "Gagal konek ke upstream");
  }

  if (res.status === 429) {
    if (res.body) res.body.cancel();
    if (retry) {
      await new Promise((r) => setTimeout(r, 1500));
      return upstreamFetch(url, extraHeaders, false);
    }
    throw new UpstreamError(429, "Rate limit");
  }
  if (res.status === 403 || res.status === 401) {
    if (res.body) res.body.cancel();
    throw new UpstreamError(res.status, "Akses ditolak");
  }
  return res;
}

async function readFirstBytes(res, n) {
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  while (total < n) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  await reader.cancel();
  const out = new Uint8Array(Math.min(total, n));
  let off = 0;
  for (const c of chunks) {
    const take = Math.min(c.length, n - off);
    out.set(c.subarray(0, take), off);
    off += take;
    if (off >= n) break;
  }
  return out;
}

function sniffAudio(b) {
  if (
    b.length >= 4 &&
    b[0] === 0x66 &&
    b[1] === 0x4c &&
    b[2] === 0x61 &&
    b[3] === 0x43
  ) {
    const info = {
      codec: "flac",
      container: "flac",
      format: "flac",
      ext: ".flac",
    };
    if (b.length >= 22 && (b[4] & 0x7f) === 0) {
      const o = 8;
      const sr = (b[o + 10] << 12) | (b[o + 11] << 4) | (b[o + 12] >> 4);
      const bd = (((b[o + 12] & 1) << 4) | (b[o + 13] >> 4)) + 1;
      if (sr >= 8000 && sr <= 768000) info.sampleRate = sr;
      if (bd >= 8 && bd <= 32) info.bitDepth = bd;
    }
    return info;
  }
  if (
    (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) ||
    (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)
  ) {
    return { codec: "mp3", format: "mp3", ext: ".mp3" };
  }
  if (
    b.length >= 8 &&
    b[4] === 0x66 &&
    b[5] === 0x74 &&
    b[6] === 0x79 &&
    b[7] === 0x70
  ) {
    return { format: "m4a", ext: ".m4a" };
  }
  return null;
}

function qualityLabel(info) {
  if (info.codec === "flac") {
    const parts = [];
    if (info.bitDepth) parts.push(info.bitDepth + "-bit");
    if (info.sampleRate) parts.push(info.sampleRate / 1000 + " kHz");
    return "Lossless" + (parts.length ? " - " + parts.join(" / ") : "");
  }
  return String(info.format || "audio").toUpperCase();
}

const enc = new TextEncoder();

function toBase64Url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return toBase64Url(
    new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(msg))),
  );
}

async function signedQuery(env, id) {
  if (!env || !env.MEDIA_SECRET) return "";
  const exp = Math.floor(Date.now() / 1000) + MEDIA_TTL_SECONDS;
  return "?exp=" + exp + "&sig=" + await hmac(env.MEDIA_SECRET, id + "." + exp);
}

async function mediaAllowed(env, id, url) {
  if (!env || !env.MEDIA_SECRET) return true;
  const exp = url.searchParams.get("exp") || "";
  const sig = url.searchParams.get("sig") || "";
  if (!/^\d+$/.test(exp) || Number(exp) < Date.now() / 1000) return false;
  const want = await hmac(env.MEDIA_SECRET, id + "." + exp);
  if (want.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) {
    diff |= want.charCodeAt(i) ^ sig.charCodeAt(i);
  }
  return diff === 0;
}

function mapTrack(t, origin) {
  const id = String(t.trackId || t.id || "");
  const artists =
    Array.isArray(t.artistNames) && t.artistNames.length
      ? t.artistNames
      : t.artists
        ? t.artists.map((a) => a.name)
        : [];
  const ms = Number(t.duration) || 0;
  return {
    id,
    title: t.title || "",
    artist: artists.join(", ") || undefined,
    album: t.albumTitle || undefined,
    duration: ms ? ms / 1000 : undefined,
    artworkURL: t.artwork
      ? origin + "/art?u=" + encodeURIComponent(t.artwork)
      : undefined,
    format: "flac",
    audioQuality: "LOSSLESS",
    playable: t.playable === false ? false : undefined,
  };
}

// Handlers

async function handleSearch(url, origin) {
  const q = (url.searchParams.get("q") || "").trim();
  if (!q) return errorResponse(400, "Parameter q kosong");

  const target = new URL(BASE_URL + SEARCH_PATH);
  target.searchParams.set(SEARCH_PARAM, q);

  const res = await upstreamFetch(target.toString());
  if (!res.ok) throw new UpstreamError(res.status, "Gagal search");

  const body = await res.json();
  const items = body.tracks || (body.data && body.data.items) || body.items || [];
  const tracks = items
    .map((t) => mapTrack(t, origin))
    .filter((t) => t.id && t.title && t.playable !== false);

  return json({ tracks });
}

async function handleStream(url, origin, env) {
  const id = decodeURIComponent(url.pathname.slice("/stream/".length)).trim();
  const res = await upstreamFetch(
    BASE_URL + TRACK_PATH + encodeURIComponent(id),
    { Range: "bytes=0-63" },
  );
  if (!res.ok && res.status !== 206)
    throw new UpstreamError(res.status, "Gagal ambil audio");

  const bytes = await readFirstBytes(res, 64);
  const info = sniffAudio(bytes);
  if (!info) throw new UpstreamError(502, "Format tidak dikenali");

  const mediaUrl = origin + "/media/" + encodeURIComponent(id) + info.ext + await signedQuery(env, id);
  return json({
    url: mediaUrl,
    format: info.format,
    quality: qualityLabel(info),
    container: info.container,
    manifest: "none",
    encrypted: false,
    ...(info.codec && { codec: info.codec }),
    ...(info.sampleRate && { sampleRate: info.sampleRate }),
    ...(info.bitDepth && { bitDepth: info.bitDepth }),
  });
}

async function handleMedia(request, url, env) {
  const raw = decodeURIComponent(url.pathname.slice("/media/".length));
  const id = raw.replace(/\.[A-Za-z0-9]{2,5}$/, "").trim();

  if (!(await mediaAllowed(env, id, url)))
    return errorResponse(403, "URL expired");

  const fwd = {};
  const range = request.headers.get("Range");
  if (range) fwd.Range = range;

  const audio = await upstreamFetch(
    BASE_URL + TRACK_PATH + encodeURIComponent(id),
    fwd,
  );
  if (!audio.ok && audio.status !== 206)
    throw new UpstreamError(audio.status, "Gagal stream");

  const headers = new Headers(CORS_HEADERS);
  for (const h of [
    "Content-Type",
    "Content-Length",
    "Content-Range",
    "Accept-Ranges",
  ]) {
    const v = audio.headers.get(h);
    if (v) headers.set(h, v);
  }
  headers.set("Accept-Ranges", "bytes");
  headers.set("Cache-Control", "no-store");

  const ext = (raw.match(/\.([A-Za-z0-9]{2,5})$/) || [])[1];
  const map = { flac: "audio/flac", mp3: "audio/mpeg", m4a: "audio/mp4" };
  if (ext && map[ext.toLowerCase()])
    headers.set("Content-Type", map[ext.toLowerCase()]);

  if (request.method === "HEAD") {
    if (audio.body) audio.body.cancel();
    return new Response(null, { status: audio.status, headers });
  }

  return new Response(audio.body, { status: audio.status, headers });
}

async function handleArt(url, ctx) {
  let target;
  try {
    target = new URL(url.searchParams.get("u") || "");
  } catch {
    return errorResponse(400, "URL invalid");
  }
  if (target.hostname !== new URL(BASE_URL).hostname)
    return errorResponse(403, "Host tidak diizinkan");

  const cache = caches.default;
  const cacheKey = new Request(url.toString(), { method: "GET" });
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  const res = await upstreamFetch(target.toString(), { Accept: "image/*,*/*" });
  if (!res.ok) throw new UpstreamError(res.status, "Gagal ambil art");

  const headers = new Headers(CORS_HEADERS);
  headers.set("Content-Type", res.headers.get("Content-Type") || "image/jpeg");
  headers.set("Cache-Control", "public, max-age=86400");

  const response = new Response(res.body, { status: 200, headers });
  ctx.waitUntil(cache.put(cacheKey, response.clone()));
  return response;
}

// Entry point

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS")
      return new Response(null, { status: 204, headers: CORS_HEADERS });

    const url = new URL(request.url);
    const origin = url.origin;
    const path = url.pathname.replace(/\/+$/, "") || "/";

    try {
      if (path === "/" || path === "/manifest.json") return json(MANIFEST);
      if (path === "/search") return await handleSearch(url, origin);
      if (path.startsWith("/stream/"))
        return await handleStream(url, origin, env);
      if (path.startsWith("/media/")) return await handleMedia(request, url, env);
      if (path === "/art") return await handleArt(url, ctx);
      return errorResponse(404, "Not Found");
    } catch (e) {
      console.error("Worker Error:", e);
      return errorResponse(e.status || 500, e.message || "Internal Error");
    }
  },
};