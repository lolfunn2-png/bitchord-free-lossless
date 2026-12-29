/**
 * Citrus Hybrid Music Add-on
 * Sources: Audius, Jamendo (optional API client ID), Internet Archive (license-filtered FLAC)
 * Audio is labeled from the actual container signature, never assumed lossless.
 */

const OWNER = "Asphyx";
const AUDIUS_API = "https://api.audius.co/v1";
const JAMENDO_API = "https://api.jamendo.com/v3.0";
const IA_SEARCH = "https://archive.org/advancedsearch.php";
const MEDIA_TTL_SECONDS = 3600;

const MANIFEST = {
  id: "dev.asphyx.citrus",
  name: "Citrus Hybrid",
  version: "3.0.0",
  author: OWNER,
  owner: OWNER,
  description: "Citrus Hybrid - Audius, Jamendo, and license-filtered Internet Archive",
  resources: ["search", "stream"],
  allowDownloads: 0,
  checkValidLossless: 0,
  qualities: ["FLAC", "MP3", "M4A"],
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, Content-Type",
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS },
  });
}

function fail(status, message) {
  return json({ error: message, status }, status);
}

class ProviderError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function getJson(url, headers = {}) {
  const res = await fetch(url, { headers, cf: { cacheTtl: 0 } });
  if (!res.ok) throw new ProviderError(res.status, "Provider HTTP " + res.status);
  return res.json();
}

function text(v) {
  return typeof v === "string" ? v.trim() : "";
}

function audiusArtwork(t) {
  const a = t.artwork;
  if (typeof a === "string") return a;
  if (a && typeof a === "object") return a["480x480"] || a["150x150"] || a["1000x1000"] || "";
  return "";
}

async function searchAudius(q, env) {
  const u = new URL(AUDIUS_API + "/tracks/search");
  u.searchParams.set("query", q);
  u.searchParams.set("limit", "12");
  u.searchParams.set("sort_method", "relevant");
  const headers = env && env.AUDIUS_API_KEY ? { "x-api-key": env.AUDIUS_API_KEY } : {};
  const body = await getJson(u, headers);
  const rows = Array.isArray(body.data) ? body.data : [];
  return rows
    .filter(t => t && t.id && !t.is_stream_gated && t.is_streamable !== false)
    .map(t => ({
      id: "aud:" + String(t.id),
      title: text(t.title),
      artist: text(t.user && (t.user.name || t.user.handle)) || "Audius artist",
      album: text(t.album && t.album.title) || undefined,
      duration: Number(t.duration) || undefined,
      artworkURL: audiusArtwork(t) || undefined,
      format: "mp3",
      audioQuality: "MP3",
      source: "Audius",
    }))
    .filter(t => t.title);
}

async function searchJamendo(q, env) {
  const clientId = text(env && env.JAMENDO_CLIENT_ID);
  if (!clientId) return [];
  const u = new URL(JAMENDO_API + "/tracks/");
  u.searchParams.set("client_id", clientId);
  u.searchParams.set("format", "json");
  u.searchParams.set("limit", "12");
  u.searchParams.set("search", q);
  u.searchParams.set("audioformat", "flac");
  u.searchParams.set("include", "musicinfo");
  const body = await getJson(u);
  return (Array.isArray(body.results) ? body.results : [])
    .filter(t => t && t.id && t.audio)
    .map(t => ({
      id: "jam:" + String(t.id),
      title: text(t.name),
      artist: text(t.artist_name) || "Jamendo artist",
      album: text(t.album_name) || undefined,
      duration: Number(t.duration) || undefined,
      artworkURL: text(t.album_image || t.image) || undefined,
      format: "flac",
      audioQuality: "FLAC (signature checked at playback)",
      source: "Jamendo",
    }))
    .filter(t => t.title);
}

const IA_LICENSES = [
  "http://creativecommons.org/publicdomain/mark/1.0/",
  "http://creativecommons.org/publicdomain/zero/1.0/",
  "http://creativecommons.org/licenses/by/4.0/",
  "http://creativecommons.org/licenses/by-sa/4.0/",
  "http://creativecommons.org/licenses/by/3.0/",
  "http://creativecommons.org/licenses/by-sa/3.0/",
];

function iaQuery(q) {
  const safe = q.replace(/[\\/:"(){}\\[\\]^~*?]/g, " ").trim();
  const licenses = IA_LICENSES.map(x => 'licenseurl:"' + x + '"').join(" OR ");
  return '(title:(' + safe + ') OR creator:(' + safe + ')) AND mediatype:audio AND (' + licenses + ')';
}

async function searchArchive(q) {
  const u = new URL(IA_SEARCH);
  u.searchParams.set("q", iaQuery(q));
  for (const f of ["identifier", "title", "creator", "licenseurl"]) u.searchParams.append("fl[]", f);
  u.searchParams.set("rows", "8");
  u.searchParams.set("output", "json");
  const body = await getJson(u);
  const docs = body && body.response && Array.isArray(body.response.docs) ? body.response.docs : [];

  const checked = await Promise.all(docs.map(async d => {
    const identifier = text(d.identifier);
    const license = text(d.licenseurl);
    if (!identifier || !IA_LICENSES.includes(license)) return null;
    try {
      const meta = await getJson("https://archive.org/metadata/" + encodeURIComponent(identifier));
      const files = Array.isArray(meta.files) ? meta.files : [];
      const file = files.find(x => {
        const name = text(x.name);
        return name && /\\.flac$/i.test(name) && !x.private && !x.source;
      });
      if (!file) return null;
      return {
        id: "ia:" + encodeURIComponent(identifier) + ":" + encodeURIComponent(file.name),
        title: text(d.title) || identifier,
        artist: Array.isArray(d.creator) ? d.creator.join(", ") : text(d.creator) || "Internet Archive",
        duration: Number(file.length) && Number(file.bitrate) ? undefined : undefined,
        artworkURL: "https://archive.org/services/img/" + encodeURIComponent(identifier),
        format: "flac",
        audioQuality: "FLAC (signature checked at playback)",
        source: "Internet Archive",
      };
    } catch { return null; }
  }));
  return checked.filter(Boolean);
}

async function handleSearch(url, env) {
  const q = text(url.searchParams.get("q"));
  if (!q) return fail(400, "Parameter q kosong");
  const results = await Promise.allSettled([
    searchAudius(q, env),
    searchJamendo(q, env),
    searchArchive(q),
  ]);
  const tracks = [];
  for (const r of results) if (r.status === "fulfilled") tracks.push(...r.value);
  const seen = new Set();
  const unique = tracks.filter(t => {
    const k = (t.title + "|" + t.artist).toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return json({ tracks: unique, sources: {
    audius: results[0].status === "fulfilled",
    jamendo: results[1].status === "fulfilled" && !!text(env && env.JAMENDO_CLIENT_ID),
    internetArchive: results[2].status === "fulfilled",
  }});
}

function sniff(bytes) {
  if (bytes.length >= 4 && bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43)
    return { ext: "flac", mime: "audio/flac", codec: "flac", format: "flac", quality: "Lossless (FLAC)" };
  if ((bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
      (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0))
    return { ext: "mp3", mime: "audio/mpeg", codec: "mp3", format: "mp3", quality: "MP3" };
  if (bytes.length >= 8 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70)
    return { ext: "m4a", mime: "audio/mp4", format: "m4a", quality: "M4A" };
  return null;
}

function decodeIA(id) {
  const parts = id.slice(3).split(":");
  if (parts.length < 2) throw new ProviderError(400, "ID Archive tidak valid");
  return { identifier: decodeURIComponent(parts[0]), filename: decodeURIComponent(parts.slice(1).join(":")) };
}

async function resolveAudio(id, env, range) {
  if (id.startsWith("aud:")) {
    const trackId = id.slice(4);
    const headers = {};
    if (env && env.AUDIUS_API_KEY) headers["x-api-key"] = env.AUDIUS_API_KEY;
    if (range) headers.Range = range;
    return fetch(AUDIUS_API + "/tracks/" + encodeURIComponent(trackId) + "/stream", {
      headers, redirect: "follow", cf: { cacheTtl: 0 },
    });
  }

  if (id.startsWith("jam:")) {
    const clientId = text(env && env.JAMENDO_CLIENT_ID);
    if (!clientId) throw new ProviderError(503, "Jamendo belum dikonfigurasi: JAMENDO_CLIENT_ID diperlukan");
    const u = new URL(JAMENDO_API + "/tracks/file/");
    u.searchParams.set("client_id", clientId);
    u.searchParams.set("id", id.slice(4));
    u.searchParams.set("audioformat", "flac");
    u.searchParams.set("action", "stream");
    const headers = range ? { Range: range } : {};
    return fetch(u, { headers, redirect: "follow", cf: { cacheTtl: 0 } });
  }

  if (id.startsWith("ia:")) {
    const { identifier, filename } = decodeIA(id);
    const u = "https://archive.org/download/" + encodeURIComponent(identifier) + "/" + filename.split("/").map(encodeURIComponent).join("/");
    const headers = range ? { Range: range } : {};
    return fetch(u, { headers, redirect: "follow", cf: { cacheTtl: 0 } });
  }
  throw new ProviderError(400, "Sumber track tidak dikenal");
}

async function readPrefix(res, count) {
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  while (total < count) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  try { await reader.cancel(); } catch {}
  const out = new Uint8Array(Math.min(total, count));
  let offset = 0;
  for (const chunk of chunks) {
    const n = Math.min(chunk.length, count - offset);
    out.set(chunk.subarray(0, n), offset);
    offset += n;
    if (offset >= count) break;
  }
  return out;
}

async function handleStream(id, origin, env) {
  const res = await resolveAudio(id, env, "bytes=0-63");
  if (!res.ok && res.status !== 206) throw new ProviderError(res.status, "Audio tidak tersedia dari sumber ini");
  const info = sniff(await readPrefix(res, 64));
  if (!info) throw new ProviderError(415, "Format audio tidak dikenali; tidak akan diberi label lossless");
  return json({
    url: origin + "/media/" + encodeURIComponent(id) + "." + info.ext,
    format: info.format,
    quality: info.quality,
    codec: info.codec,
    container: info.format,
    manifest: "none",
    encrypted: false,
  });
}

async function handleMedia(request, id, env) {
  const range = request.headers.get("Range") || "";
  const audio = await resolveAudio(id, env, range);
  if (!audio.ok && audio.status !== 206) throw new ProviderError(audio.status, "Gagal mengambil audio");
  const headers = new Headers(CORS);
  for (const h of ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"]) {
    const v = audio.headers.get(h);
    if (v) headers.set(h, v);
  }
  headers.set("Cache-Control", "no-store");
  headers.set("Accept-Ranges", "bytes");
  if (request.method === "HEAD") {
    if (audio.body) audio.body.cancel();
    return new Response(null, { status: audio.status, headers });
  }
  return new Response(audio.body, { status: audio.status, headers });
}

async function handleArt(url) {
  let target;
  try { target = new URL(url.searchParams.get("u") || ""); }
  catch { return fail(400, "URL artwork tidak valid"); }
  const allowed = ["audius.co", "usercontent.jamendo.com", "archive.org"];
  if (!allowed.some(h => target.hostname === h || target.hostname.endsWith("." + h)))
    return fail(403, "Host artwork tidak diizinkan");
  const res = await fetch(target, { cf: { cacheTtl: 86400 } });
  if (!res.ok) return fail(res.status, "Artwork tidak tersedia");
  const headers = new Headers(CORS);
  headers.set("Content-Type", res.headers.get("Content-Type") || "image/jpeg");
  headers.set("Cache-Control", "public, max-age=86400");
  return new Response(res.body, { headers });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    try {
      if (path === "/" || path === "/manifest.json") return json(MANIFEST);
      if (path === "/search" && request.method === "GET") return await handleSearch(url, env);
      if (path === "/art" && request.method === "GET") return await handleArt(url);
      if (path.startsWith("/stream/") && request.method === "GET") {
        const id = decodeURIComponent(path.slice("/stream/".length));
        return await handleStream(id, url.origin, env);
      }
      if (path.startsWith("/media/") && (request.method === "GET" || request.method === "HEAD")) {
        const raw = decodeURIComponent(path.slice("/media/".length));
        const id = raw.replace(/\.(flac|mp3|m4a)$/i, "");
        return await handleMedia(request, id, env);
      }
      return fail(404, "Not Found");
    } catch (e) {
      console.error("Citrus error:", e);
      return fail(e.status || 502, e.message || "Provider error");
    }
  },
};
