const ARCHIVE = "https://archive.org";
const MAX_ITEMS = 6;
const MAX_ROWS = 30;
const MIN_SECONDS = 20;
const MAX_SECONDS = 45 * 60;
const CACHE = "public, max-age=300";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": "*" }
  });
}
function encodeId(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function decodeId(value) {
  const base = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base + "=".repeat((4 - base.length % 4) % 4));
  const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
function trackId(identifier, filename) {
  return `archive:${identifier}:${encodeId(filename)}`;
}
function parseTrackId(value) {
  if (!value.startsWith("archive:")) return null;
  const rest = value.slice(8);
  const cut = rest.indexOf(":");
  if (cut < 1) return null;
  try {
    return { identifier: rest.slice(0, cut), filename: decodeId(rest.slice(cut + 1)) };
  } catch {
    return null;
  }
}
function allowedLicense(value) {
  const license = String(value || "").toLowerCase();
  return license.includes("creativecommons.org/publicdomain/") ||
    license.includes("creativecommons.org/licenses/by/") ||
    license.includes("creativecommons.org/licenses/by-sa/") ||
    license.includes("creativecommons.org/publicdomain/zero/");
}
function durationSeconds(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= MIN_SECONDS && n <= MAX_SECONDS ? Math.round(n * 10) / 10 : null;
}
function titleFromFilename(value) {
  return String(value || "").replace(/\.flac$/i, "").replace(/^\s*\d{1,3}\s*[-._)\]]*\s+/, "").replace(/_/g, " ").trim();
}
function mediaUrl(identifier, filename) {
  const path = filename.split("/").map(encodeURIComponent).join("/");
  return `${ARCHIVE}/download/${encodeURIComponent(identifier)}/${path}`;
}
function parseFlacHeader(bytes) {
  if (bytes.length < 42 || String.fromCharCode(...bytes.slice(0, 4)) !== "fLaC") return null;
  if ((bytes[4] & 0x7f) !== 0) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const packed = (BigInt(view.getUint32(18, false)) << 32n) | BigInt(view.getUint32(22, false));
  const sampleRate = Number((packed >> 44n) & 0xfffffn);
  const channels = Number((packed >> 41n) & 7n) + 1;
  const bitDepth = Number((packed >> 36n) & 31n) + 1;
  const samples = Number(packed & 0xfffffffffn);
  if (!sampleRate || !bitDepth) return null;
  return { sampleRate, bitDepth, channels, duration: samples ? samples / sampleRate : null };
}
async function probeFlac(url) {
  const response = await fetch(url, { headers: { Range: "bytes=0-41", "User-Agent": "BitChord-Free-Lossless/1.0" }, redirect: "follow" });
  if (!response.ok && response.status !== 206) throw new Error("Archive media probe failed");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("No media response body");
  const chunks = [];
  let length = 0;
  try {
    while (length < 42) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      length += value.length;
    }
  } finally {
    try { await reader.cancel(); } catch {}
  }
  const head = new Uint8Array(Math.min(length, 42));
  let offset = 0;
  for (const chunk of chunks) {
    const take = Math.min(chunk.length, head.length - offset);
    if (take <= 0) break;
    head.set(chunk.subarray(0, take), offset);
    offset += take;
  }
  const info = parseFlacHeader(head);
  if (!info) throw new Error("File signature is not FLAC; refusing to label it lossless");
  const range = response.headers.get("content-range") || "";
  const total = Number(range.split("/").pop());
  return { ...info, bytes: Number.isFinite(total) ? total : null };
}
async function searchArchive(query) {
  const safe = query.replace(/[+\-!(){}\[\]^"~*?:\\/]/g, " ").replace(/\s+/g, " ").trim();
  if (!safe) return [];
  const params = new URLSearchParams({
    q: `mediatype:audio AND format:Flac AND (title:(${safe}) OR creator:(${safe}))`,
    rows: String(MAX_ITEMS),
    page: "1",
    output: "json",
    "sort[]": "downloads desc"
  });
  for (const field of ["identifier", "title", "creator"]) params.append("fl[]", field);
  const response = await fetch(`${ARCHIVE}/advancedsearch.php?${params}`, { headers: { "User-Agent": "BitChord-Free-Lossless/1.0" } });
  if (!response.ok) throw new Error(`Archive search HTTP ${response.status}`);
  const payload = await response.json();
  const docs = payload?.response?.docs || [];
  const expanded = await Promise.all(docs.slice(0, MAX_ITEMS).map(async doc => {
    try {
      const res = await fetch(`${ARCHIVE}/metadata/${encodeURIComponent(doc.identifier)}`, { headers: { "User-Agent": "BitChord-Free-Lossless/1.0" } });
      if (!res.ok) return [];
      const metadata = await res.json();
      const meta = metadata.metadata || {};
      if (!allowedLicense(meta.licenseurl || doc.licenseurl)) return [];
      const creator = Array.isArray(doc.creator) ? doc.creator[0] : (doc.creator || meta.creator || "");
      const artwork = (metadata.files || []).some(f => f.name === "__ia_thumb.jpg")
        ? `${ARCHIVE}/download/${encodeURIComponent(doc.identifier)}/__ia_thumb.jpg` : undefined;
      return (metadata.files || []).filter(file => {
        const name = String(file.name || "");
        return /\.flac$/i.test(name) && !/^(__|spectrogram)/i.test(name) && durationSeconds(file.length) !== null;
      }).map(file => ({
        id: trackId(doc.identifier, String(file.name)),
        title: titleFromFilename(file.name) || String(doc.title || "Untitled"),
        artist: String(creator).trim(),
        album: String(doc.title || meta.title || ""),
        duration: durationSeconds(file.length),
        artworkURL: artwork,
        albumArtworkURL: artwork,
        format: "flac",
        audioQuality: "LOSSLESS"
      }));
    } catch {
      return [];
    }
  }));
  return expanded.flat().slice(0, MAX_ROWS);
}
async function handle(request) {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return new Response(null, { headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, OPTIONS", "access-control-allow-headers": "*" } });
  if (url.pathname === "/health") return json({ ok: true, service: "BitChord Free Lossless", source: "Internet Archive (license-filtered)" });
  if (url.pathname === "/manifest.json") return json({
    id: "dev.lolfunn2.bitchord.freeflac",
    name: "Free Lossless · Internet Archive",
    version: "1.0.0",
    resources: ["search", "stream"],
    settings: [{ key: "quality", type: "select", default: "lossless", options: [{ label: "Lossless FLAC", value: "lossless" }] }]
  });
  if (url.pathname === "/search") {
    const q = (url.searchParams.get("q") || "").trim();
    if (!q) return json({ tracks: [] });
    try { return json({ tracks: await searchArchive(q) }); }
    catch (error) { return json({ error: "UPSTREAM_UNAVAILABLE", message: error.message }, 502); }
  }
  if (url.pathname.startsWith("/stream/")) {
    let id;
    try { id = decodeURIComponent(url.pathname.slice("/stream/".length)); } catch { return json({ error: "NOT_FOUND" }, 404); }
    const parsed = parseTrackId(id);
    if (!parsed) return json({ error: "NOT_FOUND" }, 404);
    const media = mediaUrl(parsed.identifier, parsed.filename);
    try {
      const info = await probeFlac(media);
      return json({
        url: media, codec: "flac", container: "flac", manifest: "none", encrypted: false,
        sampleRate: info.sampleRate, bitDepth: info.bitDepth,
        bitrate: info.bytes && info.duration ? Math.round(info.bytes * 8 / info.duration / 1000) : undefined,
        quality: `Lossless FLAC · ${info.bitDepth}-bit / ${(info.sampleRate / 1000).toFixed(1)} kHz`
      });
    } catch (error) {
      return json({ error: "NOT_FOUND", message: error.message }, 404);
    }
  }
  return json({ error: "NOT_FOUND" }, 404);
}
export default { fetch: handle };
