// Builds index.json for Mag1c3R/Yandex-Music-UnCensored-Data.
//
// Only track IDs are collected (no audio is copied): the IDs listed by the two
// source catalogs whose audio file actually exists in the source repositories.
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
const LOCAL = /^6000000\d{8}$/;
const MAX = 30000;

const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
async function get(url, json = true) {
  const headers = {'User-Agent': 'ymuc-data-builder'};
  if (url.startsWith('https://api.github.com/')) {
    headers.Accept = 'application/vnd.github+json';
    if (token) headers.Authorization = 'Bearer ' + token;
  }
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(url, {headers});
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

const indexText = json(index), catalogText = json(catalog);
await writeFile(path.join(ROOT, 'index.json'), indexText);
await writeFile(path.join(ROOT, 'index.sha256'), `${sha256(indexText)}  index.json\n`);
await writeFile(path.join(ROOT, 'catalog.json'), catalogText);
await writeFile(path.join(ROOT, 'catalog.sha256'), `${sha256(catalogText)}  catalog.json\n`);
await mkdir(path.join(ROOT, 'data'), {recursive: true});
await writeFile(path.join(ROOT, 'data/report.json'), json(report));

console.log(`version ${version}${previous && sameTracks ? ' (без изменений)' : ''}: ${counts.unique} ID, ` +
  report.sources.map(s => `${s.key} ${s.withAudio}/${s.listed}`).join(', ') + `, в обоих ${counts.overlap}`);
