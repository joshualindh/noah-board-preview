// 노아 보드 0.2 — 과정·회차 목록 → 수업 화면(noah-board/1) + 펜 판서
import { getStroke } from './vendor/perfect-freehand.mjs';
import { renderPage, esc } from './render.js?v=0.2.9';

const STAGE_W = 1600;
const STAGE_H = 1200;
const VERSION = '0.2.9'; // 바꿀 때는 tools/set-version.py 로 (app.js·index.html·version.json을 함께 바꿈)

const PEN_COLORS = { black: '#111111', red: '#d62828', blue: '#1d4ed8' };
const HL_COLOR = 'rgba(255, 214, 0, 0.38)';
const PEN_SIZE = 7;          // 무대 단위(1600 기준)
const HL_SIZE = 30;
const ERASER_RADIUS = 22;
const SWIPE_MIN = 80;        // 화면 픽셀
const PEN_QUIET_MS = 600;    // 펜을 뗀 뒤 이 시간 동안은 손가락 터치를 무시(손바닥 대비)
const LONG_PRESS_MS = 550;   // 손가락으로 이만큼 누르고 있으면 교사 메모 표시
const FONT_BASE = 50;        // 수업 화면 글자 크기(무대 단위)
const FONT_MIN_RATIO = 0.5;
const TAP_MOVE = 12;         // 이보다 적게 움직이고 바로 떼면 '톡 누름'(화면 픽셀)
const TAP_MS = 350;
const BLANK_SLOP = 14;       // 빈칸 주변 이만큼까지는 빈칸을 누른 것으로 봄(화면 픽셀)

const $ = (id) => document.getElementById(id);
const home = $('home');
const viewport = $('viewport');
const stage = $('stage');
const pageEl = $('page');
const contentEl = $('content');
const fitEl = $('fit');
const answerPanel = $('answerPanel');
const answerBtn = $('answerBtn');
const notesEl = $('notes');
const toolbar = $('toolbar');
const debugEl = $('debug');
const debugText = $('debugText');
const canvases = { hl: $('hl'), ink: $('ink'), live: $('live') };
const ctx = { hl: canvases.hl.getContext('2d'), ink: canvases.ink.getContext('2d'), live: canvases.live.getContext('2d') };

const state = {
  view: 'home',
  index: null,          // courses/index.json
  courses: [],          // [{ id, data: course.json }]
  lessonCache: new Map(),
  course: null,         // { id, data }
  lesson: null,         // 회차 파일
  pages: [],            // [{ page, si }] 회차 전체 화면을 한 줄로
  page: 0,
  rendered: null,
  show: false,
  tool: 'pen',
  color: 'black',
  pressureOn: true,
  strokes: [],
  undo: [],
  redo: [],
  drawing: null,
  erasing: null,
  activePen: null,
  lastPenUp: 0,
  swipe: null,
  press: null,          // 길게 누르기 { id, x, y, timer, shown }
  ignoredTouches: 0,
  scale: 1,
  offX: 0,
  offY: 0,
  livePending: false,
  stats: null,
  baseFont: FONT_BASE,
  zoom: 1,              // 두 손가락 확대 배율 (1 = 화면에 꽉 맞춤)
  tx: 0,                // 무대의 화면 위치(픽셀)
  ty: 0,
  touches: new Map(),   // 화면에 닿아 있는 손가락
  pinch: null,
  pan: null,
  afterPinch: false,
};
const ZOOM_MAX = 4;
const CANVAS_K_MAX = 2.2; // 확대해도 판서 캔버스 해상도는 이 이상 올리지 않음 (아이패드 메모리 보호)

// ───────── 저장 위치 기억 ─────────
function saveLast() {
  try {
    localStorage.setItem('noah-board:last', JSON.stringify({ course: state.course.id, lesson: state.lesson.lesson.id, page: state.page }));
  } catch { /* 무시 */ }
}
function readLast() {
  try { return JSON.parse(localStorage.getItem('noah-board:last') || 'null'); } catch { return null; }
}

// ───────── 데이터 읽기 ─────────
let BASE = null;
async function loadIndex() {
  for (const b of ['courses/', '../courses/']) {
    try {
      const r = await fetch(`${b}index.json`, { cache: 'no-cache' });
      if (r.ok) { BASE = b; return await r.json(); }
    } catch { /* 다음 위치 */ }
  }
  throw new Error('과정 목록(courses/index.json)을 찾을 수 없습니다.');
}
async function getJSON(path) {
  const r = await fetch(BASE + path, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`${path} 를 읽을 수 없습니다 (${r.status})`);
  return r.json();
}
async function getLesson(course, meta) {
  const key = `${course.id}/${meta.file}`;
  if (!state.lessonCache.has(key)) state.lessonCache.set(key, await getJSON(key));
  return state.lessonCache.get(key);
}

// ───────── 일본어 자동 표시: 가나·한자 구간에 lang="ja" ─────────
const JA_RE = /[　-〿぀-ヿㇰ-ㇿ㐀-䶿一-鿿豈-﫿＀-￯]+/g;
function markJapanese(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    if (node.parentElement && node.parentElement.closest('[lang="ja"]')) continue;
    const text = node.nodeValue;
    JA_RE.lastIndex = 0;
    if (!JA_RE.test(text)) continue;
    JA_RE.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let last = 0;
    let m;
    while ((m = JA_RE.exec(text))) {
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const span = document.createElement('span');
      span.lang = 'ja';
      span.className = 'ja';
      span.textContent = m[0];
      frag.appendChild(span);
      last = m.index + m[0].length;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    node.parentNode.replaceChild(frag, node);
  }
}

// ───────── 정답 표시 저장 (화면을 넘겨도 남아 있게, 회차 목록에서 한꺼번에 지움) ─────────
const MARK_PREFIX = 'noah-board:marks:';
function marksKey(pageId) { return `${MARK_PREFIX}${state.course.id}|${pageId}`; }
function idx(sel, cls) { return [...fitEl.querySelectorAll(sel)].map((el, i) => (el.classList.contains(cls) ? i : -1)).filter((i) => i >= 0); }
function saveMarks() {
  if (!state.pages.length) return;
  const m = { show: state.show, blank: idx('.blank', 'open'), ok: idx('.ch', 'ok'), ng: idx('.ch', 'ng'), ans: idx('.a-inline', 'open') };
  const empty = !m.show && !m.blank.length && !m.ok.length && !m.ng.length && !m.ans.length;
  try {
    if (empty) localStorage.removeItem(marksKey(currentPageId()));
    else localStorage.setItem(marksKey(currentPageId()), JSON.stringify(m));
  } catch { /* 무시 */ }
}
function restoreMarks(pageId) {
  let m = null;
  try { m = JSON.parse(localStorage.getItem(marksKey(pageId)) || 'null'); } catch { m = null; }
  if (!m) return;
  const put = (sel, list, cls) => { const els = fitEl.querySelectorAll(sel); for (const i of list || []) if (els[i]) els[i].classList.add(cls); };
  put('.blank', m.blank, 'open');
  put('.ch', m.ok, 'ok');
  put('.ch', m.ng, 'ng');
  put('.a-inline', m.ans, 'open');
  if (m.show && state.rendered && state.rendered.hasReveal) setShow(true);
}
function lessonMarkKeys(courseId, lessonId) {
  const prefix = `${MARK_PREFIX}${courseId}|${lessonId}-`;
  const keys = [];
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith(prefix)) keys.push(k); } } catch { /* 무시 */ }
  return keys;
}
function setShow(on) {
  state.show = on;
  pageEl.classList.toggle('show', on);
  answerBtn.classList.toggle('on', on);
  answerBtn.textContent = on ? '정답 숨기기' : '정답';
}

// ───────── 하나씩 정답 보기: 빈칸·선택지를 톡 누름 ─────────
function tapTargetAt(x, y) {
  const b = blankAt(x, y);
  if (b) return b;
  for (const c of fitEl.querySelectorAll('.ch')) {
    const r = c.getBoundingClientRect();
    if (x >= r.left && x <= r.right && y >= r.top - 4 && y <= r.bottom + 4) return c;
  }
  return null;
}
function blankAt(x, y) {
  let best = null;
  let bestD = Infinity;
  for (const b of fitEl.querySelectorAll('.blank')) {
    const r = (b.closest('td.cell-blank') || b).getBoundingClientRect(); // 표 칸이면 칸 전체
    if (x < r.left - BLANK_SLOP || x > r.right + BLANK_SLOP || y < r.top - BLANK_SLOP || y > r.bottom + BLANK_SLOP) continue;
    const d = Math.hypot(x - (r.left + r.right) / 2, y - (r.top + r.bottom) / 2);
    if (d < bestD) { best = b; bestD = d; }
  }
  return best;
}
function toggleTarget(el) {
  if (el.classList.contains('blank')) { el.classList.toggle('open'); saveMarks(); return; }
  // 선택지: 이 문제에 정답이 정해져 있을 때만 반응. 정답이면 굵은 테두리, 오답이면 빨간 ✕
  const list = el.closest('.choices');
  if (!list || !list.querySelector('.ch.correct')) return;
  const ok = el.classList.contains('correct');
  el.classList.toggle(ok ? 'ok' : 'ng');
  if (ok) {
    // 정답을 누르면 그 문제의 해설도 문제 바로 아래에 보이기
    const it = el.closest('.it');
    let a = it && it.nextElementSibling;
    if (!(a && a.classList.contains('a-inline'))) a = it && it.parentElement.closest('.it') && it.parentElement.closest('.it').nextElementSibling;
    if (a && a.classList.contains('a-inline')) a.classList.toggle('open', el.classList.contains('ok'));
    fitAnswers();
  }
  saveMarks();
}

// 해설이 보이면서 화면을 넘치면 문제 글자는 그대로 두고 해설 글자만 줄인다 (판서 위치가 어긋나지 않게)
// 그래도 넘치는 빽빽한 화면만, 해설이 보이는 동안 화면 전체 글자를 줄인다 (해설을 닫으면 원래 크기로)
function fitAnswers() {
  fitEl.style.fontSize = `${state.baseFont}px`;
  const boxes = [...fitEl.querySelectorAll('.a-inline')];
  let k = 0.72;
  for (const b of boxes) b.style.fontSize = `${k}em`;
  const over = () => fitEl.scrollHeight > contentEl.clientHeight;
  while (over() && k > 0.56) {
    k -= 0.04;
    for (const b of boxes) b.style.fontSize = `${k.toFixed(2)}em`;
  }
  let f = state.baseFont;
  while (over() && f > FONT_BASE * 0.4) {
    f -= 2;
    fitEl.style.fontSize = `${f}px`;
  }
}

// ───────── 판서 저장 (IndexedDB, 화면별 획 목록) ─────────
let dbPromise = null;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open('noah-board', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('ink');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}
function inkKey(pageId) { return `${state.course.id}|${pageId}`; }
function strokesForSave() {
  return state.strokes.map(({ id, tool, color, width, pressure, points }) => ({ id, tool, color, width, pressure, points }));
}
function writeInk(pageId, strokes) {
  return db().then((d) => new Promise((resolve) => {
    const tx = d.transaction('ink', 'readwrite');
    tx.objectStore('ink').put({ course_id: state.course.id, page_id: pageId, ink_set: 'default', font_scale: 1, updated: new Date().toISOString(), strokes }, inkKey(pageId));
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  })).catch(() => {});
}
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  const pageId = currentPageId();
  const strokes = strokesForSave();
  saveTimer = setTimeout(() => writeInk(pageId, strokes), 300);
}
function flushSave() {
  clearTimeout(saveTimer);
  if (!state.lesson || !state.pages.length) return Promise.resolve();
  return writeInk(currentPageId(), strokesForSave());
}
async function loadInk(pageId) {
  try {
    const d = await db();
    return await new Promise((resolve) => {
      const req = d.transaction('ink').objectStore('ink').get(inkKey(pageId));
      req.onsuccess = () => resolve(req.result ? req.result.strokes : []);
      req.onerror = () => resolve([]);
    });
  } catch { return []; }
}
async function inkedLessons(courseId) {
  try {
    const d = await db();
    const all = await new Promise((resolve) => {
      const req = d.transaction('ink').objectStore('ink').getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    });
    const set = new Set();
    for (const r of all) {
      if (r.course_id === courseId && r.strokes && r.strokes.length) set.add(String(r.page_id).split('-')[0]);
    }
    return set;
  } catch { return new Set(); }
}
function currentPageId() { return state.pages[state.page].page.id; }

// ───────── 목록 화면 ─────────
function showHome() {
  state.view = 'home';
  home.hidden = false;
  viewport.hidden = true;
  toolbar.hidden = true;
  debugEl.hidden = true;
}

function setHomeMsg(t) { $('homeMsg').textContent = t || ''; }

async function renderCourses() {
  showHome();
  $('homeTitle').textContent = '노아 보드';
  $('homeBack').hidden = true;
  $('resumeBtn').hidden = true;
  const list = $('homeList');
  list.innerHTML = state.courses.map((c, i) => `<button type="button" class="card" data-i="${i}"><span class="c-no">과정</span><span class="c-title">${esc(c.data.course.title)}</span><span class="c-meta">${c.data.lessons.length}회</span></button>`).join('');
  for (const b of list.querySelectorAll('.card')) onTap(b, () => renderLessons(state.courses[Number(b.dataset.i)]));
  markJapanese(list);
}

async function renderLessons(course) {
  showHome();
  state.course = course;
  $('homeTitle').textContent = course.data.course.title;
  $('homeBack').hidden = state.courses.length < 2;
  const last = readLast();
  const resume = $('resumeBtn');
  resume.hidden = !(last && last.course === course.id);
  if (!resume.hidden) {
    const meta = course.data.lessons.find((l) => l.id === last.lesson);
    resume.textContent = meta ? `이어서 하기 · ${meta.no}회` : '이어서 하기';
  }
  const list = $('homeList');
  list.innerHTML = '<div class="c-meta">불러오는 중…</div>';
  setHomeMsg('');
  const metas = course.data.lessons;
  const lessons = await Promise.all(metas.map((m) => getLesson(course, m).catch((err) => ({ error: err.message }))));
  const inked = await inkedLessons(course.id);
  list.innerHTML = metas.map((m, i) => {
    const L = lessons[i];
    if (L.error) return `<div class="card"><span class="c-no">${esc(m.no)}회</span><span class="c-title">${esc(m.title)}</span><span class="c-meta">${esc(L.error)}</span></div>`;
    const minutes = (L.sections || []).reduce((a, s) => a + (Number(s.minutes) || 0), 0);
    const pages = (L.sections || []).reduce((a, s) => a + (s.pages || []).length, 0);
    return `<button type="button" class="card" data-i="${i}">
      <span class="c-no">${esc(m.no)}회</span>
      <span class="c-title">${esc(m.title)}</span>
      <span class="c-meta">${minutes ? `${minutes}분 · ` : ''}화면 ${pages}${inked.has(m.id) ? ' · <span class="c-ink">판서 있음</span>' : ''}
        ${L.lesson && L.lesson.teacher_note ? `<span class="c-memo" data-memo="${i}">메모</span>` : ''}
        ${lessonMarkKeys(course.id, m.id).length ? `<span class="c-memo c-marks" data-marks="${i}">정답 표시 지우기</span>` : ''}</span>
    </button>`;
  }).join('');
  markJapanese(list);
  for (const b of list.querySelectorAll('button.card')) {
    onTap(b, (e) => {
      const i = Number(b.dataset.i);
      const memo = e.target.closest && e.target.closest('[data-memo]');
      const marks = e.target.closest && e.target.closest('[data-marks]');
      if (marks) {
        const keys = lessonMarkKeys(course.id, metas[i].id);
        askConfirm(`${metas[i].no}회에서 정답을 보이게 해 둔 화면 ${keys.length}개를 모두 처음 상태로 되돌릴까요?\n(판서는 지우지 않습니다)`, '지우기', () => {
          for (const k of keys) { try { localStorage.removeItem(k); } catch { /* 무시 */ } }
          renderLessons(course);
        });
        return;
      }
      if (memo) {
        $('memoText').textContent = lessons[i].lesson.teacher_note;
        markJapanese($('memoText'));
        $('memo').hidden = false;
        return;
      }
      openLesson(course, lessons[i], 0);
    });
  }
}

onTap($('homeBack'), () => renderCourses());
onTap($('memoClose'), () => { $('memo').hidden = true; });

// 확인 창 (브라우저 기본 confirm 대신 — 펜으로도 누르기 쉽게)
let confirmAction = null;
function askConfirm(text, okLabel, action) {
  $('confirmText').textContent = text;
  $('confirmOk').textContent = okLabel;
  confirmAction = action;
  $('confirm').hidden = false;
}
onTap($('confirmOk'), () => { $('confirm').hidden = true; const a = confirmAction; confirmAction = null; if (a) a(); });
onTap($('confirmCancel'), () => { $('confirm').hidden = true; confirmAction = null; });
onTap($('resumeBtn'), async () => {
  const last = readLast();
  if (!last || !state.course) return;
  const meta = state.course.data.lessons.find((l) => l.id === last.lesson);
  if (!meta) return;
  openLesson(state.course, await getLesson(state.course, meta), last.page || 0);
});

// ───────── 수업 화면 ─────────
function openLesson(course, lesson, pageIndex) {
  state.course = course;
  state.lesson = lesson;
  state.pages = [];
  (lesson.sections || []).forEach((s, si) => (s.pages || []).forEach((p) => state.pages.push({ page: p, si })));
  if (!state.pages.length) { setHomeMsg('이 회차에는 화면이 없습니다.'); return; }
  state.view = 'lesson';
  home.hidden = true;
  viewport.hidden = false;
  toolbar.hidden = false;
  debugEl.hidden = false;
  toolbar.classList.add('collapsed');
  const tabs = $('tabs');
  tabs.innerHTML = (lesson.sections || []).map((s, i) => `<button type="button" class="ctl" data-si="${i}">${esc(s.title)}</button>`).join('');
  markJapanese(tabs);
  for (const b of tabs.querySelectorAll('button')) {
    onTap(b, () => {
      const si = Number(b.dataset.si);
      const idx = state.pages.findIndex((p) => p.si === si);
      if (idx >= 0) showPage(idx);
    });
  }
  layout();
  showPage(Math.min(Math.max(0, pageIndex), state.pages.length - 1), true);
}

async function closeLesson() {
  await flushSave();
  resetZoom();
  const course = state.course;
  state.lesson = null;
  state.pages = [];
  renderLessons(course);
}

function fitText() {
  fitEl.classList.add('measuring'); // 해설은 빼고 문제만으로 크기를 정함
  let k = 1;
  const availH = contentEl.clientHeight;
  const availW = contentEl.clientWidth;
  fitEl.style.fontSize = `${FONT_BASE}px`;
  while ((fitEl.scrollHeight > availH || fitEl.scrollWidth > availW) && k > FONT_MIN_RATIO) {
    k -= 0.04;
    fitEl.style.fontSize = `${Math.round(FONT_BASE * k)}px`;
  }
  state.baseFont = parseInt(fitEl.style.fontSize, 10);
  fitEl.classList.remove('measuring');
  fitAnswers();
}

async function showPage(index, first = false) {
  if (index < 0 || index >= state.pages.length) return;
  if (!first) await flushSave();
  state.page = index;
  if (state.zoom !== 1) resetZoom();
  const { page, si } = state.pages[index];
  const section = state.lesson.sections[si];
  const r = renderPage(page, { answerStyle: state.course.data.course.answer_style || 'circled' });
  state.rendered = r;

  state.show = false;
  pageEl.classList.remove('show');
  answerBtn.classList.remove('on');
  answerBtn.textContent = '정답';
  answerBtn.hidden = !r.hasReveal;
  pageEl.classList.toggle('bg-lines', r.bg === 'lines');
  pageEl.classList.toggle('bg-grid', r.bg === 'grid');

  const L = state.lesson.lesson;
  $('crumb').textContent = `${L.no}회 ${L.title} › ${section.title}${section.minutes ? ` · ${section.minutes}분` : ''}${page.title ? ` › ${page.title}` : ''}`;
  $('pageno').textContent = `${index + 1} / ${state.pages.length}`;
  for (const b of $('tabs').querySelectorAll('button')) b.classList.toggle('on', Number(b.dataset.si) === si);

  fitEl.innerHTML = r.html;
  markJapanese(fitEl);
  fitText();
  answerPanel.innerHTML = r.answers.join('');
  answerPanel.classList.toggle('has', r.answers.length > 0);
  markJapanese(answerPanel);
  notesEl.innerHTML = r.notes.join('');
  markJapanese(notesEl);
  notesEl.hidden = true;
  markJapanese($('crumb'));

  restoreMarks(page.id);
  fitAnswers();
  state.strokes = await loadInk(page.id);
  state.undo = [];
  state.redo = [];
  redrawAll();
  saveLast();
  updateDebug();
}

onTap($('listBtn'), () => closeLesson());
onTap($('zoomBtn'), () => { resetZoom(); redrawAll(); });
onTap(answerBtn, () => {
  setShow(!state.show);
  if (!state.show) for (const el of fitEl.querySelectorAll('.blank.open, .ch.ok, .ch.ng, .a-inline.open')) el.classList.remove('open', 'ok', 'ng');
  fitAnswers();
  saveMarks();
});

// ───────── 화면 맞춤 ─────────
function layout() {
  if (viewport.hidden) return;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const scale = Math.min(vw / STAGE_W, vh / STAGE_H);
  state.scale = scale;
  state.offX = (vw - STAGE_W * scale) / 2;
  state.offY = (vh - STAGE_H * scale) / 2;
  if (state.zoom === 1) { state.tx = state.offX; state.ty = state.offY; } else clampPan();
  applyTransform();
  resizeCanvases();
}

// ───────── 두 손가락 확대·축소 ─────────
function applyTransform() {
  stage.style.transform = `translate(${state.tx}px, ${state.ty}px) scale(${state.scale * state.zoom})`;
  const zb = $('zoomBtn');
  zb.hidden = state.zoom === 1 || state.view !== 'lesson';
  zb.textContent = `${Math.round(state.zoom * 100)}% · 원래대로`;
}
function clampPan() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = STAGE_W * state.scale * state.zoom;
  const h = STAGE_H * state.scale * state.zoom;
  state.tx = w <= vw ? (vw - w) / 2 : Math.min(0, Math.max(vw - w, state.tx));
  state.ty = h <= vh ? (vh - h) / 2 : Math.min(0, Math.max(vh - h, state.ty));
}
function resetZoom() {
  state.zoom = 1;
  state.tx = state.offX;
  state.ty = state.offY;
  state.pinch = null;
  state.pan = null;
  applyTransform();
  resizeCanvases();
}
let canvasK = 0;
function resizeCanvases() {
  const dpr = window.devicePixelRatio || 1;
  const k = Math.min(Math.max(state.scale * dpr, CANVAS_K_MAX), state.scale * state.zoom * dpr);
  if (Math.abs(k - canvasK) < 0.01 && canvases.ink.width) { return; }
  canvasK = k;
  for (const name of Object.keys(canvases)) {
    const c = canvases[name];
    c.width = Math.round(STAGE_W * k);
    c.height = Math.round(STAGE_H * k);
    ctx[name].setTransform(c.width / STAGE_W, 0, 0, c.height / STAGE_H, 0, 0);
  }
  redrawAll();
}

function toStage(e) {
  const s = state.scale * state.zoom;
  return [
    (e.clientX - state.tx) / s,
    (e.clientY - state.ty) / s,
    state.pressureOn ? (e.pressure > 0 ? e.pressure : 0.5) : 0.5,
  ];
}

// ───────── 획 그리기 ─────────
function strokeOptions(s, last) {
  if (s.tool === 'highlighter') {
    return { size: s.width, thinning: 0, smoothing: 0.5, streamline: 0.5, simulatePressure: false, last,
      start: { cap: true, taper: 0 }, end: { cap: true, taper: 0 } };
  }
  return { size: s.width, thinning: s.pressure ? 0.55 : 0, smoothing: 0.5, streamline: 0.35, simulatePressure: false, last };
}
function fillOutline(c, outline) {
  if (!outline.length) return;
  c.beginPath();
  c.moveTo(outline[0][0], outline[0][1]);
  for (let i = 1; i < outline.length - 1; i++) {
    const [x0, y0] = outline[i];
    const [x1, y1] = outline[i + 1];
    c.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
  }
  c.closePath();
  c.fill();
}
function drawStroke(c, s, last = true) {
  c.fillStyle = s.tool === 'highlighter' ? HL_COLOR : (PEN_COLORS[s.color] || '#111');
  fillOutline(c, getStroke(s.points, strokeOptions(s, last)));
}
function clearCtx(c) {
  c.save();
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, c.canvas.width, c.canvas.height);
  c.restore();
}
function redrawAll() {
  clearCtx(ctx.hl);
  clearCtx(ctx.ink);
  for (const s of state.strokes) drawStroke(s.tool === 'highlighter' ? ctx.hl : ctx.ink, s);
}
function renderLive() {
  state.livePending = false;
  clearCtx(ctx.live);
  if (state.drawing) drawStroke(ctx.live, state.drawing, false);
}
function scheduleLive() {
  if (!state.livePending) {
    state.livePending = true;
    requestAnimationFrame(renderLive);
  }
}

// ───────── 지우개 (획 단위) ─────────
function eraseAt(p) {
  const [x, y] = p;
  let changed = false;
  for (let i = state.strokes.length - 1; i >= 0; i--) {
    const s = state.strokes[i];
    const r = ERASER_RADIUS + s.width / 2;
    if (s.points.some(([px, py]) => (px - x) ** 2 + (py - y) ** 2 <= r * r)) {
      state.erasing.items.push({ stroke: s, index: i });
      state.strokes.splice(i, 1);
      changed = true;
    }
  }
  if (changed) redrawAll();
}

// ───────── 되돌리기·다시 하기 ─────────
function pushOp(op) { state.undo.push(op); state.redo = []; }
function applyUndo() {
  const op = state.undo.pop();
  if (!op) return;
  if (op.type === 'add') {
    const i = state.strokes.indexOf(op.stroke);
    if (i >= 0) state.strokes.splice(i, 1);
  } else if (op.type === 'erase') {
    for (const it of [...op.items].sort((a, b) => a.index - b.index)) state.strokes.splice(it.index, 0, it.stroke);
  } else if (op.type === 'clear') {
    state.strokes = op.prev.slice();
  }
  state.redo.push(op);
  redrawAll(); save(); updateDebug();
}
function applyRedo() {
  const op = state.redo.pop();
  if (!op) return;
  if (op.type === 'add') state.strokes.push(op.stroke);
  else if (op.type === 'erase') {
    for (const it of op.items) {
      const i = state.strokes.indexOf(it.stroke);
      if (i >= 0) state.strokes.splice(i, 1);
    }
  } else if (op.type === 'clear') state.strokes = [];
  state.undo.push(op);
  redrawAll(); save(); updateDebug();
}

// ───────── 펜·손가락 입력 ─────────
function isPen(e) { return e.pointerType === 'pen' || e.pointerType === 'mouse'; }

function cancelPress() {
  if (state.press) {
    clearTimeout(state.press.timer);
    if (state.press.shown) notesEl.hidden = true;
    state.press = null;
  }
}

function onPointerDown(e) {
  if (state.view !== 'lesson') return;
  if (e.pointerType === 'touch') {
    // 펜을 쓰는 중이거나 막 뗀 뒤의 손가락·손바닥은 무시
    if (state.activePen !== null || performance.now() - state.lastPenUp < PEN_QUIET_MS) {
      state.ignoredTouches++;
      updateDebug();
      return;
    }
    if (e.isPrimary) { state.touches.clear(); state.pinch = null; state.afterPinch = false; } // 새 손동작의 첫 손가락: 남아 있던 기록 정리
    state.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (state.touches.size >= 2) {
      // 손가락 두 개 → 확대·축소 시작 (스와이프·메모·탭은 취소)
      if (state.swipe) state.swipe.cancelled = true;
      cancelPress();
      state.pan = null;
      if (state.touches.size === 2) {
        const [a, b] = [...state.touches.values()];
        state.pinch = { d0: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, z0: state.zoom, tx0: state.tx, ty0: state.ty };
      }
      return;
    }
    if (state.zoom > 1) {
      // 확대한 상태에서는 손가락 하나로 화면을 옮긴다 (화면 넘기기 대신)
      state.pan = { id: e.pointerId, x: e.clientX, y: e.clientY, tx0: state.tx, ty0: state.ty, t: performance.now(), moved: 0 };
      return;
    }
    {
      state.swipe = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), cancelled: false };
      cancelPress();
      if (notesEl.innerHTML) {
        const press = { id: e.pointerId, x: e.clientX, y: e.clientY, shown: false, timer: 0 };
        press.timer = setTimeout(() => { press.shown = true; notesEl.hidden = false; }, LONG_PRESS_MS);
        state.press = press;
      }
    }
    return;
  }
  if (!isPen(e) || (e.pointerType === 'mouse' && e.button !== 0)) return;
  e.preventDefault();
  try { viewport.setPointerCapture(e.pointerId); } catch { /* 무시 */ }
  state.activePen = e.pointerId;
  state.swipe = null;
  cancelPress();
  toolbar.classList.add('collapsed');

  state.penTap = state.tool === 'eraser' ? null
    : { x: e.clientX, y: e.clientY, t: performance.now(), moved: 0, blank: tapTargetAt(e.clientX, e.clientY) };
  const p = toStage(e);
  state.stats = { t0: performance.now(), n: 1, pmin: e.pressure, pmax: e.pressure, type: e.pointerType };
  if (state.tool === 'eraser') {
    state.erasing = { items: [] };
    eraseAt(p);
    return;
  }
  state.drawing = {
    id: `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    tool: state.tool,
    color: state.tool === 'highlighter' ? 'yellow' : state.color,
    width: state.tool === 'highlighter' ? HL_SIZE : PEN_SIZE,
    pressure: state.pressureOn,
    points: [p],
  };
  scheduleLive();
}

function onPointerMove(e) {
  if (e.pointerType === 'touch') {
    if (state.touches.has(e.pointerId)) state.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pz = state.pinch;
    if (pz && state.touches.size >= 2) {
      const [a, b] = [...state.touches.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const z = Math.min(ZOOM_MAX, Math.max(1, pz.z0 * d / pz.d0));
      // 두 손가락 가운데 아래에 있던 곳이 계속 손가락 가운데에 오도록
      const sx = (pz.mx - pz.tx0) / (state.scale * pz.z0);
      const sy = (pz.my - pz.ty0) / (state.scale * pz.z0);
      state.zoom = z;
      state.tx = mx - sx * state.scale * z;
      state.ty = my - sy * state.scale * z;
      clampPan();
      applyTransform();
      return;
    }
    const pn = state.pan;
    if (pn && pn.id === e.pointerId) {
      state.tx = pn.tx0 + (e.clientX - pn.x);
      state.ty = pn.ty0 + (e.clientY - pn.y);
      pn.moved = Math.max(pn.moved, Math.hypot(e.clientX - pn.x, e.clientY - pn.y));
      clampPan();
      applyTransform();
      return;
    }
    const pr = state.press;
    if (pr && pr.id === e.pointerId && !pr.shown && Math.hypot(e.clientX - pr.x, e.clientY - pr.y) > 25) cancelPress();
    return;
  }
  if (e.pointerId !== state.activePen) return;
  e.preventDefault();
  if (state.penTap) state.penTap.moved = Math.max(state.penTap.moved, Math.hypot(e.clientX - state.penTap.x, e.clientY - state.penTap.y));
  const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
  const list = events.length ? events : [e];
  for (const ev of list) {
    const p = toStage(ev);
    state.stats.n++;
    state.stats.pmin = Math.min(state.stats.pmin, ev.pressure);
    state.stats.pmax = Math.max(state.stats.pmax, ev.pressure);
    if (state.erasing) eraseAt(p);
    else if (state.drawing) state.drawing.points.push(p);
  }
  if (state.drawing) scheduleLive();
}

function onPointerUp(e) {
  if (e.pointerType === 'touch') {
    const had = state.touches.delete(e.pointerId);
    if (state.pinch || state.afterPinch) {
      // 확대가 끝남: 남은 손가락은 다 뗄 때까지 아무 동작도 하지 않음
      if (state.touches.size < 2 && state.pinch) {
        state.pinch = null;
        if (state.zoom < 1.06) resetZoom(); else resizeCanvases();
        redrawAll();
      }
      state.afterPinch = state.touches.size > 0;
      state.swipe = null;
      state.pan = null;
      return;
    }
    const pn = state.pan;
    if (pn && pn.id === e.pointerId) {
      state.pan = null;
      if (pn.moved < TAP_MOVE * 2 && performance.now() - pn.t < 500) {
        const t = tapTargetAt(e.clientX, e.clientY);
        if (t) toggleTarget(t);
      }
      return;
    }
    if (!had) return;
    const wasNotes = state.press && state.press.id === e.pointerId && state.press.shown;
    if (state.press && state.press.id === e.pointerId) cancelPress();
    const sw = state.swipe;
    if (sw && sw.id === e.pointerId) {
      state.swipe = null;
      if (wasNotes) return;
      const dx = e.clientX - sw.x;
      const dy = e.clientY - sw.y;
      const dt = performance.now() - sw.t;
      if (!sw.cancelled && Math.hypot(dx, dy) < TAP_MOVE * 2 && dt < 500) {
        const t = tapTargetAt(e.clientX, e.clientY);
        if (t) toggleTarget(t);
        return;
      }
      if (!sw.cancelled && Math.abs(dx) > SWIPE_MIN && Math.abs(dy) < Math.abs(dx) * 0.6 && dt < 900) {
        showPage(state.page + (dx < 0 ? 1 : -1));
      }
    }
    return;
  }
  if (e.pointerId !== state.activePen) return;
  state.activePen = null;
  state.lastPenUp = performance.now();
  if (state.erasing) {
    if (state.erasing.items.length) { pushOp({ type: 'erase', items: state.erasing.items }); save(); }
    state.erasing = null;
  } else if (state.drawing) {
    const s = state.drawing;
    state.drawing = null;
    clearCtx(ctx.live);
    const tap = state.penTap;
    state.penTap = null;
    if (tap && tap.blank && tap.moved < TAP_MOVE && performance.now() - tap.t < TAP_MS) {
      // 빈칸·선택지를 펜으로 톡 누름 → 점을 남기지 않고 그것만 정답 표시/해제
      toggleTarget(tap.blank);
      updateDebug();
      return;
    }
    state.strokes.push(s);
    drawStroke(s.tool === 'highlighter' ? ctx.hl : ctx.ink, s);
    pushOp({ type: 'add', stroke: s });
    save();
  }
  updateDebug();
}

const TOOL_NAMES = { black: '검정 펜', red: '빨강 펜', blue: '파랑 펜', highlighter: '형광펜', eraser: '지우개' };
function toolLabel() { return state.tool === 'pen' ? TOOL_NAMES[state.color] : TOOL_NAMES[state.tool]; }

function updateDebug() {
  const st = state.stats;
  const parts = [`노아 보드 ${VERSION}`, toolLabel(), `획 ${state.strokes.length}`];
  if (st) {
    const sec = Math.max(0.001, (performance.now() - st.t0) / 1000);
    parts.push(`${st.type} · 점 ${st.n} · ${Math.round(st.n / sec)}점/초 · 필압 ${st.pmin.toFixed(2)}–${st.pmax.toFixed(2)}`);
  }
  if (state.ignoredTouches) parts.push(`무시한 터치 ${state.ignoredTouches}`);
  debugText.textContent = parts.join(' | ');
}

// ───────── 버튼: 닿는 순간(pointerdown) 바로 반응 ─────────
// 수업용 iPad(Safari 17)에서는 애플 펜슬을 뗄 때의 신호(pointerup·click)가 버튼에 오지 않는 경우가 있음
function onTap(el, fn) {
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    fn(e);
  });
  el.addEventListener('click', (e) => {
    e.preventDefault();
    if (e.detail === 0) fn(e); // 키보드(Enter·Space)
  });
}

// ───────── 도구 막대 ─────────
function setTool(tool, color) {
  state.tool = tool;
  if (color) state.color = color;
  for (const b of document.querySelectorAll('#tools .tool')) {
    b.classList.toggle('active', b.dataset.tool === tool && (tool !== 'pen' || b.dataset.color === state.color));
  }
  const dot = document.querySelector('#toggle .dot');
  if (tool === 'highlighter') { dot.style.background = 'rgba(255, 214, 0, 0.9)'; dot.style.border = 'none'; }
  else if (tool === 'eraser') { dot.style.background = '#fff'; dot.style.border = '2px solid #999'; }
  else { dot.style.background = PEN_COLORS[state.color]; dot.style.border = 'none'; }
}

onTap($('toggle'), () => toolbar.classList.toggle('collapsed'));
for (const b of document.querySelectorAll('#tools .tool')) onTap(b, () => { setTool(b.dataset.tool, b.dataset.color); updateDebug(); });
onTap($('undoBtn'), applyUndo);
onTap($('redoBtn'), applyRedo);
onTap($('hideBtn'), () => {
  const hidden = stage.classList.toggle('ink-hidden');
  $('hideBtn').textContent = hidden ? '보이기' : '숨기기';
});

// 전체 지우기: 0.7초 길게 누르기
let clearTimer = null;
const clearBtn = $('clearBtn');
clearBtn.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  clearBtn.classList.add('holding');
  clearTimer = setTimeout(() => {
    clearBtn.classList.remove('holding');
    if (state.strokes.length) {
      pushOp({ type: 'clear', prev: state.strokes.slice() });
      state.strokes = [];
      redrawAll(); save(); updateDebug();
    }
  }, 700);
});
for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) {
  clearBtn.addEventListener(ev, () => { clearTimeout(clearTimer); clearBtn.classList.remove('holding'); });
}

onTap($('pressureBtn'), () => {
  state.pressureOn = !state.pressureOn;
  $('pressureBtn').textContent = state.pressureOn ? '필압 ON' : '필압 OFF';
});

viewport.addEventListener('pointerdown', onPointerDown);
viewport.addEventListener('pointermove', onPointerMove);
viewport.addEventListener('pointerup', onPointerUp);
viewport.addEventListener('pointercancel', onPointerUp);
// iOS의 확대·길게 누르기 메뉴 막기 (목록 화면 스크롤과 도구 막대는 그대로)
document.addEventListener('touchmove', (e) => {
  if (!home.contains(e.target) && !toolbar.contains(e.target)) e.preventDefault();
}, { passive: false });
document.addEventListener('gesturestart', (e) => e.preventDefault());
window.addEventListener('resize', () => { layout(); if (state.view === 'lesson') fitText(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushSave();
  else checkUpdate();
});

// ───────── 새 버전 확인 → 스스로 새로 고침 ─────────
// 홈 화면 앱은 예전 화면을 한동안 기억해 두므로, 열 때마다 version.json(기억하지 않음)을 보고
// 버전이 다르면 주소 끝에 ?v=새버전 을 붙여 새로 받아 온다. 수업 중이었으면 그 화면으로 돌아간다.
let checking = false;
async function checkUpdate() {
  if (checking) return;
  checking = true;
  try {
    const r = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) return;
    const latest = String((await r.json()).version || '');
    if (!latest || latest === VERSION) return;
    const tried = sessionStorage.getItem('noah-board:update-tried');
    if (tried === latest) return; // 한 번 바꿔 봤는데도 예전 것이면 되풀이하지 않음
    sessionStorage.setItem('noah-board:update-tried', latest);
    if (state.view === 'lesson') sessionStorage.setItem('noah-board:auto-resume', '1');
    await flushSave();
    const url = new URL(location.href);
    url.searchParams.set('v', latest);
    location.replace(url.toString());
  } catch { /* 인터넷이 없으면 그대로 사용 */ } finally {
    checking = false;
  }
}

// 컴퓨터에서 시험할 때: 좌우 화살표로 화면 이동
window.addEventListener('keydown', (e) => {
  if (state.view !== 'lesson') return;
  if (e.key === 'ArrowRight') showPage(state.page + 1);
  if (e.key === 'ArrowLeft') showPage(state.page - 1);
});

// ───────── 시작 ─────────
setTool('pen', 'black');
{
  // 처음 화면 아래에 버전 표시 (방금 새 버전으로 바뀌었으면 알려 줌)
  const ver = $('homeVer');
  const justUpdated = sessionStorage.getItem('noah-board:update-tried') === VERSION;
  ver.textContent = `노아 보드 ${VERSION}${justUpdated ? ' · 새 버전으로 바뀌었습니다' : ''}`;
  ver.classList.toggle('new', justUpdated);
  if (justUpdated) sessionStorage.removeItem('noah-board:update-tried');
}
checkUpdate();
(async () => {
  try {
    state.index = await loadIndex();
    state.courses = await Promise.all((state.index.courses || []).map(async (c) => ({ id: c.id, data: await getJSON(`${c.id}/course.json`) })));
    if (state.courses.length === 1) await renderLessons(state.courses[0]);
    else renderCourses();
    if (sessionStorage.getItem('noah-board:auto-resume')) {
      sessionStorage.removeItem('noah-board:auto-resume');
      const last = readLast();
      const course = last && state.courses.find((c) => c.id === last.course);
      const meta = course && course.data.lessons.find((l) => l.id === last.lesson);
      if (meta) openLesson(course, await getLesson(course, meta), last.page || 0);
    }
  } catch (err) {
    showHome();
    setHomeMsg(`수업 데이터를 불러오지 못했습니다.\n${err.message}`);
  }
})();
