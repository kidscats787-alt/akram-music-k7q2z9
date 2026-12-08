'use strict';
/* أكرم ميوزك — منطق الموقع */

const AUDIO_CACHE = 'akram-audio-v1';
const PASS_HASH = '0bdd3308c6eda192f65b634806b0bb9995de705a29eea99f5107c10ec9f087c3';
const K = { unlock: 'am.unlock.v1', playlists: 'am.playlists.v1', prefs: 'am.prefs.v1' };

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

/* ---------- helpers ---------- */

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const AR_DIGITS = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
function ar(n) { return String(n).replace(/[0-9]/g, (d) => AR_DIGITS[+d]); }

function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return ar(m) + ':' + ar(String(s).padStart(2, '0'));
}

function fmtSize(bytes) {
  if (!bytes) return '';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? ar(mb.toFixed(1)) + ' ميجا' : ar(Math.round(bytes / 1024)) + ' كيلو';
}

function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();
}

function hashHue(id) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 1000;
  return 14 + (h % 26);
}

function initialOf(t) {
  const s = (t.title || '؟').trim();
  return s ? s.charAt(0) : '؟';
}

function absUrl(p) { return new URL(p, document.baseURI).href; }

function artHTML(t, cls) {
  const hue = hashHue(t.id);
  if (t.cover) {
    return '<span class="art ' + (cls || '') + '"><img src="' + esc(absUrl(t.cover)) +
      '" alt="" loading="lazy" decoding="async" data-fb="' + esc(initialOf(t)) + '" data-hue="' + hue + '"></span>';
  }
  return '<span class="art ' + (cls || '') + '"><span class="art-fallback" style="--h:' + hue + '">' +
    esc(initialOf(t)) + '</span></span>';
}

function icon(id) { return '<svg class="ic" aria-hidden="true"><use href="#' + id + '"/></svg>'; }

/* ---------- state ---------- */

const state = {
  tracks: [],
  links: [],
  byId: new Map(),
  playlists: [],
  unlocked: false,
  view: 'library',
  openPlaylist: null,
  query: '',
  downloaded: new Set(),
  downloading: new Set(),
  blobUrls: new Map(),
  sizes: new Map(),
  queue: [],
  qi: -1,
  shuffle: false,
  repeat: 'off',
  listIds: [],
  pending: null,
  menuTrack: null,
  embedItem: null,
  addTrack: null,
  installEvt: null,
};

const audio = new Audio();
audio.preload = 'metadata';

/* ---------- storage ---------- */

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(K.prefs) || '{}');
    state.shuffle = !!p.shuffle;
    state.repeat = ['off', 'all', 'one'].includes(p.repeat) ? p.repeat : 'off';
  } catch (e) { /* ignore */ }
}
function savePrefs() {
  try { localStorage.setItem(K.prefs, JSON.stringify({ shuffle: state.shuffle, repeat: state.repeat })); } catch (e) {}
}
function loadPlaylists() {
  try {
    const raw = JSON.parse(localStorage.getItem(K.playlists) || '[]');
    state.playlists = Array.isArray(raw) ? raw.filter((p) => p && p.id && p.name) : [];
    state.playlists.forEach((p) => { if (!Array.isArray(p.ids)) p.ids = []; });
  } catch (e) { state.playlists = []; }
}
function savePlaylists() {
  try { localStorage.setItem(K.playlists, JSON.stringify(state.playlists)); } catch (e) {}
}

/* ---------- data ---------- */

async function loadTracks() {
  try {
    const res = await fetch('data/tracks.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const rawTracks = Array.isArray(data) ? data : (data && data.tracks) || [];
    const rawLinks = Array.isArray(data) ? [] : (data && data.links) || [];

    const norm = (t, i, prefix) => ({
      id: String(t.id || prefix + (i + 1)),
      title: t.title || 'بدون عنوان',
      artist: t.artist || '',
      cover: t.cover || '',
      audio: t.audio || '',
      duration: Number(t.duration) || 0,
      video: t.video || '',
    });

    // قائمة واحدة: كل مدخل أغنية. اللي ليه ملف بيتشغّل من الملف، واللي ليه فيديو بيتشغّل على يوتيوب.
    const all = rawTracks.map((t, i) => norm(t, i, 't')).concat(rawLinks.map((t, i) => norm(t, i, 'l')));
    state.tracks = all;
    state.links = [];
    state.byId = new Map(all.map((t) => [t.id, t]));
  } catch (err) {
    console.error(err);
    state.tracks = [];
    state.links = [];
    showToast('مش قادر أحمّل قائمة الأغاني');
  }
}

async function refreshDownloaded() {
  if (!('caches' in window)) return;
  try {
    const cache = await caches.open(AUDIO_CACHE);
    const found = await Promise.all(state.tracks.map(async (t) => {
      const hit = await cache.match(absUrl(t.audio));
      if (!hit) return null;
      let size = 0;
      try { size = (await hit.clone().blob()).size; } catch (e) {}
      return { id: t.id, size };
    }));
    state.downloaded = new Set();
    state.sizes = new Map();
    found.forEach((f) => {
      if (f) { state.downloaded.add(f.id); state.sizes.set(f.id, f.size); }
    });
  } catch (err) { console.warn(err); }
}

/* ---------- playback gate ---------- */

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
  try { hex = await sha256Hex(val.toLowerCase()); } catch (e) {
    showToast('الموقع محتاج اتصال آمن');
    return;
  }
  if (hex === PASS_HASH) {
    state.unlocked = true;
    try { localStorage.setItem(K.unlock, '1'); } catch (e) {}
    closeModal('#unlockModal');
    updateLockChip();
    showToast('اتفتح — شغّل براحتك');
    const a = state.pending;
    state.pending = null;
    if (a && a.type === 'play') playById(a.id, a.queue);
    if (a && a.type === 'download') download(a.id);
    if (a && a.type === 'link') openEmbed(a.item);
  } else {
    $('#passErr').hidden = false;
    $('#passInput').value = '';
    $('#passInput').focus();
  }
}

function updateLockChip() {
  const chip = $('#lockChip');
  chip.hidden = !state.unlocked;
}

/* ---------- rendering ---------- */

function currentTrack() { return state.queue.length ? state.byId.get(state.queue[state.qi]) || null : null; }

function filterTracks(q) {
  const nq = normalize(q);
  if (!nq) return state.tracks;
  return state.tracks.filter((t) => normalize(t.title + ' ' + t.artist).includes(nq));
}

function rowHTML(t, opts) {
  const o = opts || {};
  const playing = currentTrack() && currentTrack().id === t.id;
  const dl = state.downloaded.has(t.id);
  const busy = state.downloading.has(t.id);
  const offlineMissing = !navigator.onLine && !dl;
  const cls = ['row', playing ? 'is-playing' : '', offlineMissing ? 'is-offline' : ''].join(' ').trim();
  const sub = [t.artist, t.duration ? fmtTime(t.duration) : '', (!t.audio && t.video) ? 'يوتيوب' : ''].filter(Boolean).join(' · ');
  return '<li class="' + cls + '" data-id="' + esc(t.id) + '">' +
    '<button class="row-main" type="button" data-act="play" data-id="' + esc(t.id) + '">' +
      artHTML(t) +
      '<span class="row-text">' +
        '<span class="row-title">' + esc(t.title) + '</span>' +
        '<span class="row-sub">' + esc(sub || '—') + '</span>' +
      '</span>' +
    '</button>' +
    '<span class="row-actions">' +
      (o.hideDownload || !t.audio ? '' :
        '<button class="icon-btn' + (dl ? ' is-dl' : '') + '" type="button" data-act="download" data-id="' +
        esc(t.id) + '" aria-label="' + (dl ? 'امسح التحميل' : 'تحميل') + '">' +
        icon(dl ? 'i-check' : 'i-download') + '</button>') +
      '<button class="icon-btn" type="button" data-act="menu" data-id="' + esc(t.id) + '" aria-label="خيارات">' +
        icon('i-dots') + '</button>' +
    '</span>' +
  '</li>';
}

function render() {
  if (state.view === 'library') renderLibrary();
  else if (state.view === 'playlists') renderPlaylists();
  else if (state.view === 'playlist') renderPlaylistView();
  else if (state.view === 'offline') renderOffline();
  updateNowPlaying();
  updateTabs();
}

function renderLibrary() {
  const list = filterTracks(state.query);
  state.listIds = list.map((t) => t.id);
  $('#trackList').innerHTML = list.map((t) => rowHTML(t)).join('');
  const empty = $('#emptyLibrary');
  empty.hidden = list.length > 0;
  empty.textContent = state.query ? 'مفيش حاجة بالاسم ده في مكتبتك.' : 'مفيش أغاني هنا لسه.';
  const q = state.query.trim();
  const yt = $('#ytLink');
  if (q) {
    yt.hidden = false;
    $('#ytLinkText').textContent = 'ابحث عن «' + q + '» على يوتيوب';
    yt.href = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(q);
  } else {
    yt.hidden = true;
  }
  $('#footNote').textContent = state.tracks.length
    ? ar(state.tracks.length) + ' أغنية في المكتبة'
    : 'مفيش أغاني هنا لسه.';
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

function ytUrl(item) {
  return 'https://www.youtube.com/results?search_query=' +
    encodeURIComponent((item.title || '') + ' ' + (item.artist || '')).trim().replace(/ /g, '+');
}

function linkRowHTML(l) {
  const hue = hashHue(l.id);
  return '<li class="row row-link" data-id="' + esc(l.id) + '">' +
    '<button class="row-main" type="button" data-act="play-link" data-id="' + esc(l.id) + '">' +
      '<span class="art"><span class="art-fallback" style="--h:' + hue + '">' + esc(initialOf(l)) + '</span></span>' +
      '<span class="row-text">' +
        '<span class="row-title">' + esc(l.title) + '</span>' +
        '<span class="row-sub">' + esc(l.artist || '—') + '</span>' +
      '</span>' +
    '</button>' +
    '<span class="row-actions"><span class="yt-chip">' + icon('i-out') + '<span>يوتيوب</span></span></span>' +
  '</li>';
}

function renderLinks() {
  const nq = normalize(state.query);
  const list = nq ? state.links.filter((l) => normalize(l.title + ' ' + l.artist).includes(nq)) : state.links;
  $('#linkList').innerHTML = list.map(linkRowHTML).join('');
  $('#linkEmpty').hidden = list.length > 0;
  $('#linkEmpty').textContent = state.query ? 'مفيش لينك بالاسم ده.' : 'مفيش لينكات لسه.';
}

function renderPlaylistView() {
  const p = state.playlists.find((x) => x.id === state.openPlaylist);
  if (!p) { setView('playlists'); return; }
  const ids = p.ids.filter((id) => state.byId.has(id));
  state.listIds = ids;
  $('#plName').textContent = p.name;
  $('#plCount').textContent = ar(ids.length) + ' أغنية';
  $('#plTracks').innerHTML = ids.map((id) => rowHTML(state.byId.get(id))).join('');
  $('#plEmpty').hidden = ids.length > 0;
  $('#plPlayAll').disabled = ids.length === 0;
  $('#plShuffleAll').disabled = ids.length === 0;
}

function renderOffline() {
  const ids = state.tracks.filter((t) => state.downloaded.has(t.id)).map((t) => t.id);
  state.listIds = ids;
  $('#offTracks').innerHTML = ids.map((id) => rowHTML(state.byId.get(id))).join('');
  $('#offEmpty').hidden = ids.length > 0;
  $('#clearDownloads').hidden = ids.length === 0;
  let total = 0;
  ids.forEach((id) => { total += state.sizes.get(id) || 0; });
  $('#offCount').textContent = ar(ids.length) + ' أغنية محمّلة';
  $('#offSize').textContent = total ? 'المساحة: ' + fmtSize(total) : '';
}

function updateTabs() {
  $$('.tab').forEach((t) => t.classList.toggle('is-on', t.dataset.view === state.view));
}

function setView(v, opts) {
  state.view = v;
  if (opts && opts.playlistId !== undefined) state.openPlaylist = opts.playlistId;
  ['library', 'links', 'playlists', 'playlist', 'offline'].forEach((name) => {
    $('#view-' + name).hidden = name !== v;
  });
  render();
  window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
}

/* ---------- now playing UI ---------- */

function updateNowPlaying() {
  const t = currentTrack();
  const mini = $('#mini');
  if (!t) { mini.hidden = true; return; }
  mini.hidden = false;
  const playing = !audio.paused && !audio.ended;

  $('#miniArt').innerHTML = artHTML(t);
  $('#miniTitle').textContent = t.title;
  $('#miniSub').textContent = t.artist || '';
  $('#miniPlay').innerHTML = icon(playing ? 'i-pause' : 'i-play');
  $('#miniPlay').setAttribute('aria-label', playing ? 'إيقاف' : 'تشغيل');

  if (state.embedItem) return;

  $('#bigArt').innerHTML = artHTML(t, 'art-big');
  $('#pTitle').textContent = t.title;
  $('#pArtist').textContent = t.artist || '';
  $('#btnPlay').innerHTML = icon(playing ? 'i-pause' : 'i-play');
  $('#btnPlay').setAttribute('aria-label', playing ? 'إيقاف' : 'تشغيل');

  $('#btnShuffle').classList.toggle('is-on', state.shuffle);
  const rb = $('#btnRepeat');
  rb.classList.toggle('is-on', state.repeat !== 'off');
  rb.innerHTML = icon('i-repeat') + (state.repeat === 'one' ? '<span class="rep-one">١</span>' : '');

  const dl = state.downloaded.has(t.id);
  const b = $('#btnDownload');
  b.classList.toggle('is-dl', dl);
  b.innerHTML = icon(dl ? 'i-check' : 'i-download') + '<span>' + (dl ? 'متحمّلة' : 'تحميل') + '</span>';

  updateProgress();
}

let lastDur = 0;
function updateProgress() {
  const t = currentTrack();
  const dur = isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (t && t.duration) || 0;
  if (dur && dur !== lastDur) {
    lastDur = dur;
    $('#tDur').textContent = fmtTime(dur);
  }
  const pos = audio.currentTime || 0;
  if (!state.seeking) {
    const pct = dur ? Math.min(1000, Math.round((pos / dur) * 1000)) : 0;
    $('#seek').value = String(pct);
    $('#seek').style.setProperty('--p', (pct / 10) + '%');
  }
  $('#miniFill').style.width = (dur ? Math.min(100, (pos / dur) * 100) : 0) + '%';
  $('#tNow').textContent = fmtTime(pos);
}

let rafId = null;
function tick() {
  if (audio.paused || audio.ended) { rafId = null; return; }
  updateProgress();
  rafId = requestAnimationFrame(tick);
}
function startTick() { if (!rafId) rafId = requestAnimationFrame(tick); }

/* ---------- playback ---------- */

async function sourceFor(t) {
  if ('caches' in window) {
    try {
      const cache = await caches.open(AUDIO_CACHE);
      const hit = await cache.match(absUrl(t.audio));
      if (hit) {
        let url = state.blobUrls.get(t.id);
        if (!url) {
          url = URL.createObjectURL(await hit.blob());
          state.blobUrls.set(t.id, url);
        }
        return url;
      }
    } catch (e) { /* fall through to network */ }
  }
  return absUrl(t.audio);
}

function shuffleWith(list, firstId) {
  const rest = list.filter((id) => id !== firstId);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return [firstId].concat(rest);
}

function playById(id, queueIds) {
  const t = state.byId.get(id);
  if (!t) return;
  if (!state.unlocked) { requireUnlock({ type: 'play', id: id, queue: queueIds }); return; }
  if (!t.audio && t.video) { openEmbed(t); return; }
  playNow(id, queueIds);
}

async function playNow(id, queueIds) {
  const t = state.byId.get(id);
  if (!t) return;
  if (!navigator.onLine && !state.downloaded.has(id)) {
    showToast('الأغنية دي مش متحمّلة — مش هتشتغل بدون نت');
    return;
  }
  let q = (queueIds && queueIds.length ? queueIds : (state.listIds.length ? state.listIds : [id]))
    .filter((x) => state.byId.has(x));
  if (!q.length) q = [id];
  state.queue = state.shuffle ? shuffleWith(q, id) : q.slice();
  if (state.queue.indexOf(id) === -1) state.queue = [id];
  state.qi = state.queue.indexOf(id);
  await startTrack(t, true);
}

async function startTrack(t, autoplay) {
  try {
    const src = await sourceFor(t);
    audio.src = src;
    audio.load();
    syncMediaSession(t);
    updateNowPlaying();
    render();
    if (autoplay) {
      await audio.play();
      startTick();
    }
  } catch (err) {
    console.error(err);
    showToast('مش قادر أشغّل الأغنية دي');
  }
}

function togglePlay() {
  const t = currentTrack();
  if (!t) {
    const first = state.listIds[0] || (state.tracks[0] && state.tracks[0].id);
    if (first) playById(first);
    return;
  }
  if (audio.paused) {
    if (!state.unlocked) { requireUnlock({ type: 'play', id: t.id, queue: state.queue.slice() }); return; }
    audio.play().then(startTick).catch(() => showToast('مش قادر أشغّل'));
  } else {
    audio.pause();
  }
}

function nextTrack(auto) {
  if (!state.queue.length) return;
  if (state.repeat === 'one' && auto) { audio.currentTime = 0; audio.play(); return; }
  let i = state.qi + 1;
  if (i >= state.queue.length) {
    if (state.repeat === 'all' || !auto) i = 0;
    else { audio.pause(); audio.currentTime = 0; updateNowPlaying(); return; }
  }
  state.qi = i;
  const t = state.byId.get(state.queue[i]);
  if (t) startTrack(t, true);
}

function prevTrack() {
  if (!state.queue.length) return;
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  let i = state.qi - 1;
  if (i < 0) i = state.repeat === 'off' ? 0 : state.queue.length - 1;
  state.qi = i;
  const t = state.byId.get(state.queue[i]);
  if (t) startTrack(t, true);
}

function syncMediaSession(t) {
  if (!('mediaSession' in navigator)) return;
  try {
    const art = t.cover
      ? [{ src: absUrl(t.cover), sizes: '512x512', type: t.cover.endsWith('.svg') ? 'image/svg+xml' : 'image/jpeg' }]
      : [{ src: absUrl('assets/icons/icon-512.png'), sizes: '512x512', type: 'image/png' }];
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title, artist: t.artist || 'أكرم ميوزك', album: 'أكرم ميوزك', artwork: art,
    });
    navigator.mediaSession.setActionHandler('play', () => { audio.play(); startTick(); });
    navigator.mediaSession.setActionHandler('pause', () => audio.pause());
    navigator.mediaSession.setActionHandler('nexttrack', () => nextTrack(false));
    navigator.mediaSession.setActionHandler('previoustrack', () => prevTrack());
  } catch (e) { /* ignore */ }
}

/* ---------- downloads ---------- */

async function download(id) {
  const t = state.byId.get(id);
  if (!t) return;
  if (!state.unlocked) { requireUnlock({ type: 'download', id: id }); return; }
  if (!('caches' in window)) { showToast('المتصفح ده مش بيدعم التحميل'); return; }
  if (state.downloading.has(id)) return;
  if (!navigator.onLine) { showToast('محتاج نت عشان تحمّل'); return; }
  state.downloading.add(id);
  render();
  try {
    const url = absUrl(t.audio);
    const res = await fetch(url, { cache: 'reload' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const cache = await caches.open(AUDIO_CACHE);
    await cache.put(new Request(url), res.clone());
    let size = 0;
    try { size = (await res.blob()).size; } catch (e) {}
    state.downloaded.add(id);
    state.sizes.set(id, size);
    showToast('اتحمّلت — هتشتغل بدون نت');
  } catch (err) {
    console.error(err);
    showToast('التحميل فشل. جرّب تاني.');
  }
  state.downloading.delete(id);
  render();
}

async function removeDownload(id) {
  if (!('caches' in window)) return;
  try {
    const cache = await caches.open(AUDIO_CACHE);
    await cache.delete(absUrl(state.byId.get(id).audio));
  } catch (e) { console.warn(e); }
  state.downloaded.delete(id);
  state.sizes.delete(id);
  const url = state.blobUrls.get(id);
  if (url) { URL.revokeObjectURL(url); state.blobUrls.delete(id); }
  showToast('اتمسح من الجهاز');
  render();
}

async function clearDownloads() {
  if (!('caches' in window)) return;
  try { await caches.delete(AUDIO_CACHE); } catch (e) { console.warn(e); }
  state.blobUrls.forEach((u) => URL.revokeObjectURL(u));
  state.blobUrls.clear();
  state.downloaded.clear();
  state.sizes.clear();
  showToast('اتمسح كل التحميلات');
  render();
}

/* ---------- playlists ---------- */

function createPlaylist(name) {
  const p = { id: 'pl' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: name.slice(0, 40), ids: [] };
  state.playlists.push(p);
  savePlaylists();
  return p;
}

function addToPlaylist(playlistId, trackId) {
  const p = state.playlists.find((x) => x.id === playlistId);
  if (!p) return;
  if (!p.ids.includes(trackId)) { p.ids.push(trackId); savePlaylists(); }
  const t = state.byId.get(trackId);
  showToast('اتضاف لـ«' + p.name + '»');
  render();
}

function removeFromPlaylist(playlistId, trackId) {
  const p = state.playlists.find((x) => x.id === playlistId);
  if (!p) return;
  p.ids = p.ids.filter((x) => x !== trackId);
  savePlaylists();
  showToast('اتشال من القائمة');
  render();
}

/* ---------- modals ---------- */

function openModal(sel) {
  const m = $(sel);
  m.hidden = false;
  document.body.style.overflow = 'hidden';
}
function closeModal(sel) {
  const m = $(sel);
  m.hidden = true;
  if (!$$('.modal:not([hidden])').length && $('#trackMenu').hidden && !$('#player').classList.contains('is-open')) {
    document.body.style.overflow = '';
  }
}

function openAddModal(trackId) {
  state.addTrack = trackId;
  const ul = $('#pickList');
  if (!state.playlists.length) {
    ul.innerHTML = '<li><button type="button" disabled><span>لسه مفيش قوائم</span></button></li>';
  } else {
    ul.innerHTML = state.playlists.map((p) =>
      '<li><button type="button" data-act="pick-pl" data-id="' + esc(p.id) + '"><span>' + esc(p.name) +
      '</span><span>' + ar(p.ids.length) + '</span></button></li>'
    ).join('');
  }
  openModal('#addModal');
}

function openTrackMenu(id) {
  const t = state.byId.get(id);
  if (!t) return;
  state.menuTrack = id;
  $('#menuTitle').textContent = t.title;
  const dl = state.downloaded.has(id);
  $$('#trackMenu [data-menu]').forEach((b) => {
    const kind = b.dataset.menu;
    if (kind === 'download') b.hidden = dl;
    if (kind === 'remove-download') b.hidden = !dl;
    if (kind === 'remove-pl') b.hidden = state.view !== 'playlist';
  });
  $('#trackMenu').hidden = false;
  document.body.style.overflow = 'hidden';
}
function closeTrackMenu() {
  $('#trackMenu').hidden = true;
  if (!$$('.modal:not([hidden])').length) document.body.style.overflow = '';
}

function embedUrl(l) {
  // A specific video id embeds on YouTube's own player with no API key.
  // The old listType=search embed was retired by YouTube, so without an id
  // the honest fallback is to open the search page in a new tab.
  return l && l.video ? 'https://www.youtube.com/embed/' + encodeURIComponent(l.video) : '';
}

function openEmbed(l) {
  if (!state.unlocked) { requireUnlock({ type: 'link', item: l }); return; }
  if (!l.video) {
    window.open(ytUrl(l), '_blank', 'noopener');
    return;
  }
  state.embedItem = l;
  audio.pause();
  $('#bigArt').hidden = true;
  $('.seek').hidden = true;
  $('.controls').hidden = true;
  $('#btnDownload').hidden = true;
  $('#btnAddPl').hidden = true;
  $('#embedWrap').hidden = false;
  $('#embed').src = embedUrl(l);
  state.embedItem = l;
  $('#pTitle').textContent = l.title;
  $('#pArtist').textContent = (l.artist ? l.artist + ' · ' : '') + 'من يوتيوب';
  $('#embedOut').href = 'https://www.youtube.com/watch?v=' + encodeURIComponent(l.video);
  openPlayer();
}

function resetPlayer() {
  if (!state.embedItem) return;
  state.embedItem = null;
  try { $('#embed').src = 'about:blank'; } catch (e) {}
  $('#embedWrap').hidden = true;
  $('#bigArt').hidden = false;
  $('.seek').hidden = false;
  $('.controls').hidden = false;
  $('#btnDownload').hidden = false;
  $('#btnAddPl').hidden = false;
  updateNowPlaying();
}

function openPlayer() {
  $('#player').hidden = false;
  requestAnimationFrame(() => $('#player').classList.add('is-open'));
  document.body.style.overflow = 'hidden';
}
function closePlayer() {
  resetPlayer();
  $('#player').classList.remove('is-open');
  setTimeout(() => {
    if (!$('#player').classList.contains('is-open')) {
      $('#player').hidden = true;
      if (!$$('.modal:not([hidden])').length && $('#trackMenu').hidden) document.body.style.overflow = '';
    }
  }, 340);
}

let toastTimer = null;
function showToast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

/* ---------- install / offline ---------- */

function setupInstall() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.installEvt = e;
    if (!window.matchMedia('(display-mode: standalone)').matches) $('#installBtn').hidden = false;
  });
  window.addEventListener('appinstalled', () => {
    state.installEvt = null;
    $('#installBtn').hidden = true;
    showToast('اتثبّت — هتلاقيه على الشاشة');
  });
  $('#installBtn').addEventListener('click', async () => {
    if (!state.installEvt) return;
    state.installEvt.prompt();
    try { await state.installEvt.userChoice; } catch (e) {}
    state.installEvt = null;
    $('#installBtn').hidden = true;
  });
  if (window.matchMedia('(display-mode: standalone)').matches) $('#installBtn').hidden = true;
}

function setupNetwork() {
  const sync = () => { render(); };
  window.addEventListener('online', () => { showToast('رجعت الشبكة'); sync(); });
  window.addEventListener('offline', () => { showToast('بقيت بدون نت — المحمّل بس هو اللي هيشتغل'); sync(); });
}

function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('sw', e));
  });
}

/* ---------- events ---------- */

function bindEvents() {
  // image fallback (error does not bubble; capture it)
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!img || img.tagName !== 'IMG') return;
    const holder = img.parentElement;
    if (!holder || !holder.classList.contains('art')) return;
    holder.innerHTML = '<span class="art-fallback" style="--h:' + (img.dataset.hue || 24) + '">' +
      esc(img.dataset.fb || '؟') + '</span>';
  }, true);

  $('#search').addEventListener('input', (e) => {
    state.query = e.target.value;
    $('#clearSearch').hidden = !state.query;
    if (state.view === 'links') renderLinks();
    else if (state.view !== 'library') setView('library');
    else renderLibrary();
  });
  $('#clearSearch').addEventListener('click', () => {
    state.query = '';
    $('#search').value = '';
    $('#clearSearch').hidden = true;
    if (state.view === 'links') renderLinks(); else renderLibrary();
    $('#search').focus();
  });

  $$('.tab').forEach((tab) => tab.addEventListener('click', () => setView(tab.dataset.view)));

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    const id = el.dataset.id;
    if (act === 'play') { playById(id, state.listIds); }
    else if (act === 'menu') { openTrackMenu(id); }
    else if (act === 'download') {
      if (state.downloaded.has(id)) removeDownload(id); else download(id);
    } else if (act === 'play-link') {
      const l = state.links.find((x) => x.id === id);
      if (l) openEmbed(l);
    } else if (act === 'open-pl') { setView('playlist', { playlistId: id }); }
    else if (act === 'pick-pl') { addToPlaylist(id, state.addTrack); closeModal('#addModal'); }
  });

  // mini player
  $('#miniPlay').addEventListener('click', togglePlay);
  $('#miniNext').addEventListener('click', () => nextTrack(false));
  $('#miniArt').addEventListener('click', () => { resetPlayer(); openPlayer(); });
  $('#miniMeta').addEventListener('click', () => { resetPlayer(); openPlayer(); });

  // full player
  $('#playerClose').addEventListener('click', closePlayer);
  $('#btnPlay').addEventListener('click', togglePlay);
  $('#btnNext').addEventListener('click', () => nextTrack(false));
  $('#btnPrev').addEventListener('click', prevTrack);
  $('#btnShuffle').addEventListener('click', () => {
    state.shuffle = !state.shuffle;
    savePrefs();
    const t = currentTrack();
    if (state.shuffle && t) {
      state.queue = shuffleWith(state.queue, t.id);
      state.qi = 0;
    }
    showToast(state.shuffle ? 'عشوائي شغال' : 'عشوائي مقفول');
    updateNowPlaying();
  });
  $('#btnRepeat').addEventListener('click', () => {
    state.repeat = state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off';
    savePrefs();
    showToast(state.repeat === 'off' ? 'التكرار مقفول' : state.repeat === 'all' ? 'تكرار القائمة' : 'تكرار الأغنية');
    updateNowPlaying();
  });
  $('#btnDownload').addEventListener('click', () => {
    const t = currentTrack();
    if (!t) return;
    if (state.downloaded.has(t.id)) removeDownload(t.id); else download(t.id);
  });
  $('#btnAddPl').addEventListener('click', () => {
    const t = currentTrack();
    if (t) openAddModal(t.id);
  });
  $('#playerMenu').addEventListener('click', () => {
    const t = currentTrack();
    if (t) openTrackMenu(t.id);
  });

  // seek
  const seek = $('#seek');
  seek.addEventListener('input', () => {
    state.seeking = true;
    const dur = audio.duration || 0;
    $('#tNow').textContent = fmtTime((seek.value / 1000) * dur);
  });
  seek.addEventListener('change', () => {
    const dur = audio.duration || 0;
    if (dur) audio.currentTime = (seek.value / 1000) * dur;
    state.seeking = false;
  });

  // audio events
  audio.addEventListener('play', () => { updateNowPlaying(); startTick(); });
  audio.addEventListener('pause', () => updateNowPlaying());
  audio.addEventListener('ended', () => { if (state.repeat === 'one') { audio.currentTime = 0; audio.play(); } else nextTrack(true); });
  audio.addEventListener('loadedmetadata', () => { lastDur = 0; updateProgress(); });
  audio.addEventListener('error', () => {
    if (!audio.src) return;
    showToast('في مشكلة في الملف ده');
  });

  // unlock modal
  $('#passGo').addEventListener('click', submitUnlock);
  $('#passInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitUnlock(); });
  $('#lockChip').addEventListener('click', () => {
    state.unlocked = false;
    try { localStorage.removeItem(K.unlock); } catch (e) {}
    audio.pause();
    updateLockChip();
    showToast('اتقفل تاني');
  });

  // playlists
  $('#newPlaylistBtn').addEventListener('click', () => {
    $('#promptInput').value = '';
    openModal('#promptModal');
    setTimeout(() => $('#promptInput').focus(), 120);
  });
  $('#promptGo').addEventListener('click', () => {
    const name = $('#promptInput').value.trim();
    if (!name) { $('#promptInput').focus(); return; }
    const p = createPlaylist(name);
    closeModal('#promptModal');
    if (state.addTrack) { addToPlaylist(p.id, state.addTrack); state.addTrack = null; }
    if (state.view === 'playlists') render();
    showToast('اتعملت «' + p.name + '»');
  });
  $('#promptInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#promptGo').click(); });

  $('#addNew').addEventListener('click', () => {
    closeModal('#addModal');
    $('#promptInput').value = '';
    openModal('#promptModal');
    setTimeout(() => $('#promptInput').focus(), 120);
  });

  $('#plBack').addEventListener('click', () => setView('playlists'));
  $('#plPlayAll').addEventListener('click', () => {
    const p = state.playlists.find((x) => x.id === state.openPlaylist);
    if (!p) return;
    const ids = p.ids.filter((id) => state.byId.has(id));
    if (ids.length) playById(ids[0], ids);
  });
  $('#plShuffleAll').addEventListener('click', () => {
    const p = state.playlists.find((x) => x.id === state.openPlaylist);
    if (!p) return;
    const ids = p.ids.filter((id) => state.byId.has(id));
    if (!ids.length) return;
    const pick = ids[Math.floor(Math.random() * ids.length)];
    const wasShuffle = state.shuffle;
    state.shuffle = true;
    playById(pick, ids);
    if (!wasShuffle) { state.shuffle = wasShuffle; savePrefs(); }
  });
  $('#plDelete').addEventListener('click', () => {
    const p = state.playlists.find((x) => x.id === state.openPlaylist);
    if (!p) return;
    state.playlists = state.playlists.filter((x) => x.id !== p.id);
    savePlaylists();
    setView('playlists');
    showToast('اتمسحت «' + p.name + '»');
  });

  // offline view
  $('#clearDownloads').addEventListener('click', clearDownloads);

  // closing modals / sheets
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) {
      const modal = e.target.closest('.modal');
      if (modal) closeModal('#' + modal.id);
      if (e.target.closest('#trackMenu')) closeTrackMenu();
    }
    if (e.target.id === 'unlockModal' || e.target.id === 'promptModal' || e.target.id === 'addModal') closeModal('#' + e.target.id);
    if (e.target.id === 'trackMenu') closeTrackMenu();
  });

  // track menu actions
  $$('#trackMenu [data-menu]').forEach((b) => {
    b.addEventListener('click', () => {
      const id = state.menuTrack;
      const kind = b.dataset.menu;
      closeTrackMenu();
      if (!id) return;
      if (kind === 'play') playById(id, state.listIds);
      else if (kind === 'add') openAddModal(id);
      else if (kind === 'download') download(id);
      else if (kind === 'remove-download') removeDownload(id);
      else if (kind === 'remove-pl') removeFromPlaylist(state.openPlaylist, id);
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('#player').hidden) closePlayer();
      $$('.modal:not([hidden])').forEach((m) => closeModal('#' + m.id));
      if (!$('#trackMenu').hidden) closeTrackMenu();
    }
  });

  // swipe down on player to close
  let startY = null;
  $('#player').addEventListener('touchstart', (e) => {
    if ($('#player').scrollTop > 4) return;
    startY = e.touches[0].clientY;
  }, { passive: true });
  $('#player').addEventListener('touchmove', (e) => {
    if (startY == null) return;
    const dy = e.touches[0].clientY - startY;
    if (dy > 110) { startY = null; closePlayer(); }
  }, { passive: true });
  $('#player').addEventListener('touchend', () => { startY = null; }, { passive: true });
}

/* ---------- init ---------- */

async function init() {
  loadPrefs();
  loadPlaylists();
  try { state.unlocked = localStorage.getItem(K.unlock) === '1'; } catch (e) {}
  updateLockChip();
  bindEvents();
  setupInstall();
  setupNetwork();
  registerSW();
  await loadTracks();
  await refreshDownloaded();
  render();
}

init();
