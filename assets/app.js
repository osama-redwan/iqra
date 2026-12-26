'use strict';
/* =========================================================
   اقرأ — مكتبة قراءة شخصية
   ========================================================= */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const ARD = '٠١٢٣٤٥٦٧٨٩';
const ar = n => String(n).replace(/\d/g, d => ARD[+d]);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const stripTags = s => String(s).replace(/<sup[^>]*>.*?<\/sup>/g, '').replace(/<[^>]+>/g, '');
const normAr = s => String(s)
  .replace(/[\u064b-\u0652\u0670\u06d6-\u06ed\u0640]/g, '')
  .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
  .replace(/[٠-٩]/g, d => String(ARD.indexOf(d)));

/* ------------------------- قاعدة البيانات ------------------------- */
const DB = (() => {
  let p = null;
  const open = () => {
    if (!p) p = new Promise((res, rej) => {
      const r = indexedDB.open('iqra', 1);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains('docs')) db.createObjectStore('docs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs');
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return p;
  };
  const run = async (store, mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction(store, mode);
      const req = fn(t.objectStore(store));
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
  };
  return {
    get: (s, k) => run(s, 'readonly', o => o.get(k)),
    put: (s, v, k) => run(s, 'readwrite', o => (k === undefined ? o.put(v) : o.put(v, k))),
    del: (s, k) => run(s, 'readwrite', o => o.delete(k)),
    all: s => run(s, 'readonly', o => o.getAll()),
    keys: s => run(s, 'readonly', o => o.getAllKeys()),
  };
})();

/* ------------------------- الحالة ------------------------- */
const S = {
  builtin: [],        // meta list from books/index.json
  uploads: [],        // meta list of added books
  docs: new Map(),    // id -> full doc
  pos: {},            // id -> {ch,bi,delta,frac,at}
  marks: [],          // [{id,bookId,ch,bi,text,note,at}]
  shelves: [],        // [{id,name,at}]
  assign: {},         // bookId -> [shelfId]
  settings: { fs: 20, lh: 1.95, theme: 'auto', font: 'amiri' },
  filter: 'all',
  status: 'reading',
  query: '',
  stats: { minutes: 0 },
  highlights: [],
  covers: {},
};

const SETTINGS_KEY = 'iqra.settings';
const loadSettings = () => {
  try { Object.assign(S.settings, JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')); } catch (e) {}
};
const saveSettings = () => {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(S.settings));
  applySettings();
};
function applySettings() {
  const root = document.documentElement;
  const dark = S.settings.theme === 'dark' ||
    (S.settings.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  root.dataset.theme = dark ? 'dark' : 'light';
  root.dataset.font = S.settings.font;
  root.style.setProperty('--fs', S.settings.fs + 'px');
  root.style.setProperty('--lh', String(S.settings.lh));
  const m = document.querySelector('meta[name=theme-color]');
  if (m) m.setAttribute('content', dark ? '#0e1311' : '#0d5c4a');
}

/* ------------------------- أدوات واجهة ------------------------- */
let toastT;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastT);
  toastT = setTimeout(() => { t.hidden = true; }, 2200);
}
const SHEETS = ['toc', 'aa', 'add', 'search', 'fn', 'menu'];
function openSheet(id) {
  closeSheets(true);
  $('#scrim').hidden = false;
  const s = $('#sheet-' + id);
  if (s) s.hidden = false;
}
function closeSheets(keepScrim) {
  SHEETS.forEach(id => { const el = $('#sheet-' + id); if (el) el.hidden = true; });
  if (!keepScrim) $('#scrim').hidden = true;
}
$('#scrim').addEventListener('click', () => closeSheets());
$$('[data-close]').forEach(b => b.addEventListener('click', () => closeSheets()));

/* ------------------------- التنقل ------------------------- */
const VIEWS = ['library', 'book', 'shelves', 'settings'];
let currentView = 'library';
function showView(name, push = true) {
  VIEWS.forEach(v => { const el = $('#view-' + v); if (el) el.hidden = (v !== name); });
  currentView = name;
  $$('#tabbar .tab').forEach(t => t.classList.toggle('active', t.dataset.view === name));
  if (push && history.state?.view !== name) history.pushState({ view: name }, '');
  window.scrollTo(0, 0);
}
$$('#tabbar .tab').forEach(t => {
  if (t.dataset.view) t.addEventListener('click', () => {
    if (t.dataset.view === 'shelves') renderShelves();
    if (t.dataset.view === 'settings') renderSettings();
    showView(t.dataset.view);
  });
});
window.addEventListener('popstate', e => {
  if (R.doc) { closeReader(); return; }
  const v = e.state?.view || 'library';
  if (v === 'shelves') renderShelves();
  if (v === 'settings') renderSettings();
  showView(v, false);
});

/* ------------------------- بيانات المكتبة ------------------------- */
async function loadLibrary() {
  loadSettings(); applySettings();
  S.pos = (await DB.get('kv', 'pos')) || {};
  mergeLocalPositions();
  S.marks = (await DB.get('kv', 'marks')) || [];
  S.shelves = (await DB.get('kv', 'shelves')) || [];
  S.assign = (await DB.get('kv', 'assign')) || {};
  S.uploads = (await DB.get('kv', 'uploads')) || [];
  S.stats = (await DB.get('kv', 'stats')) || { minutes: 0 };
  S.highlights = (await DB.get('kv', 'highlights')) || [];
  S.covers = (await DB.get('kv', 'covers')) || {};
  try {
    const r = await fetch('./books/index.json', { cache: 'no-cache' });
    S.builtin = (await r.json()).books || [];
  } catch (e) { S.builtin = []; }
  renderLibrary();
  renderContinue();
  renderStats();
}

const allMeta = () => [...S.builtin, ...S.uploads];
const metaById = id => allMeta().find(b => b.id === id);
const seriesOf = meta => meta.series ? allMeta().filter(b => b.series === meta.series).sort((a, b) => a.order - b.order) : null;

/* ------------------------- حفظ الكتب للعمل دون اتصال ------------------------- */
const BOOKS_CACHE = 'iqra-books';
const bookUrl = id => new URL('./books/' + id + '.json', location.href).href;

async function openBooksCache() {
  try { return await caches.open(BOOKS_CACHE); } catch (e) { return null; }
}
async function offlineReadyCount() {
  const c = await openBooksCache();
  if (!c) return 0;
  let n = 0;
  for (const m of S.builtin) { if (await c.match(bookUrl(m.id))) n++; }
  return n;
}
async function prefetchBooks() {
  const c = await openBooksCache();
  if (!c || !navigator.onLine) return;
  for (const m of S.builtin) {
    const u = bookUrl(m.id);
    if (await c.match(u)) continue;
    try {
      const r = await fetch(u, { cache: 'no-store' });
      if (!r.ok) continue;
      await c.put(u, r.clone());
    } catch (e) { return; }
  }
  refreshOfflineRow();
}

async function refreshOfflineRow() {
  const el = document.querySelector('#offline-row .sr-hint');
  if (!el) return;
  const n = await offlineReadyCount();
  el.textContent = ar(n) + ' من ' + ar(S.builtin.length) + ' — تُنزَّل تلقائيًا للقراءة دون اتصال';
}

/* ------------------------- الغلاف ------------------------- */
function coverHTML(meta, cls = '') {
  const img = S.covers[meta.id] || (meta.series ? S.covers['series:' + meta.series] : null);
  if (img) {
    return `<div class="cover cv-img ${cls}"><img src="${img}" alt="${esc(meta.title)}">
      <span class="cv-badge2">${esc(meta.series || '')}</span></div>`;
  }
  const idx = Math.abs(hash(meta.series || meta.id)) % 6;
  return `<div class="cover cv-${idx + 1} ${cls}">
    ${meta.series ? `<div class="cv-series">${esc(meta.series)}</div>` : '<div class="cv-series">&#8203;</div>'}
    <div class="cv-title">${esc(meta.title)}</div>
    <div class="cv-rule"></div>
    <div class="cv-sub">${esc(meta.subtitle || meta.author || '')}</div>
  </div>`;
}
function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }

/* ------------------------- المكتبة ------------------------- */
function visibleShelves() {
  return [{ id: 'all', name: 'الكل' }, { id: 'reading', name: 'أقرأه الآن' }, { id: 'new', name: 'لم يبدأ' },
  ...S.shelves.map(s => ({ id: s.id, name: s.name }))];
}
function inShelf(meta, shelf) {
  if (shelf === 'all') return true;
  if (shelf === 'reading') { const p = S.pos[meta.id]; return p && p.frac < 0.995; }
  if (shelf === 'new') return !S.pos[meta.id];
  return (S.assign[meta.id] || []).includes(shelf);
}
function renderChips() {
  const wrap = $('#shelf-chips');
  wrap.innerHTML = visibleShelves().map(s =>
    `<button class="chip ${S.filter === s.id ? 'active' : ''}" data-shelf="${s.id}">${esc(s.name)}</button>`).join('');
  $$('.chip', wrap).forEach(c => c.addEventListener('click', () => {
    S.filter = c.dataset.shelf;
    if (c.dataset.shelf !== 'all') {
      S.status = 'all';
      $$('#status-tabs button').forEach(x => x.classList.toggle('on', x.dataset.status === 'all'));
    }
    renderChips(); renderLibrary();
  }));
}

function inStatus(meta, st) {
  if (st === 'all') return true;
  const p = S.pos[meta.id];
  if (st === 'reading') return !!(p && p.frac < 0.995);
  if (st === 'done') return !!p && p.frac >= 0.995;
  if (st === 'saved') return S.marks.some(x => x.bookId === meta.id);
  return true;
}

function renderLibrary() {
  renderChips();
  const q = normAr(S.query.trim());
  let items = allMeta().filter(m => inShelf(m, S.filter) && inStatus(m, S.status));
  if (q) items = items.filter(m => normAr(m.title + ' ' + (m.subtitle || '') + ' ' + (m.series || '')).includes(q));

  // اجمع السلاسل في بطاقة واحدة
  const seen = new Set(); const cards = [];
  for (const m of items) {
    if (m.series) {
      if (seen.has(m.series)) continue;
      seen.add(m.series);
      cards.push({ type: 'series', meta: m, parts: seriesOf(m).filter(p => inShelf(p, S.filter) || true) });
    } else cards.push({ type: 'book', meta: m });
  }

  const grid = $('#library-grid');
  grid.innerHTML = cards.map(c => {
    if (c.type === 'series') {
      const parts = c.parts;
      const prog = Math.round(100 * parts.reduce((a, p) => a + progressOf(p.id), 0) / Math.max(1, parts.length));
      return `<div class="bookcard" data-series="${esc(c.meta.series)}">
        ${coverHTML({ ...c.meta, title: c.meta.series, subtitle: `${ar(parts.length)} أقسام` })}
        <div class="bc-title">${esc(c.meta.series)}</div>
        <div class="bc-meta">${ar(parts.length)} أقسام</div>
        <div class="bc-prog"><i style="width:${prog}%"></i></div>
      </div>`;
    }
    const m = c.meta; const p = progressOf(m.id);
    const done = p >= 0.995;
    return `<div class="bookcard" data-book="${esc(m.id)}">
      ${coverHTML(m)}
      ${done ? '<span class="bc-badge2">تمّ</span>' : ''}
      <div class="bc-title">${esc(m.title)}</div>
      <div class="bc-meta">${m.type === 'pdf' ? 'ملف PDF' : ar(m.chapters || 0) + ' فصلًا'}${p > 0 ? ' · <span class="bc-pct">' + ar(Math.round(p * 100)) + '٪</span>' : ''}</div>
      <div class="bc-prog"><i style="width:${Math.round(p * 100)}%"></i></div>
    </div>`;
  }).join('');

  $('#lib-empty').hidden = cards.length > 0;
  $$('.bookcard', grid).forEach(el => {
    el.addEventListener('click', () => {
      if (el.dataset.series) return openSeries(el.dataset.series);
      openBook(el.dataset.book);
    });
  });
}
const progressOf = id => (S.pos[id] ? Math.min(1, S.pos[id].frac) : 0);

function openSeries(name) {
  const parts = allMeta().filter(b => b.series === name).sort((a, b) => a.order - b.order);
  openSheet('menu');
  $('#menu-body').innerHTML = `<div class="toc-list">${parts.map(p => `
    <div class="toc-row" data-book="${esc(p.id)}">
      <span class="tr-t">${esc(p.title)}</span>
      <span class="tr-cur">${ar(Math.round(progressOf(p.id) * 100))}٪</span>
    </div>`).join('')}</div>`;
  $$('#menu-body .toc-row').forEach(r => r.addEventListener('click', () => { closeSheets(); openBook(r.dataset.book); }));
}

function renderContinue() {
  const entries = Object.entries(S.pos).filter(([id, p]) => p && p.frac < 0.995 && metaById(id));
  entries.sort((a, b) => (b[1].at || 0) - (a[1].at || 0));
  const card = $('#continue-card');
  if (!entries.length) { card.innerHTML = ''; return; }
  const [id, p] = entries[0];
  const m = metaById(id);
  const total = m.chapters || 0;
  const left = Math.max(0, total - (p.ch + 1));
  card.innerHTML = `<div class="cont2" data-book="${esc(id)}">
    <div class="c2-cover">${coverHTML(m)}</div>
    <div class="c2-body">
      <div class="c2-kicker">تابع القراءة</div>
      <div class="c2-title">${esc(m.title)}</div>
      <div class="c2-ch">${esc(p.chTitle || '')}</div>
      <div class="cont-bar"><i style="width:${Math.round(p.frac * 100)}%"></i></div>
      <div class="c2-meta"><span>${ar(Math.round(p.frac * 100))}٪</span><span>${left ? 'بقي ' + ar(left) + ' فصلًا' : 'الفصل الأخير'}</span></div>
    </div>
    <button class="c2-go">أكمل</button>
  </div>`;
  $('.cont2', card).addEventListener('click', () => resume(id));
}

function renderStats() {
  const metas = allMeta();
  const done = metas.filter(m => progressOf(m.id) >= 0.995).length;
  const reading = metas.filter(m => { const p = S.pos[m.id]; return p && p.frac < 0.995; }).length;
  const mins = Math.round(S.stats.minutes || 0);
  $('#stats-row').innerHTML = `
    <div class="stat"><b>${ar(reading)}</b><span>قيد القراءة</span></div>
    <div class="stat"><b>${ar(done)}</b><span>كتب مكتملة</span></div>
    <div class="stat"><b>${ar(mins)}</b><span>دقيقة قراءة</span></div>`;
}

$$('#status-tabs button').forEach(b => b.addEventListener('click', () => {
  S.status = b.dataset.status;
  $$('#status-tabs button').forEach(x => x.classList.toggle('on', x === b));
  renderLibrary();
}));

$('#lib-search').addEventListener('input', debounce(e => { S.query = e.target.value; renderLibrary(); }, 140));
$('#btn-search-all').addEventListener('click', () => openSearch(null));

/* ------------------------- صفحة الكتاب ------------------------- */
let currentBookId = null;
async function openBook(id, push = true) {
  const meta = metaById(id);
  if (!meta) return;
  currentBookId = id;
  showView('book', push);
  $('#book-head-title').textContent = meta.title;

  const p = S.pos[id];
  const hero = $('#book-hero');
  hero.innerHTML = `<div class="hero-c">
    <div>${coverHTML(meta)}</div>
    <h2>${esc(meta.title)}</h2>
    ${meta.subtitle ? `<div class="hi-sub">${esc(meta.subtitle)}</div>` : ''}
    <div class="meta-chips">
      <span>${esc(meta.author || '')}</span>
      ${meta.role ? `<span>${esc(meta.role)}</span>` : ''}
      ${meta.type === 'pdf' ? '<span>ملف PDF</span>' : `<span>${ar(meta.chapters || 0)} فصلًا</span>`}
      ${meta.year ? `<span>${esc(meta.year)}</span>` : ''}
      ${p ? `<span>${ar(Math.round(p.frac * 100))}٪ مقروء</span>` : ''}
    </div>
    <div class="hero-actions">
      <button class="btn primary" id="btn-read">${p ? 'أكمل القراءة' : 'ابدأ القراءة'}</button>
      ${meta.type === 'pdf' ? '<button class="btn" id="btn-pdf-ext">فتح في عارض الجهاز</button>' : '<button class="btn" id="btn-book-search">بحث في الكتاب</button>'}
    </div>
  </div>`;

  const body = $('#book-body');
  body.innerHTML = `<div class="section"><h3>عن الكتاب</h3><div id="book-about"></div></div>
    <div class="section"><h3>${meta.type === 'pdf' ? 'الملف' : 'الفصول'}</h3><div id="book-toc-wrap"></div></div>
    <div class="section"><h3>العلامات والملاحظات</h3><div id="book-marks-wrap"></div></div>`;

  if (meta.type === 'pdf') {
    $('#book-toc-wrap').innerHTML = `<div class="set-note">هذا الكتاب ملف PDF محفوظ في التطبيق. يُقرأ داخل التطبيق على صور صفحاته كما طُبعت، وله وضع «النص» للبحث وتكبير الخط.</div>`;
    $('#btn-read').textContent = p ? 'أكمل القراءة' : 'اقرأ الآن';
    $('#btn-read').addEventListener('click', () => openPdfAsText(id));
    const ext = $('#btn-pdf-ext');
    if (ext) ext.addEventListener('click', () => openPdf(id));
  } else {
    const doc = await getDoc(id);
    if (!doc) { $('#book-toc-wrap').innerHTML = '<div class="set-note">تعذّر تحميل الكتاب. تأكد من الاتصال ثم أعد المحاولة.</div>'; return; }
    const curCh = S.pos[id]?.ch ?? -1;
    const chars = doc.chapters.reduce((a, c) => a + c.blocks.reduce((x, b) => x + b.t.length, 0), 0);
    const paras = (doc.chapters[0]?.blocks || []).filter(b => b.k === 'p').slice(0, 2).map(b => stripTags(b.t));
    const excerpt = paras.join(' ').slice(0, 330);
    $('#book-about').innerHTML = `<div class="about-card">
      <div class="ab-line">${esc(meta.author || '')}${meta.role ? ' · ' + esc(meta.role) : ''} · ${ar(doc.chapters.length)} فصلًا · ${ar(Math.round(chars / 1000))} ألف حرف</div>
      ${excerpt ? `<div class="ab-ex">${esc(excerpt)}…</div>` : ''}
    </div>`;
    $('#book-toc-wrap').innerHTML = `<div class="toc-list">${doc.chapters.map((c, i) => `
      <div class="toc-row" data-ch="${i}">
        <span class="tr-n">${ar(i + 1)}</span>
        <span class="tr-t">${esc(c.t || 'فصل')}</span>
        ${i === curCh ? '<span class="tr-cur">موضعك</span>' : ''}
      </div>`).join('')}</div>`;
    $$('#book-toc-wrap .toc-row').forEach(r => r.addEventListener('click', () => openReader(id, +r.dataset.ch)));
    $('#btn-read').addEventListener('click', () => resume(id));
    $('#btn-book-search').addEventListener('click', () => openSearch(id));
  }
  renderMarks(id);
  $('#book-menu').onclick = () => bookMenu(id);
  $$('[data-back]').forEach(b => { if (b.dataset.back === 'library') b.onclick = () => showView('library'); });
}

async function openPdf(id) {
  const blob = await DB.get('blobs', id);
  if (!blob) return toast('الملف غير موجود');
  const url = URL.createObjectURL(blob);
  window.open(url, '_blank');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function renderMarks(id) {
  const wrap = $('#book-marks-wrap');
  if (!wrap) return;
  const list = S.marks.filter(m => m.bookId === id).sort((a, b) => b.at - a.at);
  if (!list.length) { wrap.innerHTML = '<div class="set-note">لا علامات بعد. أثناء القراءة اضغط «Aa» ثم «ضع علامة في موضعي» أو «أضف ملاحظة».</div>'; return; }
  wrap.innerHTML = `<div class="toc-list">${list.map(m => `
    <div class="mark-row" data-mark="${esc(m.id)}">
      <div class="mr-txt">${m.note ? '<b>ملاحظة:</b> ' + esc(m.note) : esc(m.text || '')}
        <div class="mr-meta">${esc(m.chTitle || '')}</div></div>
      <button class="mr-del" data-del="${esc(m.id)}">حذف</button>
    </div>`).join('')}</div>`;
  $$('.mark-row', wrap).forEach(r => r.addEventListener('click', e => {
    if (e.target.dataset.del) return;
    const m = S.marks.find(x => x.id === r.dataset.mark);
    openReader(m.bookId, m.ch, m.bi);
  }));
  $$('.mr-del', wrap).forEach(b => b.addEventListener('click', async e => {
    e.stopPropagation();
    S.marks = S.marks.filter(x => x.id !== b.dataset.del);
    await DB.put('kv', S.marks, 'marks');
    renderMarks(id); toast('حُذفت العلامة');
  }));
}

function bookMenu(id) {
  const meta = metaById(id);
  const shelves = S.shelves;
  const mine = S.assign[id] || [];
  openSheet('menu');
  $('#menu-body').innerHTML = `
    <div class="field"><label>الرفوف</label>
      ${shelves.length ? shelves.map(s => `<label class="set-row" style="border:0;padding:10px 0">
        <input type="checkbox" data-sh="${esc(s.id)}" ${mine.includes(s.id) ? 'checked' : ''}>
        <span class="sr-label">${esc(s.name)}</span></label>`).join('')
      : '<div class="set-note">لا رفوف بعد. أنشئ رفًا من صفحة «الرفوف».</div>'}
    </div>
    ${meta.type === 'pdf' ? '' : '<button class="btn wide" id="m-search">بحث في الكتاب</button>'}
    <div style="height:10px"></div>
    <button class="btn wide" id="m-cover">${S.covers[id] ? 'تغيير غلاف الكتاب' : 'إضافة غلاف للكتاب'}</button>
    <input type="file" id="m-cover-in" accept="image/*" hidden>
    <div style="height:10px"></div>
    ${meta.source === 'upload' ? '<button class="btn wide set-danger" id="m-del">حذف الكتاب من المكتبة</button>' : ''}
  `;
  $$('#menu-body [data-sh]').forEach(cb => cb.addEventListener('change', async () => {
    const list = new Set(S.assign[id] || []);
    cb.checked ? list.add(cb.dataset.sh) : list.delete(cb.dataset.sh);
    S.assign[id] = [...list];
    await DB.put('kv', S.assign, 'assign');
    renderChips(); renderShelves();
    toast(cb.checked ? 'أُضيف إلى الرف' : 'أُزيل من الرف');
  }));
  const ms = $('#m-search'); if (ms) ms.onclick = () => { closeSheets(); openSearch(id); };
  const mc = $('#m-cover'), mci = $('#m-cover-in');
  if (mc) mc.onclick = () => mci.click();
  if (mci) mci.onchange = async () => { if (mci.files[0]) { await setCover(id, mci.files[0]); closeSheets(); } };
  const md = $('#m-del'); if (md) md.onclick = async () => {
    if (!confirm('حذف «' + meta.title + '» من المكتبة؟')) return;
    await DB.del('docs', id); await DB.del('blobs', id);
    S.uploads = S.uploads.filter(b => b.id !== id);
    await DB.put('kv', S.uploads, 'uploads');
    delete S.assign[id]; delete S.pos[id];
    await DB.put('kv', S.assign, 'assign'); await DB.put('kv', S.pos, 'pos');
    closeSheets(); renderLibrary(); renderContinue(); showView('library');
    toast('حُذف الكتاب');
  };
}

/* ------------------------- تحميل نص الكتاب ------------------------- */
async function getDoc(id) {
  if (S.docs.has(id)) return S.docs.get(id);
  const meta = metaById(id);
  if (!meta) return null;
  let doc = null;
  if (meta.source === 'upload') doc = await DB.get('docs', id);
  else {
    const u = bookUrl(id);
    try {
      const r = await fetch(u);
      if (r.ok) doc = await r.json();
    } catch (e) { doc = null; }
    if (!doc) {
      const c = await openBooksCache();
      const hit = c ? await c.match(u) : null;
      if (hit) { try { doc = await hit.json(); } catch (e) { doc = null; } }
    }
  }
  if (doc) S.docs.set(id, doc);
  return doc;
}

/* ------------------------- قارئ PDF ------------------------- */
let pdfjsPromise = null;
function loadPdfjsLegacy() {
  return new Promise((res, rej) => {
    const sc = document.createElement('script');
    sc.src = './vendor/pdf/pdf.min.js';
    sc.onload = () => {
      try {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdf/pdf.worker.min.js';
        res(window.pdfjsLib);
      } catch (e) { rej(e); }
    };
    sc.onerror = () => rej(new Error('pdfjs'));
    document.head.appendChild(sc);
  });
}
function loadPdfjs() {
  if (window.__pdfjs) return Promise.resolve(window.__pdfjs);
  if (pdfjsPromise) return pdfjsPromise;
  pdfjsPromise = (async () => {
    try {
      const mod = await import('./vendor/pdf/pdf6.min.mjs');
      mod.GlobalWorkerOptions.workerSrc = './vendor/pdf/pdf6.worker.min.mjs';
      window.__pdfjs = mod;
      return mod;
    } catch (e) {
      const legacy = await loadPdfjsLegacy();
      window.__pdfjs = legacy;
      return legacy;
    }
  })();
  return pdfjsPromise;
}

async function openPdfReader(id, page) {
  const meta = metaById(id);
  if (!meta) return;
  const blob = await DB.get('blobs', id);
  if (!blob) return toast('الملف غير موجود');
  let pdfjs;
  try { pdfjs = await loadPdfjs(); } catch (e) { return toast('تعذّر تحميل قارئ PDF'); }
  const data = new Uint8Array(await blob.arrayBuffer());
  let pdf;
  try {
    pdf = await pdfjs.getDocument({
      data,
      useSystemFonts: false,
      disableFontFace: true,
      isEvalSupported: false,
      cMapUrl: './vendor/pdf/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: './vendor/pdf/standard_fonts/',
    }).promise;
  } catch (e) {
    try { pdf = await pdfjs.getDocument({ data }).promise; }
    catch (e2) { return toast('تعذّرت قراءة الملف'); }
  }
  R.id = id;
  R.doc = { isPdf: true, pdf, pages: pdf.numPages, title: meta.title };
  const saved = S.pos[id]?.ch || 0;
  R.ch = Math.max(0, Math.min(page != null ? page : saved, pdf.numPages - 1));
  $('#view-reader').hidden = false;
  $('#rd-book').textContent = meta.title;
  markTheme();
  startReading();
  history.pushState({ reader: true }, '');
  await renderPdfPage();
}

// بعض ملفات PDF تخزّن رابطة لام-ألف بترتيب معكوس (مثال: «األولى» بدل «الأولى»)
function fixArabicPdf(s) {
  return s
    .replace(/\s+([\u064B-\u065F\u0670])/g, '$1')      // الحركة تُلصق بالحرف قبلها
    .replace(/\s*\u0640\s*/g, '\u0640')                // التطويل داخل الكلمة
    .replace(/\u0627([\u0623\u0625\u0622])\u0644/g, (m, h) => '\u0627\u0644' + h);
}

function groupPdfLines(items) {
  const lines = [];
  for (const it of items) {
    if (!it.str) continue;
    const y = it.transform ? it.transform[5] : 0;
    const x = it.transform ? it.transform[4] : 0;
    let line = lines.find(l => Math.abs(l.y - y) < 3.2);
    if (!line) { line = { y, parts: [] }; lines.push(line); }
    line.parts.push({ x, s: it.str, w: it.width || 0, h: it.height || 10 });
  }
  lines.sort((a, b) => b.y - a.y);
  return lines.map(l => {
    l.parts.sort((a, b) => b.x - a.x);          // من اليمين إلى اليسار
    let out = '';
    let prev = null;
    for (const p of l.parts) {
      const str = p.s;
      if (!str) continue;
      if (!out) { out = str; prev = p; continue; }
      const gap = prev ? (prev.x - p.x - (p.w || 0)) : 0;
      const thresh = Math.max(1.2, (p.h || 10) * 0.18);
      // الحركات والتطويل تأتي أجزاءً منفصلة؛ تُلصق بالكلمة ولا تُفصل بمسافة
      const marks = /^[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]+$/.test(str);
      const glue = marks || /\u0640$/.test(out) || /^\u0640/.test(str);
      const needSpace = !glue && (gap > thresh || /[\u060c.:!?\u061b\u061f»\]]$/.test(out));
      out += (needSpace ? ' ' : '') + str;
      prev = p;
    }
    try { out = out.normalize('NFKC'); } catch (e) {}
    out = fixArabicPdf(out);
    return out.replace(/\s+/g, ' ').trim();
  }).filter(Boolean);
}

async function extractPdfText(pdf, onProgress) {
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    let items = [];
    try { items = (await page.getTextContent()).items || []; } catch (e) { items = []; }
    pages.push(groupPdfLines(items));
    if (onProgress && i % 5 === 0) onProgress(i, pdf.numPages);
    page.cleanup && page.cleanup();
  }
  return pages;
}

function pdfPagesToChapters(pages) {
  const AR_END = /[.:!?؟।»]$/;
  return pages.map((lines, idx) => {
    const blocks = [];
    let buf = '';
    for (const ln of lines) {
      if (!buf) buf = ln;
      else if (/\u0640\s*$/.test(buf)) buf = buf.replace(/\u0640+\s*$/, '') + ln.replace(/^\s*\u0640+/, '');
      else buf = buf + ' ' + ln;
      if (AR_END.test(ln) || buf.length > 420) { blocks.push({ k: 'p', t: esc(buf) }); buf = ''; }
    }
    if (buf.trim()) blocks.push({ k: 'p', t: esc(buf) });
    return { t: 'صفحة ' + (idx + 1), blocks, fns: {} };
  });
}

async function openPdfAsText(id, page) {
  const meta = metaById(id);
  const blob = await DB.get('blobs', id);
  if (!blob) return toast('الملف غير موجود');
  let pdfjs;
  try { pdfjs = await loadPdfjs(); } catch (e) { return toast('تعذّر تحميل قارئ PDF'); }
  const data = new Uint8Array(await blob.arrayBuffer());
  let pdf;
  try { pdf = await pdfjs.getDocument({ data }).promise; }
  catch (e) { return toast('تعذّرت قراءة الملف'); }

  R.id = id;
  // ملفات PDF تُفتح على الصفحة كما طُبعت (وضع الصورة) افتراضيًا، والنص خيار للبحث وتكبير الخط
  R.doc = { isPdf: true, pdf, pages: pdf.numPages, title: meta.title, mode: 'image' };
  const imgBtn = $('#rd-img');
  if (imgBtn) { imgBtn.hidden = false; imgBtn.textContent = 'النص'; }
  $('#view-reader').hidden = false;
  $('#rd-book').textContent = meta.title;
  $('#rd-article').classList.remove('pdf-mode');
  markTheme();
  startReading();
  history.pushState({ reader: true }, '');
  const saved = S.pos[id]?.ch || 0;
  R.ch = Math.max(0, Math.min(page != null ? page : saved, pdf.numPages - 1));
  await renderPdfPage();
}

async function ensurePdfText() {
  if (R.doc.chapters) return R.doc.chapters;
  const id = R.id, pdf = R.doc.pdf;
  $('#rd-article').classList.remove('pdf-mode');
  $('#rd-article').innerHTML = '<div class="set-note" style="padding:24px 8px;text-align:center">جارٍ تجهيز نص الكتاب…</div>';
  const cached = await DB.get('kv', 'pdftext.v4.' + id);
  let chapters;
  if (cached && cached.pages === pdf.numPages) {
    chapters = cached.chapters;
  } else {
    const pages = await extractPdfText(pdf);
    chapters = pdfPagesToChapters(pages);
    DB.put('kv', { pages: pdf.numPages, chapters, at: Date.now() }, 'pdftext.v4.' + id);
  }
  R.doc.chapters = chapters;
  return chapters;
}

async function renderPdfPage() {
  const art = $('#rd-article');
  art.innerHTML = '';
  art.classList.add('pdf-mode');
  const pdf = R.doc.pdf;
  const page = await pdf.getPage(R.ch + 1);
  const base = page.getViewport({ scale: 1 });
  const width = Math.min(art.clientWidth || window.innerWidth - 40, 900);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const vp = page.getViewport({ scale: (width / base.width) * dpr });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  canvas.style.width = '100%';
  // اتجاه الرسم يجب أن يكون من اليسار: الصفحة تُرسم حرفًا حرفًا بإحداثياتها،
  // فإذا ورث الـcanvas اتجاه الصفحة (rtl) انعكست الحروف وقراءتها في كل ملفات PDF
  canvas.style.direction = 'ltr';
  canvas.dataset.page = String(R.ch);
  art.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  ctx.direction = 'ltr';
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  $('#rd-chapter').textContent = 'صفحة ' + ar(R.ch + 1) + ' من ' + ar(R.doc.pages);
  renderChapterNav();
  updateProgress();
  $('#rd-scroll').scrollTop = 0;
}

/* ------------------------- القارئ ------------------------- */
const R = { doc: null, id: null, ch: 0, rendered: 0, blocks: [], chTitle: '' };
let readTimer = null, readSecs = 0;
function startReading() {
  if (readTimer) return;
  readTimer = setInterval(() => {
    if (document.hidden) return;
    readSecs += 10;
    if (readSecs >= 30) { S.stats.minutes = (S.stats.minutes || 0) + readSecs / 60; readSecs = 0; DB.put('kv', S.stats, 'stats'); }
  }, 10000);
}
function stopReading() {
  if (readTimer) { clearInterval(readTimer); readTimer = null; }
  if (readSecs > 5) { S.stats.minutes = (S.stats.minutes || 0) + readSecs / 60; DB.put('kv', S.stats, 'stats'); renderStats(); }
  readSecs = 0;
}
const CHUNK = 220;

async function openReader(id, ch = 0, bi = null, delta = 0) {
  const meta = metaById(id);
  if (!meta) return;
  if (meta.type === 'pdf') return openPdfAsText(id, ch);
  const doc = await getDoc(id);
  if (!doc) return toast('تعذّر تحميل الكتاب');
  R.doc = doc; R.id = id; R.ch = Math.max(0, Math.min(ch, doc.chapters.length - 1));
  R.savedBi = bi; R.savedDelta = delta;
  $('#view-reader').hidden = false;
  markTheme();
  if (ch > 0) toast('متابعة من: ' + (S.pos[id]?.chTitle || 'الفصل ' + ar(ch + 1)));
  startReading();
  history.pushState({ reader: true }, '');
  renderChapter();
}

async function closeReader() {
  stopReading();
  await savePosNow();
  $('#view-reader').hidden = true;
  $('#rd-article').classList.remove('pdf-mode');
  const ib = $('#rd-img'); if (ib) ib.hidden = true;
  R.doc = null;
  if (currentBookId) openBook(currentBookId, false); else showView('library', false);
}

async function renderChapter() {
  const doc = R.doc, ch = doc.chapters[R.ch];
  R.blocks = ch.blocks || [];
  R.chTitle = ch.t || '';
  R.rendered = 0;
  R.fns = ch.fns || {};
  $('#rd-book').textContent = doc.title;
  $('#rd-chapter').textContent = R.chTitle;
  const art = $('#rd-article');
  art.innerHTML = `<h1 class="ch" data-bi="-1">${esc(R.chTitle || '')}</h1>`;
  appendChunk();
  // ضع علامة الوصول إن وُجدت
  if (R.savedBi != null && R.savedBi >= 0) {
    while (R.rendered <= R.savedBi && R.rendered < R.blocks.length) appendChunk();
    try { await document.fonts.ready; } catch (e) {}
    const el = art.querySelector(`[data-bi="${R.savedBi}"]`);
    const sc = $('#rd-scroll');
    if (el) {
      const r = el.getBoundingClientRect(), srect = sc.getBoundingClientRect();
      sc.scrollTop = Math.max(0, (r.top - srect.top) - 6 - (R.savedDelta || 0));
    } else sc.scrollTop = 0;
    R.savedBi = null;
  } else {
    $('#rd-scroll').scrollTop = 0;
  }
  renderChapterNav();
  updateProgress();
}

function blockHTML(b, i) {
  const k = b.k;
  let cls = '';
  if (k === 'h1') cls = 'h2'; else if (k === 'h2') cls = 'h3'; else if (k === 'h3' || k === 'h4') cls = 'h4';
  let html = b.t.replace(/﴿([^﴾]*)﴾/g, '<span class="quran">﴿$1﴾</span>');
  if (k === 'p') return `<p data-bi="${i}">${html}</p>`;
  if (k === 'v') return `<p class="v" data-bi="${i}">${html}</p>`;
  if (k === 'tbl') return `<div class="tbl" data-bi="${i}">${html}</div>`;
  return `<div class="${cls}" data-bi="${i}">${html}</div>`;
}

function appendChunk() {
  const art = $('#rd-article');
  const end = Math.min(R.blocks.length, R.rendered + CHUNK);
  const frag = document.createElement('div');
  frag.innerHTML = R.blocks.slice(R.rendered, end).map((b, j) => blockHTML(b, R.rendered + j)).join('');
  while (frag.firstChild) art.appendChild(frag.firstChild);
  R.rendered = end;
  applyHighlights();
}

$('#rd-scroll').addEventListener('scroll', () => {
  const sc = $('#rd-scroll');
  if (R.rendered < R.blocks.length && sc.scrollTop + sc.clientHeight > sc.scrollHeight - 900) appendChunk();
  updateProgress();
  savePos();
}, { passive: true });

function renderChapterNav() {
  const nav = $('#rd-chnav');
  if (pdfImageMode()) {
    nav.innerHTML = `<button ${R.ch === 0 ? 'disabled' : ''} id="nav-prev">‹ الصفحة السابقة</button>
      <button ${R.ch >= R.doc.pages - 1 ? 'disabled' : ''} id="nav-next">الصفحة التالية ›</button>`;
    const p1 = $('#nav-prev'), x1 = $('#nav-next');
    if (p1) p1.onclick = () => goChapter(-1);
    if (x1) x1.onclick = () => goChapter(1);
    return;
  }
  const n = R.doc.chapters.length;
  nav.innerHTML = `<button ${R.ch === 0 ? 'disabled' : ''} id="nav-prev">‹ الفصل السابق</button>
    <button ${R.ch >= n - 1 ? 'disabled' : ''} id="nav-next">الفصل التالي ›</button>`;
  const p = $('#nav-prev'), x = $('#nav-next');
  if (p) p.onclick = () => goChapter(-1);
  if (x) x.onclick = () => goChapter(1);
}
function goChapter(d) {
  if (pdfImageMode()) {
    R.ch = Math.max(0, Math.min(R.doc.pages - 1, R.ch + d));
    renderPdfPage();
    savePosNow();
    return;
  }
  savePos(true);
  R.ch = Math.max(0, Math.min(R.doc.chapters.length - 1, R.ch + d));
  R.savedBi = null;
  renderChapter();
  $('#rd-scroll').scrollTop = 0;
}

function chapterFraction() {
  if (!R.doc) return 0;
  const sc = $('#rd-scroll');
  if (sc.scrollHeight <= sc.clientHeight + 4) return 1;
  return Math.min(1, sc.scrollTop / (sc.scrollHeight - sc.clientHeight));
}
function overallFraction() {
  if (!R.doc) return 0;
  if (R.doc.isPdf && R.doc.mode === 'image') return Math.min(1, (R.ch + 1) / R.doc.pages);
  const n = R.doc.chapters.length;
  return Math.min(1, (R.ch + chapterFraction()) / n);
}
function updateProgress() {
  if (!R.doc) return;
  const f = overallFraction();
  $('#rd-progress i').style.width = (f * 100).toFixed(2) + '%';
  const pct = ar(Math.round(f * 100)) + '٪';
  $('#rd-pct').textContent = pct;
  const sl = $('#rd-slider');
  if (sl && document.activeElement !== sl) {
    sl.value = (R.doc.isPdf && R.doc.mode === 'image')
      ? String(Math.round((R.ch / Math.max(1, R.doc.pages - 1)) * 1000))
      : String(Math.round(chapterFraction() * 1000));
  }
}

function currentBlock() {
  if (!R.doc) return { bi: 0, delta: 0 };
  const sc = $('#rd-scroll'), srect = sc.getBoundingClientRect();
  const els = $$('#rd-article [data-bi]');
  let bi = 0, delta = 0;
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (r.bottom > srect.top + 6) { bi = +el.dataset.bi; delta = r.top - srect.top - 6; break; }
  }
  return { bi, delta };
}

function persistPosSync(id, obj) {
  try { localStorage.setItem('iqra.pos.' + id, JSON.stringify(obj)); } catch (e) {}
}

function mergeLocalPositions() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || k.indexOf('iqra.pos.') !== 0) continue;
      const id = k.slice(9);
      let obj = null;
      try { obj = JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) {}
      if (!obj || typeof obj.at !== 'number') continue;
      const cur = S.pos[id];
      if (!cur || (cur.at || 0) < obj.at) S.pos[id] = obj;
    }
  } catch (e) {}
}

async function savePosNow() {
  if (!R.doc || !R.id) return;
  if (R.doc.isPdf && R.doc.mode === 'image') {
    const obj = { ch: R.ch, bi: 0, delta: 0, frac: (R.ch + 1) / R.doc.pages, chTitle: 'صفحة ' + (R.ch + 1), at: Date.now() };
    S.pos[R.id] = obj;
    persistPosSync(R.id, obj);
    await DB.put('kv', S.pos, 'pos');
    renderContinue();
    return;
  }
  const { bi, delta } = currentBlock();
  const frac = overallFraction();
  const obj = { ch: R.ch, bi, delta: Math.round(delta), frac, chTitle: R.chTitle, at: Date.now() };
  S.pos[R.id] = obj;
  persistPosSync(R.id, obj);
  await DB.put('kv', S.pos, 'pos');
  renderContinue();
}
const savePos = debounce(savePosNow, 500);

function resume(id) {
  const p = S.pos[id];
  if (p) openReader(id, p.ch, p.bi, p.delta);
  else openReader(id, 0);
}

function savePosSyncOnly() {
  if (!R.doc || !R.id) return;
  let obj;
  if (R.doc.isPdf && R.doc.mode === 'image') {
    obj = { ch: R.ch, bi: 0, delta: 0, frac: (R.ch + 1) / R.doc.pages, chTitle: 'صفحة ' + (R.ch + 1), at: Date.now() };
  } else {
    const { bi, delta } = currentBlock();
    obj = { ch: R.ch, bi, delta: Math.round(delta), frac: overallFraction(), chTitle: R.chTitle, at: Date.now() };
  }
  S.pos[R.id] = obj;
  persistPosSync(R.id, obj);
  DB.put('kv', S.pos, 'pos');
}
window.addEventListener('visibilitychange', () => { if (document.hidden) savePosSyncOnly(); });
window.addEventListener('pagehide', savePosSyncOnly);
window.addEventListener('blur', () => { if (R.doc) savePosSyncOnly(); });

/* --- أزرار القارئ --- */
$('#rd-back').onclick = () => closeReader();
$('#rd-toc').onclick = openToc;
$('#rd-toc2').onclick = openToc;
$('#rd-aa').onclick = openAa;
$('#rd-mark').onclick = () => { if (pdfImageMode()) return toast('العلامات متاحة في وضع النص'); addBookmark(''); };
const rdImgBtn = $('#rd-img');
if (rdImgBtn) rdImgBtn.onclick = () => togglePdfMode();
$('#rd-minus').onclick = () => stepFont(-1);
$('#rd-plus').onclick = () => stepFont(1);
$('#rd-slider').addEventListener('input', e => {
  if (pdfImageMode()) {
    const pg = Math.round((+e.target.value / 1000) * Math.max(1, R.doc.pages - 1));
    if (pg !== R.ch) { R.ch = pg; renderPdfPage(); savePosNow(); }
    return;
  }
  const sc = $('#rd-scroll');
  const max = sc.scrollHeight - sc.clientHeight;
  if (max > 0) sc.scrollTop = max * (+e.target.value / 1000);
});
$$('#rd-themes button').forEach(b => b.addEventListener('click', () => {
  S.settings.theme = b.dataset.theme;
  saveSettings();
  markTheme();
}));

function stepFont(d) {
  S.settings.fs = Math.max(16, Math.min(32, S.settings.fs + d));
  saveSettings();
  toast('حجم الخط ' + ar(S.settings.fs));
}
function markTheme() {
  $$('#rd-themes button').forEach(b => b.classList.toggle('on', b.dataset.theme === S.settings.theme));
}

/* --- الحواشي --- */
$('#rd-article').addEventListener('click', e => {
  const sup = e.target.closest('sup.fn');
  if (!sup) return;
  const n = sup.dataset.n;
  const txt = R.fns[n];
  openSheet('fn');
  $('#fn-body').innerHTML = `<div class="fn-item"><b>${ar(n)}</b><span>${esc(txt || '—')}</span></div>`;
});

/* --- التحديد: نسخ / تمييز / ملاحظة / مشاركة --- */
const selMenu = $('#sel-menu');
let selInfo = null;
function hideSelMenu() { selMenu.hidden = true; }

document.addEventListener('selectionchange', () => {
  const art = $('#rd-article');
  if (!R.doc || !art) return;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return hideSelMenu();
  const text = sel.toString().replace(/\s+/g, ' ').trim();
  if (text.length < 2) return hideSelMenu();
  const range = sel.getRangeAt(0);
  if (!art.contains(range.commonAncestorContainer)) return hideSelMenu();
  const node = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
  const blk = node && node.closest ? node.closest('[data-bi]') : null;
  let start = null, end = null;
  if (blk) {
    try {
      const pre = document.createRange();
      pre.selectNodeContents(blk);
      pre.setEnd(range.startContainer, range.startOffset);
      start = pre.toString().length;
      end = start + range.toString().length;
    } catch (e) { start = end = null; }
  }
  selInfo = { text, bi: blk ? +blk.dataset.bi : null, ch: R.ch, start, end };
  const rect = range.getBoundingClientRect();
  if (!rect || (!rect.width && !rect.height)) return hideSelMenu();
  selMenu.hidden = false;
  selMenu.style.top = Math.max(8, rect.top - 50) + 'px';
  selMenu.style.left = Math.max(8, Math.min(window.innerWidth - 230, rect.left + rect.width / 2 - 115)) + 'px';
});

$$('#sel-menu button').forEach(b => b.addEventListener('mousedown', e => e.preventDefault()));

$$('#sel-menu button').forEach(b => b.addEventListener('click', async () => {
  if (!selInfo) return;
  const { text, bi, ch, start, end } = selInfo;
  const info = selInfo;
  selInfo = null;
  const act = b.dataset.sel;
  hideSelMenu();
  try { window.getSelection().removeAllRanges(); } catch (e) {}
  if (act === 'copy' || (act === 'share' && !navigator.share)) {
    try { await navigator.clipboard.writeText(text); toast('نُسخ النص'); }
    catch (e) { toast('تعذّر النسخ'); }
    return;
  }
  if (act === 'share') {
    try { await navigator.share({ text }); } catch (e) {}
    return;
  }
  if (act === 'hl') {
    S.highlights.push({ id: 'h' + Date.now().toString(36), bookId: R.id, ch, bi, text, start, end, at: Date.now() });
    await DB.put('kv', S.highlights, 'highlights');
    applyHighlights();
    toast('تم التمييز');
    return;
  }
  if (act === 'note') { showNoteSheet(text, bi, ch); }
}));

function wrapRange(el, start, end) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
  const nodes = [];
  let pos = 0;
  while (walker.nextNode()) { nodes.push(walker.currentNode); pos += walker.currentNode.nodeValue.length; }
  if (start >= pos) return;
  let acc = 0;
  for (const node of nodes.slice()) {
    const len = node.nodeValue.length;
    const nStart = acc, nEnd = acc + len;
    acc = nEnd;
    if (nEnd <= start || nStart >= end) continue;
    const s0 = Math.max(0, start - nStart);
    const e0 = Math.min(len, end - nStart);
    let target = node;
    if (e0 < target.nodeValue.length) target.splitText(e0);
    if (s0 > 0) target = target.splitText(s0);
    const m = document.createElement('mark');
    m.className = 'hl';
    target.parentNode.replaceChild(m, target);
    m.appendChild(target);
  }
}

function applyHighlights() {
  if (!R.doc) return;
  const list = S.highlights.filter(h => h.bookId === R.id && h.ch === R.ch && h.bi != null && h.start != null && h.end != null);
  if (!list.length) return;
  $$('#rd-article [data-bi]').forEach(el => {
    if (el.dataset.hlDone === '1') return;
    const bi = +el.dataset.bi;
    const mine = list.filter(h => h.bi === bi).sort((a, b) => b.start - a.start);
    if (!mine.length) return;
    mine.forEach(h => { try { wrapRange(el, h.start, h.end); } catch (e) {} });
    el.dataset.hlDone = '1';
  });
}

function showNoteSheet(text, bi, ch) {
  openSheet('fn');
  $('#fn-body').innerHTML = `
    <div class="set-note" style="padding:0 0 10px">النص المحدد: «${esc(text).slice(0, 140)}»</div>
    <div class="field"><label>ملاحظتك</label><input type="text" id="note-in" placeholder="اكتب ملاحظتك"></div>
    <button class="btn primary wide" id="note-save">حفظ الملاحظة</button>`;
  $('#note-save').onclick = async () => {
    const v = ($('#note-in').value || '').trim();
    if (!v) return toast('اكتب الملاحظة أولًا');
    S.marks.push({
      id: 'm' + Date.now().toString(36), bookId: R.id, ch, bi,
      chTitle: R.chTitle, text: String(text).slice(0, 160), note: v, at: Date.now(),
    });
    await DB.put('kv', S.marks, 'marks');
    closeSheets();
    toast('حُفظت الملاحظة');
  };
}

function pdfImageMode() { return !!(R.doc && R.doc.isPdf && R.doc.mode === 'image'); }

async function togglePdfMode() {
  if (!R.doc || !R.doc.isPdf) return;
  if (R.doc.mode === 'image') {
    const chapters = await ensurePdfText();
    const totalChars = chapters.reduce((a, c) => a + c.blocks.reduce((x, b) => x + b.t.length, 0), 0);
    if (totalChars < 200) {
      await renderPdfPage();
      return toast('لا نص في هذا الملف؛ يبقى على وضع الصورة');
    }
    R.doc.mode = 'text';
    $('#rd-article').classList.remove('pdf-mode');
    $('#rd-img').textContent = 'الصورة';
    renderChapter();
  } else {
    R.doc.mode = 'image';
    $('#rd-img').textContent = 'النص';
    await renderPdfPage();
  }
}

/* --- الفهرس --- */
function openToc() {
  const doc = R.doc;
  openSheet('toc');
  if (pdfImageMode() && !doc.chapters) {
    const prows = [];
    for (let i = 0; i < doc.pages; i++) {
      prows.push(`<div class="toc-row ${i === R.ch ? 'lvl3' : ''}" data-pg="${i}"><span class="tr-n">${ar(i + 1)}</span><span class="tr-t">صفحة ${ar(i + 1)}</span>${i === R.ch ? '<span class="tr-cur">هنا</span>' : ''}</div>`);
    }
    $('#toc-body').innerHTML = `<div class="toc-list">${prows.join('')}</div>`;
    $$('#toc-body .toc-row').forEach(r => r.addEventListener('click', async () => {
      closeSheets();
      R.ch = +r.dataset.pg;
      await renderPdfPage();
      savePosNow();
    }));
    return;
  }
  const rows = [];
  doc.chapters.forEach((c, i) => {
    rows.push(`<div class="toc-row ${i === R.ch ? 'lvl3' : ''}" data-ch="${i}"><span class="tr-n">${ar(i + 1)}</span><span class="tr-t">${esc(c.t || 'فصل')}</span>${i === R.ch ? '<span class="tr-cur">هنا</span>' : ''}</div>`);
    if (i === R.ch) {
      c.blocks.forEach((b, j) => {
        if (b.k === 'h1' || b.k === 'h2') {
          rows.push(`<div class="toc-row lvl3" data-ch="${i}" data-bi="${j}"><span class="tr-t">${esc(stripTags(b.t))}</span></div>`);
        }
      });
    }
  });
  $('#toc-body').innerHTML = `<div class="toc-list">${rows.join('')}</div>`;
  $$('#toc-body .toc-row').forEach(r => r.addEventListener('click', () => {
    closeSheets();
    const ch = +r.dataset.ch;
    if (r.dataset.bi) {
      if (ch === R.ch) {
        const el = $(`#rd-article [data-bi="${r.dataset.bi}"]`);
        if (el) { const sc = $('#rd-scroll'); sc.scrollTop += el.getBoundingClientRect().top - sc.getBoundingClientRect().top - 6; }
      } else { savePos(); R.ch = ch; R.savedBi = +r.dataset.bi; renderChapter(); }
    } else if (ch !== R.ch) { savePos(); R.ch = ch; R.savedBi = null; renderChapter(); $('#rd-scroll').scrollTop = 0; }
  }));
}

/* --- إعدادات القراءة --- */
function openAa() {
  openSheet('aa');
  const s = S.settings;
  $('#aa-body').innerHTML = `
    <div class="field"><label>حجم الخط</label>
      <div class="set-row" style="border:0;padding:0">
        <input type="range" id="aa-fs" min="16" max="32" step="1" value="${s.fs}" style="width:100%">
      </div>
      <div class="set-note" style="padding:6px 0 0">${ar(s.fs)} نقطة</div>
    </div>
    <div class="field"><label>تباعد الأسطر</label>
      <div class="seg" id="aa-lh">
        ${[[1.7, 'ضيق'], [1.95, 'متوسط'], [2.3, 'واسع']].map(([v, n]) => `<button data-lh="${v}" class="${Math.abs(s.lh - v) < .01 ? 'on' : ''}">${n}</button>`).join('')}
      </div>
    </div>
    <div class="field"><label>الخط</label>
      <div class="seg" id="aa-font">
        <button data-font="amiri" class="${s.font === 'amiri' ? 'on' : ''}">أميري</button>
        <button data-font="sans" class="${s.font === 'sans' ? 'on' : ''}">واضح</button>
      </div>
    </div>
    <div class="field"><label>المظهر</label>
      <div class="seg" id="aa-theme">
        ${[['auto', 'تلقائي'], ['light', 'نهاري'], ['dark', 'ليلي']].map(([v, n]) => `<button data-theme="${v}" class="${s.theme === v ? 'on' : ''}">${n}</button>`).join('')}
      </div>
    </div>
    <button class="btn wide" id="aa-mark">ضع علامة في موضعي</button>
    <div style="height:12px"></div>
    <div class="field"><label>ملاحظة على هذا الموضع</label>
      <input type="text" id="aa-note" placeholder="اكتب ملاحظتك هنا">
    </div>
    <button class="btn primary wide" id="aa-note-save">أضف الملاحظة</button>`;
  $('#aa-fs').addEventListener('input', e => {
    S.settings.fs = +e.target.value; saveSettings();
    $('#aa-body .set-note').textContent = ar(S.settings.fs) + ' نقطة';
  });
  $$('#aa-lh button').forEach(b => b.onclick = () => { S.settings.lh = +b.dataset.lh; saveSettings(); openAa(); });
  $$('#aa-font button').forEach(b => b.onclick = () => { S.settings.font = b.dataset.font; saveSettings(); openAa(); });
  $$('#aa-theme button').forEach(b => b.onclick = () => { S.settings.theme = b.dataset.theme; saveSettings(); openAa(); });
  $('#aa-mark').onclick = () => addBookmark('');
  $('#aa-note-save').onclick = () => {
    const v = ($('#aa-note').value || '').trim();
    if (!v) return toast('اكتب الملاحظة أولًا');
    addBookmark(v);
    $('#aa-note').value = '';
  };
}

async function addBookmark(note) {
  const { bi } = currentBlock();
  const blk = R.blocks[bi];
  const m = {
    id: 'm' + Date.now().toString(36),
    bookId: R.id, ch: R.ch, bi,
    chTitle: R.chTitle,
    text: (stripTags(blk ? blk.t : '') || R.chTitle).slice(0, 160),
    note: note || '',
    at: Date.now(),
  };
  S.marks.push(m);
  await DB.put('kv', S.marks, 'marks');
  toast(note ? 'حُفظت الملاحظة' : 'وُضعت العلامة');
}

/* ------------------------- البحث ------------------------- */
function openSearch(bookId) {
  openSheet('search');
  const scopeLabel = bookId ? (metaById(bookId)?.title || 'الكتاب') : 'كل الكتب';
  $('#search-body').innerHTML = `
    <div class="srch-input">
      <input id="s-q" type="search" placeholder="اكتب كلمة أو عبارة" autofocus>
    </div>
    <div class="set-note" style="padding:0 0 10px">النطاق: ${esc(scopeLabel)}${bookId ? '' : ' — البحث في نصوص الكتب كلها'}</div>
    <div id="s-res"></div>`;
  const input = $('#s-q');
  input.addEventListener('input', debounce(() => doSearch(bookId, input.value.trim()), 260));
  input.focus();
}

async function doSearch(bookId, q) {
  const box = $('#s-res');
  if (!q || q.length < 2) { box.innerHTML = ''; return; }
  box.innerHTML = '<div class="set-note">جارٍ البحث…</div>';
  const nq = normAr(q);
  const out = [];
  const ids = bookId ? [bookId] : allMeta().filter(m => m.type !== 'pdf').map(m => m.id);
  for (const id of ids) {
    const doc = await getDoc(id);
    if (!doc) continue;
    for (let ci = 0; ci < doc.chapters.length; ci++) {
      const c = doc.chapters[ci];
      for (let bi = 0; bi < c.blocks.length; bi++) {
        const raw = stripTags(c.blocks[bi].t);
        if (!normAr(raw).includes(nq)) continue;
        out.push({ id, title: doc.title, ch: ci, bi, chTitle: c.t, text: raw });
        if (out.length >= 80) break;
      }
      if (out.length >= 80) break;
    }
    if (out.length >= 80) break;
  }
  if (!out.length) { box.innerHTML = '<div class="set-note">لا نتائج.</div>'; return; }
  box.innerHTML = out.map((r, i) => `<div class="res" data-i="${i}">
      <div class="res-book">${esc(r.title)} · ${esc(r.chTitle || '')}</div>
      <div class="res-txt">${highlight(r.text, q)}</div>
    </div>`).join('');
  $$('.res', box).forEach(el => el.addEventListener('click', () => {
    const r = out[+el.dataset.i];
    closeSheets();
    openReader(r.id, r.ch, r.bi);
  }));
}
function highlight(text, q) {
  const i = normAr(text).indexOf(normAr(q));
  const start = Math.max(0, i - 60);
  let s = text.slice(start, start + 220);
  const rel = i - start;
  if (rel >= 0 && rel + q.length <= s.length) {
    s = esc(s.slice(0, rel)) + '<mark>' + esc(s.slice(rel, rel + q.length)) + '</mark>' + esc(s.slice(rel + q.length));
  } else s = esc(s);
  return (start > 0 ? '…' : '') + s + '…';
}

/* ------------------------- الرفوف ------------------------- */
function renderShelves() {
  const wrap = $('#shelves-list');
  const auto = [{ id: 'reading', name: 'أقرأه الآن', count: allMeta().filter(m => inShelf(m, 'reading')).length },
  { id: 'new', name: 'لم يبدأ', count: allMeta().filter(m => inShelf(m, 'new')).length }];
  const mine = S.shelves.map(s => ({ ...s, count: allMeta().filter(m => (S.assign[m.id] || []).includes(s.id)).length }));
  wrap.innerHTML = [...auto, ...mine].map(s => `<div class="shelf-card" data-shelf="${esc(s.id)}">
      <span class="sc-name">${esc(s.name)}</span>
      <span class="sc-count">${ar(s.count)} كتابًا</span>
      ${s.at ? `<button class="sc-del" data-del="${esc(s.id)}">حذف</button>` : ''}
    </div>`).join('');
  $$('.shelf-card', wrap).forEach(c => c.addEventListener('click', e => {
    if (e.target.dataset.del) return;
    S.filter = c.dataset.shelf;
    S.status = 'all';
    $$('#status-tabs button').forEach(x => x.classList.toggle('on', x.dataset.status === 'all'));
    renderLibrary(); showView('library');
  }));
  $$('.sc-del', wrap).forEach(b => b.addEventListener('click', async e => {
    e.stopPropagation();
    if (!b.dataset.armed) {
      b.dataset.armed = '1'; b.textContent = 'تأكيد الحذف';
      setTimeout(() => { if (b.dataset.armed) { delete b.dataset.armed; b.textContent = 'حذف'; } }, 3500);
      return;
    }
    S.shelves = S.shelves.filter(s => s.id !== b.dataset.del);
    Object.keys(S.assign).forEach(k => { S.assign[k] = S.assign[k].filter(x => x !== b.dataset.del); });
    await DB.put('kv', S.shelves, 'shelves'); await DB.put('kv', S.assign, 'assign');
    if (S.filter === b.dataset.del) S.filter = 'all';
    renderShelves(); renderLibrary(); toast('حُذف الرف');
  }));
}
function toggleShelfForm(show) {
  const f = $('#shelf-new-form'); if (!f) return;
  const on = show == null ? f.hidden : show;
  f.hidden = !on;
  if (on) { const i = $('#shelf-name'); i.value = ''; i.focus(); }
}
$('#shelf-new').onclick = () => toggleShelfForm();
$('#shelf-cancel').onclick = () => toggleShelfForm(false);
async function createShelf() {
  const nm = ($('#shelf-name').value || '').trim();
  if (!nm) return toast('اكتب اسم الرف');
  if (S.shelves.some(x => x.name === nm)) return toast('هذا الرف موجود');
  S.shelves.push({ id: 's' + Date.now().toString(36), name: nm, at: Date.now() });
  await DB.put('kv', S.shelves, 'shelves');
  toggleShelfForm(false);
  renderShelves(); renderChips(); toast('أُنشئ الرف: ' + nm);
}
$('#shelf-create').onclick = createShelf;
$('#shelf-name').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); createShelf(); } });

/* ------------------------- إضافة كتاب ------------------------- */
function openAdd() {
  openSheet('add');
  const shelfOpts = S.shelves.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
  $('#add-body').innerHTML = `
    <div class="dropzone" id="dz">
      <strong>اختر ملفًا من جهازك</strong>
      النصوص: DOCX أو TXT أو MD — وملفات PDF
      <div style="margin-top:10px"><input type="file" id="file-in" accept=".docx,.txt,.md,.pdf,application/pdf,text/plain" style="font-size:12px"></div>
    </div>
    <div id="add-form" hidden>
      <div class="field"><label>اسم الكتاب</label><input type="text" id="add-title"></div>
      <div class="field"><label>غلاف الكتاب (اختياري)</label>
        <div class="cover-pick">
          <div id="add-cover-prev" class="cover-prev">لا غلاف</div>
          <button class="btn" id="add-cover-btn">اختر صورة الغلاف</button>
          <input type="file" id="add-cover-in" accept="image/*" hidden>
        </div>
      </div>
      <div class="field"><label>الرف</label>
        <select id="add-shelf">
          <option value="">بلا رف</option>
          ${shelfOpts}
          <option value="__new">رف جديد…</option>
        </select>
        <input type="text" id="add-shelf-new" placeholder="اسم الرف الجديد" hidden style="margin-top:8px">
      </div>
      <div class="field" id="add-note"></div>
      <button class="btn primary wide" id="add-go">أضف إلى المكتبة</button>
    </div>`;
  let pending = null;
  $('#add-shelf').addEventListener('change', e => {
    $('#add-shelf-new').hidden = e.target.value !== '__new';
  });
  let coverFile = null;
  $('#add-cover-btn').addEventListener('click', () => $('#add-cover-in').click());
  $('#add-cover-in').addEventListener('change', async e => {
    const f = e.target.files[0];
    if (!f) return;
    coverFile = f;
    try {
      const d = await imageToCover(f);
      const prev = $('#add-cover-prev');
      prev.innerHTML = `<img src="${d}" alt="">`;
      prev.classList.add('has');
    } catch (err) { toast('تعذّر قراءة الصورة'); }
  });
  $('#file-in').addEventListener('change', async e => {
    const f = e.target.files[0];
    if (!f) return;
    pending = f;
    $('#add-title').value = cleanTitle(f.name);
    $('#add-form').hidden = false;
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    $('#add-note').innerHTML = `<div class="set-note">${ext === 'pdf'
      ? 'ملف PDF سيُحفظ كما هو ويُفتح على صور صفحاته كما طُبعت، مع وضع «النص» للبحث وتكبير الخط.'
      : 'سيُحوَّل النص إلى فصول وفقرات مع عناوينه.'} (${ar(Math.round(f.size / 1024))} ك.ب)</div>`;
  });
  $('#add-go').onclick = async () => {
    if (!pending) return toast('اختر ملفًا أولًا');
    const title = ($('#add-title').value || '').trim() || 'كتاب بلا عنوان';
    let shelfId = $('#add-shelf').value;
    if (shelfId === '__new') {
      const nm = ($('#add-shelf-new').value || '').trim();
      if (nm) {
        const s = { id: 's' + Date.now().toString(36), name: nm, at: Date.now() };
        S.shelves.push(s); await DB.put('kv', S.shelves, 'shelves');
        shelfId = s.id;
      } else shelfId = '';
    }
    const btn = $('#add-go');
    btn.disabled = true; btn.textContent = 'جارٍ الإضافة…';
    try {
      const newId = await addBookFile(pending, title, shelfId);
      if (coverFile && newId) await setCover(newId, coverFile);
      closeSheets(); renderLibrary(); renderContinue();
      toast('أُضيف الكتاب');
    } catch (err) {
      console.error(err);
      toast('تعذّرت الإضافة: ' + (err.message || 'خطأ'));
      btn.disabled = false; btn.textContent = 'أضف إلى المكتبة';
    }
  };
}

async function addBookFile(file, title, shelfId) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const id = 'u' + Date.now().toString(36);
  if (ext === 'pdf') {
    await DB.put('blobs', file, id);
    const meta = { id, title, subtitle: '', author: '', role: '', year: '', series: null, order: 0, chapters: 0, type: 'pdf', source: 'upload', addedAt: Date.now() };
    S.uploads.push(meta); await DB.put('kv', S.uploads, 'uploads');
  } else {
    let chapters;
    if (ext === 'docx') chapters = await parseDocx(file);
    else chapters = await parseText(file, title);
    if (!chapters.length) throw new Error('لم يُقرأ نص');
    const chars = chapters.reduce((a, c) => a + c.blocks.reduce((x, b) => x + b.t.length, 0), 0);
    const doc = { id, title, subtitle: '', author: '', role: '', year: '', series: null, order: 0, chapters };
    await DB.put('docs', doc);
    const meta = { id, title, subtitle: '', author: '', role: '', year: '', series: null, order: 0, chapters: chapters.length, chars, type: 'text', source: 'upload', addedAt: Date.now() };
    S.uploads.push(meta); await DB.put('kv', S.uploads, 'uploads');
  }
  if (shelfId) { S.assign[id] = [...(S.assign[id] || []), shelfId]; await DB.put('kv', S.assign, 'assign'); }
  return id;
}

async function parseText(file, title) {
  const buf = await file.arrayBuffer();
  let text = '';
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch (e) { text = new TextDecoder('windows-1256').decode(buf); }
  const lines = text.replace(/\r/g, '').split('\n');
  const chapters = []; let cur = { t: title, blocks: [] };
  let para = [];
  const flush = () => {
    if (para.length) { cur.blocks.push({ k: 'p', t: esc(para.join(' ').trim()) }); para = []; }
  };
  for (const line of lines) {
    const t = line.trim();
    if (!t) { flush(); continue; }
    const h = t.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      flush();
      if (cur.blocks.length) chapters.push(cur);
      cur = { t: h[2].trim(), blocks: [] };
      continue;
    }
    para.push(t);
  }
  flush();
  if (cur.blocks.length || !chapters.length) chapters.push(cur);
  return chapters.filter(c => c.blocks.length || c.t);
}

/* --- اسم ملف -> عنوان مقروء --- */
function cleanTitle(name) {
  let t = String(name).replace(/\.[^.]+$/, '').replace(/[\u200e\u200f]/g, '');
  t = t.replace(/[_]+/g, ' ').replace(/\s*-\s*/g, ' ').replace(/\s+/g, ' ').trim();
  const parts = t.split(' ').filter(w => {
    const hexish = /^[0-9a-f]+$/i.test(w);
    if (hexish && w.length >= 6 && (/[a-f]/i.test(w) || w.length >= 7)) return false;
    return true;
  });
  while (parts.length > 1 && /^[0-9]{1,2}$/.test(parts[0])) parts.shift();
  return parts.join(' ').trim() || 'كتاب بلا عنوان';
}

/* --- صورة الغلاف --- */
async function imageToCover(file) {
  const bmp = await createImageBitmap(file);
  const maxW = 640;
  const scale = Math.min(1, maxW / bmp.width);
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.drawImage(bmp, 0, 0, w, h);
  return c.toDataURL('image/jpeg', 0.82);
}
async function setCover(bookId, file) {
  const data = await imageToCover(file);
  S.covers[bookId] = data;
  await DB.put('kv', S.covers, 'covers');
  renderLibrary(); renderContinue();
  if (currentBookId === bookId) openBook(bookId, false);
  toast('حُفظ الغلاف');
}

/* --- قراءة DOCX في المتصفح --- */
async function parseDocx(file) {
  const buf = await file.arrayBuffer();
  const zip = readZipDirectory(buf);
  const xmlBytes = await readZipEntry(zip, 'word/document.xml');
  if (!xmlBytes) throw new Error('ملف DOCX غير صالح');
  const xml = new TextDecoder('utf-8').decode(xmlBytes);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const ps = Array.from(doc.getElementsByTagNameNS(W, 'p'));
  const blocks = [];
  for (const p of ps) {
    const text = Array.from(p.getElementsByTagNameNS(W, 't')).map(t => t.textContent).join('').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const st = p.getElementsByTagNameNS(W, 'pStyle')[0];
    const jc = p.getElementsByTagNameNS(W, 'jc')[0];
    let lvl = null;
    if (st) { const v = st.getAttributeNS(W, 'val'); if (/^[1-6]$/.test(v)) lvl = +v; if (/^(1[0-9]|2[0-9]|3[0-9]|40)$/.test(v)) continue; }
    blocks.push({ t: text, lvl, jc: jc ? jc.getAttributeNS(W, 'val') : null });
  }
  if (!blocks.length) return [];
  const styled = blocks.filter(b => b.lvl);
  if (styled.length < 3) {
    blocks.forEach(b => {
      const words = b.t.split(/\s+/).length;
      if (b.jc === 'center' && b.t.length >= 3 && b.t.length <= 70 && words <= 9 && !/[.،؛:]$/.test(b.t)) b.lvl = 2;
    });
  }
  const heads = blocks.filter(b => b.lvl);
  if (!heads.length) return [{ t: file.name.replace(/\.[^.]+$/, ''), blocks: blocks.map(b => ({ k: b.jc === 'center' ? 'v' : 'p', t: esc(b.t) })) }];
  const top = Math.min(...heads.map(b => b.lvl));
  const firstHead = blocks.findIndex(b => b.lvl);
  const body = blocks.slice(firstHead);
  const chapters = []; let cur = null;
  for (const b of body) {
    if (b.lvl === top) { cur = { t: b.t, blocks: [], fns: {} }; chapters.push(cur); continue; }
    if (!cur) { cur = { t: '', blocks: [], fns: {} }; chapters.push(cur); }
    const k = b.lvl ? 'h' + Math.min(b.lvl - top, 4) : (b.jc === 'center' ? 'v' : 'p');
    cur.blocks.push({ k, t: esc(b.t) });
  }
  return chapters.filter(c => c.blocks.length);
}

function readZipDirectory(buf) {
  const dv = new DataView(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 66000); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ملف غير صالح');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true);
    const elen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    const lho = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(buf, p + 46, nlen));
    entries.set(name, { method, csize, lho });
    p += 46 + nlen + elen + clen;
  }
  return { buf, dv, entries };
}
async function readZipEntry(zip, name) {
  const e = zip.entries.get(name);
  if (!e) return null;
  const dv = zip.dv, p = e.lho;
  const nlen = dv.getUint16(p + 26, true), elen = dv.getUint16(p + 28, true);
  const start = p + 30 + nlen + elen;
  const data = new Uint8Array(zip.buf, start, e.csize);
  if (e.method === 0) return data;
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([data]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

$('#tab-add').onclick = openAdd;

/* ------------------------- الإعدادات ------------------------- */
function renderSettings() {
  const s = S.settings;
  const total = allMeta().length;
  $('#settings-body').innerHTML = `
    <div class="set-group">
      <div class="set-row"><div class="sr-label">حجم الخط في القراءة<span class="sr-hint">${ar(s.fs)} نقطة</span></div>
        <input type="range" id="st-fs" min="16" max="32" step="1" value="${s.fs}"></div>
      <div class="set-row"><div class="sr-label">المظهر</div>
        <div class="seg" id="st-theme">${[['auto', 'تلقائي'], ['light', 'نهاري'], ['dark', 'ليلي']].map(([v, n]) => `<button data-theme="${v}" class="${s.theme === v ? 'on' : ''}">${n}</button>`).join('')}</div></div>
      <div class="set-row"><div class="sr-label">الخط</div>
        <div class="seg" id="st-font"><button data-font="amiri" class="${s.font === 'amiri' ? 'on' : ''}">أميري</button><button data-font="sans" class="${s.font === 'sans' ? 'on' : ''}">واضح</button></div></div>
    </div>
    <div class="set-group">
      <div class="set-row"><div class="sr-label">كتب المكتبة<span class="sr-hint">${ar(total)} كتابًا · ${ar(S.marks.length)} علامة</span></div></div>
      <div class="set-row" id="offline-row"><div class="sr-label">الكتب المحفوظة على الجهاز<span class="sr-hint">جارٍ الفحص…</span></div></div>
      <div class="set-row"><div class="sr-label">تحديث التطبيق<span class="sr-hint">الإصدار <span id="st-ver">—</span> · يصل التحديث تلقائيًا عند فتح التطبيق</span></div>
        <button class="icon-btn" id="st-update">تحديث</button></div>
    </div>
    <div class="set-group">
      <div class="set-note">
        «اقرأ» تطبيق قراءة شخصي: كتبك تُحفظ على جهازك، وموضع القراءة والعلامات والملاحظات كذلك.
        لا حساب ولا اشتراك. يُثبَّت على الشاشة الرئيسية من قائمة المتصفح: «إضافة إلى الشاشة الرئيسية».
      </div>
    </div>`;
  refreshOfflineRow();
  $('#st-fs').addEventListener('input', e => { S.settings.fs = +e.target.value; saveSettings(); $('#st-fs').previousElementSibling.querySelector('.sr-hint').textContent = ar(S.settings.fs) + ' نقطة'; });
  $$('#st-theme button').forEach(b => b.onclick = () => { S.settings.theme = b.dataset.theme; saveSettings(); renderSettings(); });
  $$('#st-font button').forEach(b => b.onclick = () => { S.settings.font = b.dataset.font; saveSettings(); renderSettings(); });
  const verEl = $('#st-ver');
  if (verEl) { const sc = document.querySelector('script[src*="assets/app.js"]'); const vm = String(sc && sc.getAttribute('src')).match(/v=(\d+)/); verEl.textContent = vm ? vm[1] : '؟'; }
  $('#st-update').onclick = async () => {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map(r => r.update()));
      toast('جارٍ التحديث…');
      setTimeout(() => location.reload(), 900);
    } else location.reload();
  };
}

/* ------------------------- بدء التشغيل ------------------------- */
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (S.settings.theme === 'auto') applySettings();
});

loadLibrary().then(() => {
  showView('library', false);
  history.replaceState({ view: 'library' }, '');
  setTimeout(() => { prefetchBooks().catch(() => {}); }, 2500);
});

if ('serviceWorker' in navigator) {
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    location.reload();
  });
  const swRegister = () => navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {});
  window.addEventListener('load', () => {
    swRegister();
    navigator.serviceWorker.getRegistration().then(r => { if (r) r.update().catch(() => {}); }).catch(() => {});
  });

  // التطبيق المثبّت يبقى مفتوحًا أيامًا، فلا يصل التحديث. نفحص عند كل عودة إليه.
  let checking = false;
  async function checkBuild() {
    if (checking || !navigator.onLine) return;
    checking = true;
    try {
      const cur = (document.querySelector('script[src*="assets/app.js"]') || {}).getAttribute
        ? document.querySelector('script[src*="assets/app.js"]').getAttribute('src') : '';
      const curV = (String(cur).match(/v=(\d+)/) || [])[1] || '';
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && reg.update) { try { await reg.update(); } catch (e) {} }
      if (reg && reg.waiting) { reg.waiting.postMessage({ type: 'SKIP_WAITING' }); return; }
      const r = await fetch('./index.html', { cache: 'no-store' });
      const html = await r.text();
      const m = html.match(/assets\/app\.js\?v=(\d+)/);
      if (curV && m && m[1] !== curV) {
        let tried = '';
        try { tried = sessionStorage.getItem('iqra.buildReload') || ''; } catch (e) {}
        if (tried === m[1]) return;                       // جُرّب مرة واحدة، لا تكرار التحديث
        try { sessionStorage.setItem('iqra.buildReload', m[1]); } catch (e) {}
        location.reload(); return;
      }
    } catch (e) {} finally { checking = false; }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(checkBuild, 400); });
  window.addEventListener('focus', () => { setTimeout(checkBuild, 400); });
  setTimeout(checkBuild, 4000);
}
