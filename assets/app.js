/* أكرم ميوزك — مكتبة محلية على الجهاز + قسم يوتيوب */
'use strict';

const PASS_HASH = '0bdd3308c6eda192f65b634806b0bb9995de705a29eea99f5107c10ec9f087c3';
const K = { unlock: 'am.unlock.v1', playlists: 'am.playlists.v2', prefs: 'am.prefs.v1' };
const DB_NAME = 'akram-music';
const DB_VER = 1;
const STORE = 'tracks';
const AR_DIGITS = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.prototype.slice.call((root || document).querySelectorAll(sel));

const state = {
  view: 'library',
  query: '',
  tracks: [],
  videos: [],
  byId: new Map(),
  listIds: [],
  queue: [],
  qi: -1,
  currentId: null,
  shuffle: false,
  repeat: 'off',
  unlocked: false,
  playlists: [],
  playlistId: null,
  addTrack: null,
  editing: null,
  importing: [],
  embedItem: null,
  pending: null,
  installPrompt: null,
};

const audio = new Audio();
audio.preload = 'metadata';

/* ---------- helpers ---------- */

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function ar(n) { return String(n).replace(/[0-9]/g, (d) => AR_DIGITS[+d]); }
function fmtTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  // عزل الاتجاه عشان ٠:١٢ تطلع صح جوه نص عربي
  return '\u2066' + ar(m) + ':' + ar(String(r).padStart(2, '0')) + '\u2069';
}
function fmtSize(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024 * 1024) return ar(Math.round(b / 1024)) + ' كيلو';
  return ar((b / (1024 * 1024)).toFixed(1)) + ' ميجا';
}
function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[ؤئ]/g, 'ء')
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
function hashHue(id) {
  let h = 0;
  const s = String(id || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
  return h;
}
function initialOf(t) {
  const s = String((t && (t.title || t.artist)) || '؟').trim();
  return s ? s[0] : '؟';
}
function icon(id) { return '<svg class="ic" aria-hidden="true"><use href="#' + id + '"/></svg>'; }
function showToast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { el.hidden = true; }, 2600);
}
function openModal(sel) { const el = $(sel); if (el) el.hidden = false; }
function closeModal(sel) { const el = $(sel); if (el) el.hidden = true; }

/* ---------- التخزين على الجهاز ---------- */

function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const os = db.createObjectStore(STORE, { keyPath: 'id' });
        os.createIndex('addedAt', 'addedAt');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function dbAll() {
  return idb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  }));
}
function dbPut(rec) {
  return idb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(rec);
    tx.oncomplete = () => resolve(rec);
    tx.onerror = () => reject(tx.error);
  }));
}
function dbDelete(id) {
  return idb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  }));
}

/* ---------- قراءة الوسوم من الملف ---------- */

function decodeTagText(body) {
  if (!body || body.length < 2) return '';
  const enc = body[0];
  const bytes = body.subarray(1);
  let text = '';
  try {
    if (enc === 0) text = new TextDecoder('iso-8859-1').decode(bytes);
    else if (enc === 1) text = new TextDecoder('utf-16').decode(bytes);
    else if (enc === 2) text = new TextDecoder('utf-16be').decode(bytes);
    else text = new TextDecoder('utf-8').decode(bytes);
  } catch (e) {
    text = '';
  }
  return text.replace(/\u0000+$/g, '').replace(/\u0000/g, ' ').trim();
}

function parseAPIC(body) {
  if (!body || body.length < 8) return null;
  const enc = body[0];
  let p = 1;
  while (p < body.length && body[p] !== 0) p++;
  const mime = new TextDecoder('iso-8859-1').decode(body.subarray(1, p)) || 'image/jpeg';
  p++; // null
  p++; // picture type
  if (enc === 1 || enc === 2) {
    while (p + 1 < body.length && !(body[p] === 0 && body[p + 1] === 0)) p += 2;
    p += 2;
  } else {
    while (p < body.length && body[p] !== 0) p++;
    p++;
  }
  if (p >= body.length) return null;
  try { return new Blob([body.subarray(p)], { type: mime }); } catch (e) { return null; }
}

function parseID3(bytes) {
  const out = {};
  if (!bytes || bytes.length < 12) return out;
  if (!(bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33)) return out;
  const ver = bytes[3];
  const flags = bytes[5];
  const size = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f);
  let pos = 10;
  if (flags & 0x40) {
    let ext = 0;
    if (ver === 4) ext = ((bytes[pos] & 0x7f) << 21) | ((bytes[pos + 1] & 0x7f) << 14) | ((bytes[pos + 2] & 0x7f) << 7) | (bytes[pos + 3] & 0x7f);
    else ext = ((bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3]) + 4;
    pos += Math.max(0, ext);
  }
  const end = Math.min(10 + size, bytes.length);
  let guard = 0;
  while (pos + 10 <= end && guard++ < 200) {
    const id = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    let fsize;
    if (ver === 4) fsize = ((bytes[pos + 4] & 0x7f) << 21) | ((bytes[pos + 5] & 0x7f) << 14) | ((bytes[pos + 6] & 0x7f) << 7) | (bytes[pos + 7] & 0x7f);
    else fsize = ((bytes[pos + 4] << 24) | (bytes[pos + 5] << 16) | (bytes[pos + 6] << 8) | bytes[pos + 7]) >>> 0;
    if (fsize <= 0 || pos + 10 + fsize > bytes.length + 16) break;
    const body = bytes.subarray(pos + 10, pos + 10 + fsize);
    if (id === 'TIT2') out.title = decodeTagText(body);
    else if (id === 'TPE1') out.artist = decodeTagText(body);
    else if (id === 'TALB') out.album = decodeTagText(body);
    else if (id === 'APIC' && !out.cover) out.cover = parseAPIC(body);
    pos += 10 + fsize;
  }
  return out;
}

function guessFromName(name) {
  let base = String(name || '').replace(/\.[a-z0-9]{1,5}$/i, '').replace(/_/g, ' ').trim();
  base = base.replace(/^\s*\d{1,3}\s*[.\-–)]\s*/, '');
  base = base.replace(/\s*[\[(](official|lyrics?|audio|video|hd|hq)[^\])]*[\])]\s*/gi, ' ').trim();
  const m = base.match(/^(.{1,60}?)\s*[-–—]\s*(.{1,80})$/);
  if (m) return { artist: m[1].trim(), title: m[2].trim() };
  return { title: base || 'بدون اسم', artist: '' };
}

function probeDuration(file) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; resolve(Math.round(v) || 0); };
    try {
      const a = document.createElement('audio');
      const url = URL.createObjectURL(file);
      a.preload = 'metadata';
      a.onloadedmetadata = () => { finish(a.duration); URL.revokeObjectURL(url); };
      a.onerror = () => { finish(0); URL.revokeObjectURL(url); };
      a.src = url;
      setTimeout(() => { finish(a.duration || 0); }, 9000);
    } catch (e) { finish(0); }
  });
}

/* ---------- الاستيراد ---------- */

async function importFiles(fileList) {
  const files = Array.prototype.slice.call(fileList || []);
  if (!files.length) return;
  const items = [];
  for (const f of files) {
    const isAudio = /^audio\//.test(f.type) || /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|weba|webm)$/i.test(f.name);
    if (!isAudio) continue;
    let tags = {};
    try {
      const head = new Uint8Array(await f.slice(0, 640 * 1024).arrayBuffer());
      tags = parseID3(head);
    } catch (e) { tags = {}; }
    const guess = guessFromName(f.name);
    items.push({
      file: f,
      title: (tags.title || guess.title || '').slice(0, 80),
      artist: (tags.artist || guess.artist || '').slice(0, 60),
      cover: tags.cover || null,
      duration: 0,
      fromTags: !!tags.title,
    });
  }
  if (!items.length) { showToast('مفيش ملفات صوت في اللي اخترته'); return; }
  for (const it of items) it.duration = await probeDuration(it.file);
  state.importing = items;
  renderImportList();
  openModal('#importModal');
}

function renderImportList() {
  const ul = $('#importList');
  ul.innerHTML = state.importing.map((it, i) => {
    const sub = (it.duration ? fmtTime(it.duration) + ' · ' : '') + fmtSize(it.file.size) + (it.fromTags ? '' : ' · من اسم الملف');
    return '<li class="import-row" data-i="' + i + '">' +
      '<div class="import-fields">' +
        '<input class="import-title" type="text" value="' + esc(it.title) + '" placeholder="اسم الأغنية" maxlength="80" />' +
        '<input class="import-artist" type="text" value="' + esc(it.artist) + '" placeholder="الفنان" maxlength="60" />' +
        '<p class="import-sub">' + esc(sub) + '</p>' +
      '</div>' +
    '</li>';
  }).join('');
  $('#importSub').textContent = state.importing.length === 1
    ? 'الاسم اتقرأ من الملف. عدّله لو غلط وبعدين احفظ.'
    : ar(state.importing.length) + ' ملفات. الأسماء اتقروا من الملفات، عدّل اللي محتاج وبعدين احفظ مرة واحدة.';
}

async function saveImports() {
  const rows = $$('#importList .import-row');
  const items = state.importing;
  let saved = 0;
  for (let i = 0; i < items.length; i++) {
    const row = rows[i];
    if (!row) continue;
    const title = ($('.import-title', row).value || '').trim() || items[i].title || 'بدون اسم';
    const artist = ($('.import-artist', row).value || '').trim();
    const id = 't-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
    try {
      await dbPut({
        id: id,
        title: title,
        artist: artist,
        album: '',
        duration: items[i].duration || 0,
        addedAt: Date.now() + i,
        mime: items[i].file.type || '',
        blob: items[i].file,
        cover: items[i].cover || null,
      });
      saved++;
    } catch (e) {
      console.error(e);
    }
  }
  state.importing = [];
  closeModal('#importModal');
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) {}
  await loadLibrary();
  render();
  showToast(saved ? 'اتحفظت ' + ar(saved) + ' أغنية على جهازك' : 'مش قادر أحفظ الملفات');
}

/* ---------- تحميل البيانات ---------- */

async function loadLibrary() {
  try {
    const rows = await dbAll();
    rows.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    state.tracks = rows;
    state.byId = new Map(rows.map((t) => [t.id, t]));
  } catch (e) {
    console.error(e);
    state.tracks = [];
    state.byId = new Map();
    showToast('مش قادر أقرا المكتبة من الجهاز');
  }
}

async function loadVideos() {
  try {
    const res = await fetch('data/tracks.json', { cache: 'no-cache' });
    const data = await res.json();
    const list = Array.isArray(data) ? data : (data.videos || data.tracks || []);
    state.videos = list.map((v, i) => ({
      id: String(v.id || 'v' + i),
      title: v.title || 'بدون عنوان',
      artist: v.artist || '',
      video: v.video || '',
      isVideo: true,
    }));
  } catch (e) {
    console.error(e);
    state.videos = [];
  }
}

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(K.prefs) || '{}');
    state.shuffle = !!p.shuffle;
    state.repeat = p.repeat === 'all' || p.repeat === 'one' ? p.repeat : 'off';
  } catch (e) {}
}
function savePrefs() {
  try { localStorage.setItem(K.prefs, JSON.stringify({ shuffle: state.shuffle, repeat: state.repeat })); } catch (e) {}
}
function loadPlaylists() {
  try {
    const raw = JSON.parse(localStorage.getItem(K.playlists) || '[]');
    state.playlists = Array.isArray(raw) ? raw.filter((p) => p && p.id && Array.isArray(p.ids)) : [];
  } catch (e) { state.playlists = []; }
}
function savePlaylists() {
  try { localStorage.setItem(K.playlists, JSON.stringify(state.playlists)); } catch (e) {}
}

/* ---------- الصور ---------- */

function coverUrl(t) {
  if (!t) return '';
  if (t._coverUrl) return t._coverUrl;
  if (t.cover instanceof Blob) {
    t._coverUrl = URL.createObjectURL(t.cover);
    return t._coverUrl;
  }
  if (typeof t.cover === 'string' && t.cover) return t.cover;
  return '';
}

function artHTML(t, cls) {
  const url = coverUrl(t);
  const style = '--h:' + hashHue(t && t.id);
  if (url) return '<span class="art ' + (cls || '') + '" style="' + style + '"><img src="' + esc(url) + '" alt="" loading="lazy" /></span>';
  return '<span class="art ' + (cls || '') + '" style="' + style + '"><span class="art-fallback">' + esc(initialOf(t)) + '</span></span>';
}

/* ---------- القفل ---------- */

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function requireUnlock(action) {
  state.pending = action;
  $('#passErr').hidden = true;
  $('#passInput').value = '';
  openModal('#unlockModal');
  setTimeout(() => { try { $('#passInput').focus(); } catch (e) {} }, 140);
}

async function submitUnlock() {
  const val = $('#passInput').value.trim();
  if (!val) return;
  let hex = '';
  try { hex = await sha256Hex(val.toLowerCase()); } catch (e) { showToast('الموقع محتاج اتصال آمن'); return; }
  if (hex === PASS_HASH) {
    state.unlocked = true;
    try { localStorage.setItem(K.unlock, '1'); } catch (e) {}
    closeModal('#unlockModal');
    updateLockChip();
    showToast('اتفتح — شغّل براحتك');
    const a = state.pending;
    state.pending = null;
    if (a && a.type === 'play') playById(a.id, a.queue);
    if (a && a.type === 'embed') openEmbed(a.item);
  } else {
    $('#passErr').hidden = false;
    $('#passInput').value = '';
    $('#passInput').focus();
  }
}

function updateLockChip() { const chip = $('#lockChip'); if (chip) chip.hidden = !state.unlocked; }

/* ---------- الرسم ---------- */

function currentTrack() {
  if (!state.currentId) return null;
  return state.byId.get(state.currentId) || state.embedItem || null;
}

function filterTracks(q) {
  const nq = normalize(q);
  if (!nq) return state.tracks;
  return state.tracks.filter((t) => normalize(t.title + ' ' + t.artist).includes(nq));
}

function rowHTML(t, opts) {
  const o = opts || {};
  const playing = state.currentId === t.id;
  const cls = ['row', playing ? 'is-playing' : ''].join(' ').trim();
  const sub = [t.artist, t.duration ? fmtTime(t.duration) : ''].filter(Boolean).join(' · ');
  return '<li class="' + cls + '" data-id="' + esc(t.id) + '">' +
    '<button class="row-main" type="button" data-act="play" data-id="' + esc(t.id) + '">' +
      artHTML(t) +
      '<span class="row-text">' +
        '<span class="row-title">' + esc(t.title) + '</span>' +
        '<span class="row-sub">' + esc(sub || '—') + '</span>' +
      '</span>' +
    '</button>' +
    '<span class="row-actions">' +
      (o.noMenu ? '' :
        '<button class="icon-btn" type="button" data-act="menu" data-id="' + esc(t.id) + '" aria-label="خيارات">' + icon('i-dots') + '</button>') +
    '</span>' +
  '</li>';
}

function videoRowHTML(v) {
  return '<li class="row" data-id="' + esc(v.id) + '">' +
    '<button class="row-main" type="button" data-act="play-video" data-id="' + esc(v.id) + '">' +
      '<span class="art" style="--h:' + hashHue(v.id) + '"><span class="art-fallback">' + esc(initialOf(v)) + '</span></span>' +
      '<span class="row-text">' +
        '<span class="row-title">' + esc(v.title) + '</span>' +
        '<span class="row-sub">' + esc(v.artist ? v.artist + ' · يوتيوب' : 'يوتيوب') + '</span>' +
      '</span>' +
    '</button>' +
    '<span class="row-actions"><span class="yt-chip">' + icon('i-out') + '<span>يوتيوب</span></span></span>' +
  '</li>';
}

function render() {
  if (state.view === 'library') renderLibrary();
  else if (state.view === 'youtube') renderVideos();
  else if (state.view === 'playlists') renderPlaylists();
  else if (state.view === 'playlist') renderPlaylistView();
  updateNowPlaying();
  updateTabs();
}

function renderLibrary() {
  const list = filterTracks(state.query);
  state.listIds = list.map((t) => t.id);
  $('#trackList').innerHTML = list.map((t) => rowHTML(t)).join('');
  const empty = $('#emptyLibrary');
  empty.hidden = list.length > 0;
  empty.textContent = state.query
    ? 'مفيش حاجة بالاسم ده في مكتبتك.'
    : 'مكتبتك فاضية. دوس «استورد أغاني من الموبايل» واختار ملفاتك.';
  updateStorageNote();
}

async function updateStorageNote() {
  const n = state.tracks.length;
  let size = 0;
  try {
    const est = await navigator.storage.estimate();
    size = (est && est.usage) || 0;
  } catch (e) {}
  const parts = [];
  parts.push(n ? ar(n) + ' أغنية في مكتبتك' : 'مكتبتك فاضية');
  if (size) parts.push(fmtSize(size) + ' على جهازك');
  $('#footNote').textContent = parts.join(' · ');
}

function renderVideos() {
  const nq = normalize(state.query);
  const list = nq ? state.videos.filter((v) => normalize(v.title + ' ' + v.artist).includes(nq)) : state.videos;
  $('#videoList').innerHTML = list.map(videoRowHTML).join('');
  const empty = $('#emptyVideos');
  empty.hidden = list.length > 0;
  empty.textContent = nq ? 'مفيش حاجة بالاسم ده.' : 'مفيش حاجة هنا.';
}

function renderPlaylists() {
  const ul = $('#playlistList');
  ul.innerHTML = state.playlists.map((p) => {
    const n = p.ids.filter((id) => state.byId.has(id)).length;
    return '<li class="pl-row" data-act="open-pl" data-id="' + esc(p.id) + '">' +
      '<span class="pl-ico">' + icon('i-list') + '</span>' +
      '<span class="pl-meta"><h3>' + esc(p.name) + '</h3><p>' + ar(n) + ' أغنية</p></span>' +
      '<span class="icon-btn">' + icon('i-chevron') + '</span>' +
    '</li>';
  }).join('');
  $('#emptyPlaylists').hidden = state.playlists.length > 0;
}

function renderPlaylistView() {
  const p = state.playlists.find((x) => x.id === state.playlistId);
  if (!p) { setView('playlists'); return; }
  const tracks = p.ids.map((id) => state.byId.get(id)).filter(Boolean);
  $('#plName').textContent = p.name;
  $('#plCount').textContent = ar(tracks.length) + ' أغنية';
  $('#plTracks').innerHTML = tracks.map((t) => rowHTML(t)).join('');
  $('#plEmpty').hidden = tracks.length > 0;
  state.listIds = tracks.map((t) => t.id);
}

function updateTabs() {
  $$('.tab').forEach((tab) => tab.classList.toggle('is-on', tab.dataset.view === state.view || (state.view === 'playlist' && tab.dataset.view === 'playlists')));
}

function setView(v, opts) {
  state.view = v;
  if (opts && opts.playlistId) state.playlistId = opts.playlistId;
  $$('.view').forEach((el) => { el.hidden = true; });
  const el = $('#view-' + v);
  if (el) el.hidden = false;
  render();
  window.scrollTo(0, 0);
}

/* ---------- المشغّل ---------- */

function updateNowPlaying() {
  const t = currentTrack();
  const mini = $('#mini');
  if (!t) { mini.hidden = true; return; }
  mini.hidden = false;
  $('#miniTitle').textContent = t.title || '—';
  $('#miniSub').textContent = t.artist || (t.isVideo ? 'يوتيوب' : '');
  $('#miniArt').innerHTML = t.isVideo ? '' : artHTML(t);
  const paused = audio.paused;
  $('#miniPlay').innerHTML = icon(paused ? 'i-play' : 'i-pause');
  $('#btnPlay').innerHTML = icon(paused ? 'i-play' : 'i-pause');
  $('#pTitle').textContent = t.title || '—';
  $('#pArtist').textContent = t.artist || (t.isVideo ? 'من يوتيوب' : '');
  if (!t.isVideo) $('#bigArt').innerHTML = artHTML(t);
  const dur = audio.duration || t.duration || 0;
  $('#tDur').textContent = fmtTime(dur);
  $('#tNow').textContent = fmtTime(audio.currentTime || 0);
}

function updateProgress() {
  const dur = audio.duration || 0;
  const pct = dur ? (audio.currentTime / dur) * 100 : 0;
  $('#miniFill').style.width = pct + '%';
  const seek = $('#seek');
  if (seek && dur) {
    seek.value = String(Math.round((audio.currentTime / dur) * 1000));
    $('#tNow').textContent = fmtTime(audio.currentTime);
    $('#tDur').textContent = fmtTime(dur);
  }
}

function tick() {
  if (!audio.paused) updateProgress();
  requestAnimationFrame(tick);
}

function openPlayer() {
  const el = $('#player');
  el.hidden = false;
  requestAnimationFrame(() => el.classList.add('is-open'));
  document.body.style.overflow = 'hidden';
}
function closePlayer() {
  const el = $('#player');
  el.classList.remove('is-open');
  document.body.style.overflow = '';
  setTimeout(() => { el.hidden = true; }, 260);
}

function resetPlayer() {
  if (!state.embedItem) return;
  state.embedItem = null;
  try { $('#embed').src = 'about:blank'; } catch (e) {}
  $('#embedWrap').hidden = true;
  $('#bigArt').hidden = false;
  $('.seek').hidden = false;
  $('.controls').hidden = false;
  $('#btnAddPl').hidden = false;
  $('#btnEdit').hidden = false;
  $('#sheetLabel').textContent = 'قيد التشغيل';
  updateNowPlaying();
}

function embedUrl(l) {
  return l && l.video ? 'https://www.youtube.com/embed/' + encodeURIComponent(l.video) : '';
}

function openEmbed(v) {
  if (!state.unlocked) { requireUnlock({ type: 'embed', item: v }); return; }
  if (!v.video) return;
  audio.pause();
  state.embedItem = v;
  state.currentId = v.id;
  $('#bigArt').hidden = true;
  $('.seek').hidden = true;
  $('.controls').hidden = true;
  $('#btnAddPl').hidden = true;
  $('#btnEdit').hidden = true;
  $('#embedWrap').hidden = false;
  $('#sheetLabel').textContent = 'من يوتيوب';
  $('#embed').src = embedUrl(v);
  $('#pTitle').textContent = v.title;
  $('#pArtist').textContent = (v.artist ? v.artist + ' · ' : '') + 'من يوتيوب';
  openPlayer();
  updateNowPlaying();
}

function urlFor(t) {
  if (!t.blob) return '';
  if (!t._url) t._url = URL.createObjectURL(t.blob);
  return t._url;
}

function playById(id, queueIds) {
  const t = state.byId.get(id);
  if (!t) return;
  if (!state.unlocked) { requireUnlock({ type: 'play', id: id, queue: queueIds }); return; }
  playNow(id, queueIds);
}

async function playNow(id, queueIds) {
  const t = state.byId.get(id);
  if (!t) return;
  let q = (queueIds && queueIds.length ? queueIds : (state.listIds.length ? state.listIds : [id])).filter((x) => state.byId.has(x));
  if (!q.length) q = [id];
  if (state.shuffle) q = shuffleWith(q, id);
  state.queue = q.slice();
  if (state.queue.indexOf(id) === -1) state.queue = [id];
  state.qi = state.queue.indexOf(id);
  state.embedItem = null;
  $('#embedWrap').hidden = true;
  $('#bigArt').hidden = false;
  $('.seek').hidden = false;
  $('.controls').hidden = false;
  $('#btnAddPl').hidden = false;
  $('#btnEdit').hidden = false;
  $('#sheetLabel').textContent = 'قيد التشغيل';
  state.currentId = id;
  const src = urlFor(t);
  if (!src) { showToast('الملف مش موجود على الجهاز'); return; }
  audio.src = src;
  audio.load();
  try {
    await audio.play();
  } catch (e) {
    console.error(e);
    showToast('دوس تشغيل عشان يبدأ');
  }
  syncMediaSession(t);
  render();
  updateProgress();
}

function shuffleWith(list, firstId) {
  const rest = list.filter((x) => x !== firstId);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return [firstId].concat(rest);
}

function togglePlay() {
  const t = currentTrack();
  if (!t) return;
  if (t.isVideo) { if (state.embedItem) openPlayer(); return; }
  if (!state.unlocked) { requireUnlock({ type: 'play', id: t.id, queue: state.queue.slice() }); return; }
  if (audio.paused) { audio.play().catch(() => {}); } else { audio.pause(); }
  updateNowPlaying();
}

function nextTrack(auto) {
  if (!state.queue.length) return;
  if (auto && state.repeat === 'one') { audio.currentTime = 0; audio.play().catch(() => {}); return; }
  const ni = state.qi + 1;
  if (ni >= state.queue.length) {
    if (state.repeat === 'all') { playNow(state.queue[0], state.queue); }
    else if (!auto) { playNow(state.queue[0], state.queue); }
    return;
  }
  playNow(state.queue[ni], state.queue);
}

function prevTrack() {
  if (!state.queue.length) return;
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  const pi = state.qi - 1;
  playNow(state.queue[pi < 0 ? state.queue.length - 1 : pi], state.queue);
}

function syncMediaSession(t) {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title || '',
      artist: t.artist || '',
      album: 'أكرم ميوزك',
      artwork: [{ src: './assets/icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
    });
    navigator.mediaSession.setActionHandler('play', () => audio.play());
    navigator.mediaSession.setActionHandler('pause', () => audio.pause());
    navigator.mediaSession.setActionHandler('nexttrack', () => nextTrack(false));
    navigator.mediaSession.setActionHandler('previoustrack', () => prevTrack());
  } catch (e) {}
}

/* ---------- قوائم التشغيل ---------- */

function createPlaylist(name) {
  const p = { id: 'pl-' + Date.now().toString(36), name: name || 'قائمة', ids: [] };
  state.playlists.push(p);
  savePlaylists();
  renderPlaylists();
  return p;
}

function addToPlaylist(plId, trackId) {
  const p = state.playlists.find((x) => x.id === plId);
  if (!p || !trackId) return;
  if (p.ids.indexOf(trackId) === -1) p.ids.push(trackId);
  savePlaylists();
  showToast('اتضم للقائمة');
}

/* ---------- قوائم الخيارات ---------- */

function openTrackMenu(id) {
  const t = state.byId.get(id);
  if (!t) return;
  state.addTrack = id;
  $('#menuTitle').textContent = t.title || '';
  const inPl = state.view === 'playlist' && state.playlistId;
  $$('#trackMenu .menu-item').forEach((b) => {
    const k = b.dataset.menu;
    if (k === 'remove-pl') b.hidden = !inPl;
  });
  openModal('#trackMenu');
}

function openEdit(id) {
  const t = state.byId.get(id);
  if (!t) return;
  state.editing = id;
  $('#editName').value = t.title || '';
  $('#editArtist').value = t.artist || '';
  closeModal('#trackMenu');
  openModal('#editModal');
}

async function saveEdit() {
  const t = state.byId.get(state.editing);
  if (!t) return;
  t.title = ($('#editName').value || '').trim() || t.title;
  t.artist = ($('#editArtist').value || '').trim();
  try {
    await dbPut({ id: t.id, title: t.title, artist: t.artist, album: t.album || '', duration: t.duration || 0, addedAt: t.addedAt || Date.now(), mime: t.mime || '', blob: t.blob, cover: t.cover || null });
  } catch (e) { console.error(e); }
  closeModal('#editModal');
  state.editing = null;
  render();
  showToast('اتحفظ');
}

async function deleteTrack(id) {
  try { await dbDelete(id); } catch (e) { console.error(e); }
  state.playlists.forEach((p) => { p.ids = p.ids.filter((x) => x !== id); });
  savePlaylists();
  if (state.currentId === id) { audio.pause(); state.currentId = null; }
  await loadLibrary();
  render();
  showToast('اتمسح من الجهاز');
}

/* ---------- التركيب ---------- */

function wire() {
  $$('.tab').forEach((tab) => tab.addEventListener('click', () => setView(tab.dataset.view)));

  const search = $('#search');
  search.addEventListener('input', () => {
    state.query = search.value;
    $('#clearSearch').hidden = !search.value;
    render();
  });
  $('#clearSearch').addEventListener('click', () => {
    search.value = '';
    state.query = '';
    $('#clearSearch').hidden = true;
    render();
  });

  $('#importBtn').addEventListener('click', () => $('#importInput').click());
  $('#importInput').addEventListener('change', (e) => {
    importFiles(e.target.files).catch((err) => { console.error(err); showToast('مش قادر أقرا الملفات'); });
    e.target.value = '';
  });
  $('#importSave').addEventListener('click', () => { saveImports().catch((e) => console.error(e)); });

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    const id = el.dataset.id;
    if (act === 'play') playById(id, state.listIds);
    else if (act === 'play-video') {
      const v = state.videos.find((x) => x.id === id);
      if (v) openEmbed(v);
    } else if (act === 'menu') openTrackMenu(id);
    else if (act === 'open-pl') setView('playlist', { playlistId: id });
    else if (act === 'pick-pl') { addToPlaylist(id, state.addTrack); closeModal('#addModal'); }
  });

  $('#miniPlay').addEventListener('click', togglePlay);
  $('#miniNext').addEventListener('click', () => nextTrack(false));
  $('#miniArt').addEventListener('click', () => { resetPlayer(); openPlayer(); });
  $('#miniMeta').addEventListener('click', () => { resetPlayer(); openPlayer(); });
  $('#playerClose').addEventListener('click', closePlayer);
  $('#btnPlay').addEventListener('click', togglePlay);
  $('#btnNext').addEventListener('click', () => nextTrack(false));
  $('#btnPrev').addEventListener('click', prevTrack);
  $('#btnShuffle').addEventListener('click', () => {
    state.shuffle = !state.shuffle;
    $('#btnShuffle').classList.toggle('is-on', state.shuffle);
    savePrefs();
  });
  $('#btnRepeat').addEventListener('click', () => {
    state.repeat = state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off';
    $('#btnRepeat').classList.toggle('is-on', state.repeat !== 'off');
    $('#btnRepeat').dataset.mode = state.repeat;
    savePrefs();
  });
  $('#seek').addEventListener('input', (e) => {
    const dur = audio.duration || 0;
    if (dur) { audio.currentTime = (Number(e.target.value) / 1000) * dur; updateProgress(); }
  });
  $('#btnAddPl').addEventListener('click', () => {
    if (!state.currentId) return;
    state.addTrack = state.currentId;
    renderPickList();
    openModal('#addModal');
  });
  $('#btnEdit').addEventListener('click', () => { if (state.currentId) openEdit(state.currentId); });
  $('#playerMenu').addEventListener('click', () => { if (state.currentId) openTrackMenu(state.currentId); });

  $('#newPlaylistBtn').addEventListener('click', () => { $('#promptInput').value = ''; openModal('#promptModal'); });
  $('#promptGo').addEventListener('click', () => {
    const name = ($('#promptInput').value || '').trim();
    if (!name) return;
    const p = createPlaylist(name);
    closeModal('#promptModal');
    setView('playlist', { playlistId: p.id });
  });
  $('#addNew').addEventListener('click', () => { closeModal('#addModal'); $('#promptInput').value = ''; openModal('#promptModal'); });
  $('#plBack').addEventListener('click', () => setView('playlists'));
  $('#plDelete').addEventListener('click', () => {
    state.playlists = state.playlists.filter((p) => p.id !== state.playlistId);
    savePlaylists();
    setView('playlists');
    showToast('اتمسحت القائمة');
  });
  $('#plPlayAll').addEventListener('click', () => {
    const p = state.playlists.find((x) => x.id === state.playlistId);
    if (!p || !p.ids.length) return;
    playById(p.ids[0], p.ids.slice());
  });
  $('#plShuffleAll').addEventListener('click', () => {
    const p = state.playlists.find((x) => x.id === state.playlistId);
    if (!p || !p.ids.length) return;
    state.shuffle = true;
    $('#btnShuffle').classList.add('is-on');
    savePrefs();
    playById(p.ids[0], p.ids.slice());
  });

  $('#passGo').addEventListener('click', () => { submitUnlock().catch((e) => console.error(e)); });
  $('#passInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitUnlock().catch(() => {}); });
  $('#editSave').addEventListener('click', () => { saveEdit().catch((e) => console.error(e)); });

  document.addEventListener('click', (e) => {
    if (e.target.matches('[data-close]')) {
      const modal = e.target.closest('.modal, .sheet-menu');
      if (modal) modal.hidden = true;
      if (modal && modal.id === 'trackMenu') { /* nothing */ }
    }
    if (e.target.classList && e.target.classList.contains('modal')) e.target.hidden = true;
    if (e.target.classList && e.target.classList.contains('sheet-menu')) e.target.hidden = true;
  });

  $$('#trackMenu .menu-item').forEach((b) => {
    b.addEventListener('click', () => {
      const k = b.dataset.menu;
      const id = state.addTrack;
      $('#trackMenu').hidden = true;
      if (k === 'play') playById(id, state.listIds);
      else if (k === 'add') { renderPickList(); openModal('#addModal'); }
      else if (k === 'edit') openEdit(id);
      else if (k === 'delete') deleteTrack(id);
      else if (k === 'remove-pl') {
        const p = state.playlists.find((x) => x.id === state.playlistId);
        if (p) { p.ids = p.ids.filter((x) => x !== id); savePlaylists(); render(); }
      }
    });
  });

  audio.addEventListener('ended', () => nextTrack(true));
  audio.addEventListener('pause', updateNowPlaying);
  audio.addEventListener('play', updateNowPlaying);
  audio.addEventListener('timeupdate', updateProgress);
  audio.addEventListener('loadedmetadata', updateNowPlaying);

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.installPrompt = e;
    const b = $('#installBtn');
    if (b) b.hidden = false;
  });
  $('#installBtn').addEventListener('click', async () => {
    if (!state.installPrompt) return;
    state.installPrompt.prompt();
    try { await state.installPrompt.userChoice; } catch (e) {}
    state.installPrompt = null;
    $('#installBtn').hidden = true;
  });
}

function renderPickList() {
  const ul = $('#pickList');
  if (!state.playlists.length) {
    ul.innerHTML = '<li class="pick-empty">مفيش قوائم لسه.</li>';
    return;
  }
  ul.innerHTML = state.playlists.map((p) =>
    '<li><button type="button" data-act="pick-pl" data-id="' + esc(p.id) + '">' + icon('i-list') + '<span>' + esc(p.name) + '</span></button></li>'
  ).join('');
}

async function init() {
  loadPrefs();
  loadPlaylists();
  try { state.unlocked = localStorage.getItem(K.unlock) === '1'; } catch (e) {}
  updateLockChip();
  $('#btnShuffle').classList.toggle('is-on', state.shuffle);
  $('#btnRepeat').classList.toggle('is-on', state.repeat !== 'off');
  $('#btnRepeat').dataset.mode = state.repeat;
  wire();
  await Promise.all([loadLibrary(), loadVideos()]);
  render();
  requestAnimationFrame(tick);
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

init().catch((e) => {
  console.error(e);
  showToast('حصلت مشكلة في التحميل');
});
