// Builds index.json for Mag1c3R/Yandex-Music-UnCensored-Data.
//
// Only track IDs are collected (no audio is copied): the IDs listed by the two
// source catalogs whose audio file actually exists in the source repositories.
//
// A third source, Mag1c3R/Yandex-Music-UnCensored-Tracks, has no list of its own:
// every tracks/<Yandex ID>.mp3 in it counts. Its tracks go to extra.json (in the
// FkCensorData list_v2 format, with titles and album places taken from Yandex),
// not to index.json, so versions of the mod that only know two sources keep working.
// Output format is the one the extension and the desktop mod validate
// (project "Yandex-Music-UnCensored-Data", schemaVersion 1).
//
//   node scripts/build.mjs            rebuild index.json / catalog.json if sources changed
//   GITHUB_TOKEN=... raises the GitHub API rate limit (used for file checks).
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT = 'Yandex-Music-UnCensored-Data';
const SOURCES = [
  {key: 'legacy', repository: 'https://github.com/Hazzz895/FckCensorData',
   list: 'https://raw.githubusercontent.com/Hazzz895/FckCensorData/refs/heads/main/list.json'},
  {key: 'v2', repository: 'https://github.com/fcensor-data/FkCensorData',
   list: 'https://raw.githubusercontent.com/fcensor-data/FkCensorData/refs/heads/main/list_v2.json'},
];
// Same audio locations the extension accepts for these two sources.
const AUDIO = /^https:\/\/raw\.githubusercontent\.com\/(Hazzz895\/FckCensorData|fcensor-data\/FkCensorData_(?:0[1-9]|[1-9][0-9]))\/(?:refs\/heads\/)?main\/tracks\/(\d{1,20})$/;
const ID = /^\d{1,20}$/;
const TRACKS_REPO = 'Mag1c3R/Yandex-Music-UnCensored-Tracks';
const TRACKS_FILE = /^tracks\/(\d{1,20})\.mp3$/;
const MAX_AUDIO = 24 * 1024 * 1024;
const LOCAL = /^6000000\d{8}$/;
const MAX = 30000;

const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
async function get(url, json = true, init = {}) {
  const headers = {'User-Agent': 'ymuc-data-builder', ...(init.headers || {})};
  if (url.startsWith('https://api.github.com/')) {
    headers.Accept = 'application/vnd.github+json';
    if (token) headers.Authorization = 'Bearer ' + token;
  }
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(url, {...init, headers});
    if (r.ok) return json ? r.json() : r.text();
    if (attempt >= 3 || r.status === 404) throw new Error(`${r.status} ${url}`);
    await new Promise(res => setTimeout(res, 2000 * attempt));
  }
}
const idOf = v => { const s = String(typeof v === 'object' && v ? v.id : v ?? ''); return ID.test(s) ? s : ''; };

// id -> audio URL, per source
function legacyEntries(list) {
  const out = new Map();
  for (const [k, v] of Object.entries(list?.tracks || {})) {
    const url = typeof v === 'string' ? v : v?.url;
    if (ID.test(k) && typeof url === 'string' && AUDIO.test(url)) out.set(k, url);
  }
  return out;
}
function v2Entries(list) {
  const out = new Map();
  for (const src of list?.sources || []) {
    for (const store of src?.tracksStorages || []) {
      const tpl = store?.urlTemplate;
      if (typeof tpl !== 'string' || tpl.split('%%').length !== 2) continue;
      const add = (key, target) => {
        if (!key || !target) return;
        let url = tpl.replace('%%', target);
        if (!url.startsWith('https://')) url = 'https://' + url;
        if (AUDIO.test(url)) out.set(key, url);
      };
      for (const item of store.trackIds || []) add(idOf(item), idOf(item));
      for (const [k, v] of Object.entries(store.tracks || {})) add(ID.test(k) ? k : '', idOf(v));
    }
  }
  return out;
}

// Which tracks/<n> files exist in each storage repository.
const trees = new Map();
async function files(repo) {
  if (!trees.has(repo)) trees.set(repo, (async () => {
    const t = await get(`https://api.github.com/repos/${repo}/git/trees/main?recursive=1`);
    if (t.truncated) throw new Error('Tree truncated: ' + repo);
    return new Set(t.tree.filter(e => e.type === 'blob' && e.path.startsWith('tracks/')).map(e => e.path.slice(7)));
  })());
  return trees.get(repo);
}
async function existing(entries) {
  const kept = new Map(), missing = [];
  for (const [id, url] of entries) {
    const [, repo, file] = AUDIO.exec(url);
    if ((await files(repo)).has(file)) kept.set(id, url); else missing.push(id);
  }
  return {kept, missing};
}
async function sourceCommit(repository) {
  const repo = repository.replace('https://github.com/', '');
  return (await get(`https://api.github.com/repos/${repo}/commits/main`)).sha;
}

const sha256 = s => createHash('sha256').update(s).digest('hex');
const json = v => JSON.stringify(v, null, 2) + '\n';
async function readJSON(file) { try { return JSON.parse(await readFile(path.join(ROOT, file), 'utf8')); } catch { return null; } }

const lists = await Promise.all(SOURCES.map(s => get(s.list)));
const perSource = [];
const report = {sources: []};
for (const [i, s] of SOURCES.entries()) {
  const entries = s.key === 'legacy' ? legacyEntries(lists[i]) : v2Entries(lists[i]);
  if (!entries.size) throw new Error('Empty source list: ' + s.key);
  const {kept, missing} = await existing(entries);
  perSource.push({...s, ids: [...kept.keys()]});
  report.sources.push({key: s.key, repository: s.repository, commit: await sourceCommit(s.repository),
    listed: entries.size, withAudio: kept.size, missingAudio: missing.sort((a, b) => a.localeCompare(b, 'en', {numeric: true}))});
}

const merged = new Map();
for (const s of perSource) for (const id of s.ids) (merged.get(id) || merged.set(id, []).get(id)).push(s.key);
if (merged.size > MAX) throw new Error('Too many IDs');
const tracks = [...merged.keys()].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0)).map(id => ({
  id, kind: LOCAL.test(id) ? 'local_synthetic' : 'yandex_candidate', sources: merged.get(id).sort(), status: 'pending_review',
}));
const local = tracks.filter(t => t.kind === 'local_synthetic').length;
const counts = {local_synthetic: local, overlap: tracks.filter(t => t.sources.length > 1).length,
  unique: tracks.length, unverified: tracks.length, yandex_candidates: tracks.length - local};

const previous = await readJSON('index.json');
const sameTracks = previous && JSON.stringify(previous.tracks) === JSON.stringify(tracks);
let version = previous?.version || '1.0.0';
if (previous && !sameTracks) { const p = version.split('.').map(Number); version = `${p[0]}.${p[1]}.${p[2] + 1}`; }

const index = {project: PROJECT, schemaVersion: 1, version, counts,
  sources: perSource.map(s => ({key: s.key, repository: s.repository, count: s.ids.length})), tracks};
// The verified catalog only takes tracks with documented rights; none are confirmed yet.
const catalog = {schemaVersion: 1, version, count: 0, tracks: []};

// ---- Third source: Yandex-Music-UnCensored-Tracks -> extra.json ----------------------------
// Yandex answers GitHub's servers (US) with 451, so its API is read through the project's proxy on
// a Russian server (secrets YMUC_PROXY_URL, YMUC_PROXY_KEY). Without the proxy extra.json lists only
// IDs, file URLs and durations, and the mod asks Yandex for the rest on the listener's side.
const PROXY = /^https:\/\/[^/]+\/$/.test(process.env.YMUC_PROXY_URL || '') ? process.env.YMUC_PROXY_URL : '';
const PROXY_KEY = process.env.YMUC_PROXY_KEY || '';
const COVER = /^avatars\.yandex\.net\/get-music-content\/[0-9]{1,12}\/[A-Za-z0-9._-]{1,120}\/%%$/;
async function ym(p) {
  const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(PROXY + p, {headers: {'X-YMUC-Key': PROXY_KEY}, signal: ctrl.signal});
    if (!r.ok) throw new Error(`Яндекс через прокси: ${r.status} на ${p.split('?')[0]}`);
    return (await r.json()).result;
  } finally { clearTimeout(t); }
}
const ymArtists = list => (list || []).filter(a => ID.test(String(a?.id)) && a?.name).map(a => ({id: String(a.id), name: a.name}));
// Yandex moved covers to music-avatars.music.yandex.net; the mod only loads avatars.yandex.net, which serves the same paths.
const cover = uri => { const u = typeof uri === 'string' ? uri.replace(/^music-avatars\.music\.yandex\.net\//, 'avatars.yandex.net/') : ''; return COVER.test(u) ? u : undefined; };
// Titles, covers and album places, in the list_v2 format. A hidden track has often lost its album;
// its neighbours by ID come from the same upload, so the first neighbour by the same artist names it.
async function yandexMeta(ids) {
  const byId = new Map(), tracks = {}, albums = {}, full = new Map();
  const one = async id => (await ym('tracks?track-ids=' + id).catch(() => null))?.[0] || null;
  for (let i = 0; i < ids.length; i += 100) {
    const part = ids.slice(i, i + 100), list = await ym('tracks?track-ids=' + part.join(',')).catch(() => null);
    if (Array.isArray(list)) list.forEach(t => byId.set(String(t.id), t));
    else for (const id of part) { const t = await one(id); if (t) byId.set(id, t); }   // a batch fails as a whole on one unknown ID
  }
  const album = async id => { if (!full.has(id)) full.set(id, await ym(`albums/${id}/with-tracks`).catch(() => null)); return full.get(id); };
  for (const id of ids) {
    const t = byId.get(id);
    if (!t?.title) continue;
    tracks[id] = {title: t.version ? `${t.title} (${t.version})` : t.title, artists: ymArtists(t.artists), durationMs: t.durationMs || undefined, coverUri: cover(t.coverUri)};
    let albumId = String(t.albums?.[0]?.id || '');
    const mine = new Set(ymArtists(t.artists).map(a => a.id));
    for (let d = 1n; !ID.test(albumId) && d <= 4n; d++) for (const n of [BigInt(id) - d, BigInt(id) + d]) {
      const x = await one(String(n));
      if (x && ymArtists(x.artists).some(a => mine.has(a.id)) && x.albums?.[0]?.id) { albumId = String(x.albums[0].id); break; }
    }
    const al = ID.test(albumId) ? await album(albumId) : null;
    if (!Array.isArray(al?.volumes)) continue;
    albums[albumId] ||= {title: al.title, artists: ymArtists(al.artists), coverUri: cover(al.coverUri), volumes: al.volumes.map(v => v.map(x => String(x.id)))};
    const vols = albums[albumId].volumes;
    if (!vols.flat().includes(id)) {   // back to its place by ID order: Yandex numbers an album's tracks in release order
      let vi = 0, at = -1;
      for (const [i, v] of vols.entries()) { const k = v.findIndex(x => BigInt(x) > BigInt(id)); if (k >= 0) { vi = i; at = k; break; } vi = i; at = v.length; }
      if (vols.length) vols[vi].splice(at, 0, id);
    }
    tracks[id].coverUri ||= albums[albumId].coverUri;
  }
  for (const al of Object.values(albums)) al.volumes = al.volumes.map(v => v.map(x => ({id: x})));
  return {tracks, albums};
}
const tracksTree = await get(`https://api.github.com/repos/${TRACKS_REPO}/git/trees/main?recursive=1`);
if (tracksTree.truncated) throw new Error('Tree truncated: ' + TRACKS_REPO);
const extraReport = {key: 'tracks', repository: 'https://github.com/' + TRACKS_REPO,
  commit: await sourceCommit('https://github.com/' + TRACKS_REPO), files: 0, added: 0, skipped: []};
const trackFiles = new Map(), trackSizes = new Map();
// Yandex hides the length of a hidden track, so it is read from the MP3 itself: the first frame's
// Xing/Info/VBRI header (frame count) or, for constant bitrate, size / bitrate.
const BITRATES = {1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], 2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]};
const RATES = {3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000]};
function mp3Duration(buf, size) {
  let p = 0;
  if (buf.length > 10 && buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) p = 10 + ((buf[6] & 127) << 21 | (buf[7] & 127) << 14 | (buf[8] & 127) << 7 | (buf[9] & 127));
  for (; p + 4 < buf.length; p++) {
    if (buf[p] !== 0xff || (buf[p + 1] & 0xe0) !== 0xe0) continue;
    const ver = (buf[p + 1] >> 3) & 3, layer = (buf[p + 1] >> 1) & 3, bi = buf[p + 2] >> 4, ri = (buf[p + 2] >> 2) & 3, mono = (buf[p + 3] >> 6) === 3;
    if (ver === 1 || layer !== 1 || bi === 0 || bi === 15 || ri === 3) continue;   // MPEG layer III only
    const kbps = BITRATES[ver === 3 ? 1 : 2][bi], rate = RATES[ver][ri], perFrame = ver === 3 ? 1152 : 576;
    const side = ver === 3 ? (mono ? 17 : 32) : (mono ? 9 : 17);
    const tag = buf.toString('latin1', p + 4 + side, p + 8 + side), vbri = buf.toString('latin1', p + 36, p + 40);
    let frames = 0;
    if ((tag === 'Xing' || tag === 'Info') && buf[p + 4 + side + 7] & 1) frames = buf.readUInt32BE(p + 8 + side + 4);
    else if (vbri === 'VBRI') frames = buf.readUInt32BE(p + 36 + 14);
    const ms = frames ? frames * perFrame / rate * 1000 : (size - p) * 8 / kbps;
    return ms > 1000 && ms < 86400000 ? Math.round(ms) : undefined;
  }
  return undefined;
}
async function fileDuration(file, size) {
  try {
    const r = await fetch(`https://raw.githubusercontent.com/${TRACKS_REPO}/refs/heads/main/${file}`, {headers: {Range: 'bytes=0-262143', 'User-Agent': 'ymuc-data-builder'}});
    if (!r.ok) return undefined;
    return mp3Duration(Buffer.from(await r.arrayBuffer()), size);
  } catch { return undefined; }
}
for (const e of tracksTree.tree) {
  if (e.type !== 'blob' || !e.path.startsWith('tracks/') || e.path === 'tracks/.gitkeep') continue;
  const m = TRACKS_FILE.exec(e.path);
  extraReport.files++;
  if (!m) { extraReport.skipped.push({file: e.path, reason: 'имя не <ID>.mp3'}); continue; }
  if (e.size > MAX_AUDIO) { extraReport.skipped.push({file: e.path, reason: 'больше 24 МБ'}); continue; }
  if (e.size < 16 * 1024) { extraReport.skipped.push({file: e.path, reason: 'слишком маленький файл'}); continue; }
  trackFiles.set(m[1], e.path); trackSizes.set(m[1], e.size);
}
const extraIds = [];
for (const id of [...trackFiles.keys()].sort((a, b) => a.localeCompare(b, 'en', {numeric: true}))) {
  const durationMs = await fileDuration(trackFiles.get(id), trackSizes.get(id));
  extraIds.push(durationMs ? {id, durationMs} : id);
}
extraReport.added = extraIds.length;
report.sources.push(extraReport);
let extraMeta = {};
if (PROXY && PROXY_KEY && extraIds.length) {
  try {
    const ids = extraIds.map(x => x.id || x);
    extraMeta = await yandexMeta(ids);
    for (const id of ids) if (!extraMeta.tracks[id]) extraReport.skipped.push({file: trackFiles.get(id), reason: 'в Яндексе нет трека с таким ID'});
    for (const [id, t] of Object.entries(extraMeta.tracks)) t.durationMs ||= extraIds.find(x => x.id === id)?.durationMs;
    extraReport.withMeta = Object.keys(extraMeta.tracks).length;
  } catch (e) { console.warn('Яндекс через прокси недоступен:', e.message); extraMeta = {}; }
}
const extra = {sources: [{
  ...extraMeta,
  tracksStorages: [{urlTemplate: `raw.githubusercontent.com/${TRACKS_REPO}/refs/heads/main/tracks/%%.mp3`, trackIds: extraIds}],
}]};

const indexText = json(index), catalogText = json(catalog);
await writeFile(path.join(ROOT, 'index.json'), indexText);
await writeFile(path.join(ROOT, 'index.sha256'), `${sha256(indexText)}  index.json\n`);
await writeFile(path.join(ROOT, 'catalog.json'), catalogText);
await writeFile(path.join(ROOT, 'catalog.sha256'), `${sha256(catalogText)}  catalog.json\n`);
await writeFile(path.join(ROOT, 'extra.json'), json(extra));
await mkdir(path.join(ROOT, 'data'), {recursive: true});
await writeFile(path.join(ROOT, 'data/report.json'), json(report));

console.log(`version ${version}${previous && sameTracks ? ' (без изменений)' : ''}: ${counts.unique} ID, ` +
  report.sources.filter(s => s.listed).map(s => `${s.key} ${s.withAudio}/${s.listed}`).join(', ') + `, в обоих ${counts.overlap}` +
  `; свои треки (extra.json): ${extraReport.added}` + (extraReport.withMeta != null ? `, с данными Яндекса ${extraReport.withMeta}` : '') + (extraReport.skipped.length ? `, пропущено ${extraReport.skipped.length}` : ''));
