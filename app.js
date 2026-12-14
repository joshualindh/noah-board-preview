// 노아 보드 — 펜 판서 시제품 0.1
// 시험 항목: 필압, 손바닥 무시, 빠른 필기, 형광펜이 글자 아래에 깔리는지, 판서 저장·복원, TV 미러링 지연
import { getStroke } from './vendor/perfect-freehand.mjs';

const STAGE_W = 1600;
const STAGE_H = 1200;
const COURSE_ID = 'prototype';
const VERSION = '시제품 0.1.1';

const PEN_COLORS = { black: '#111111', red: '#d62828', blue: '#1d4ed8' };
const HL_COLOR = 'rgba(255, 214, 0, 0.38)';
const PEN_SIZE = 7;          // 무대 단위(1600 기준)
const HL_SIZE = 30;
const ERASER_RADIUS = 22;
const SWIPE_MIN = 80;        // 화면 픽셀
const PEN_QUIET_MS = 600;    // 펜을 뗀 뒤 이 시간 동안은 손가락 터치를 무시(손바닥 대비)

// ── 시험용 화면 3개 ──
const PAGES = [
  {
    id: 'L00-S1-P01',
    html: `
      <h1>① 글자 위에 쓰기 · 형광펜</h1>
      <p class="line">한국어를 배워요. <span class="sound">[한구거를 배워요]</span></p>
      <p class="line">밥을 먹고 학교에 갔어요.</p>
      <p class="line">날씨가 좋아서 공원에 사람이 많았어요.</p>
      <p class="line">어느 나라 사람이에요? = 何人ですか。</p>`,
  },
  {
    id: 'L00-S1-P02',
    html: `
      <h1>② 동그라미·밑줄 (4지선다)</h1>
      <p class="q">가: 이 사과 (       )예요?
나: 삼천 원이에요.</p>
      <div class="choices"><div>① 어디</div><div>② 얼마</div><div>③ 누구</div><div>④ 언제</div></div>`,
  },
  {
    id: 'L00-S1-P03',
    lines: true,
    html: `<h1>③ 빈 칠판 — 빠르게 쓰기, 손바닥 대고 쓰기</h1>`,
  },
];

// ── 요소 ──
const $ = (id) => document.getElementById(id);
const stage = $('stage');
const viewport = $('viewport');
const content = $('content');
const canvases = { hl: $('hl'), ink: $('ink'), live: $('live') };
const ctx = { hl: canvases.hl.getContext('2d'), ink: canvases.ink.getContext('2d'), live: canvases.live.getContext('2d') };
const toolbar = $('toolbar');
const debugText = $('debugText');

// ── 상태 ──
const state = {
  page: 0,
  tool: 'pen',          // pen | highlighter | eraser
  color: 'black',
  pressureOn: true,
  strokes: [],          // 지금 화면의 획
  undo: [],
  redo: [],
  drawing: null,        // 그리는 중인 획
  erasing: null,        // 지우는 중 { items: [{stroke, index}] }
  activePen: null,      // 펜 pointerId
  lastPenUp: 0,
  swipe: null,          // 손가락 스와이프 후보
  ignoredTouches: 0,
  scale: 1,
  offX: 0,
  offY: 0,
  livePending: false,
  stats: null,
};

// ── 화면 맞춤 ──
function layout() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const scale = Math.min(vw / STAGE_W, vh / STAGE_H);
  state.scale = scale;
  state.offX = (vw - STAGE_W * scale) / 2;
  state.offY = (vh - STAGE_H * scale) / 2;
  stage.style.transform = `translate(${state.offX}px, ${state.offY}px) scale(${scale})`;

  const k = scale * (window.devicePixelRatio || 1);
  for (const name of Object.keys(canvases)) {
    const c = canvases[name];
    c.width = Math.round(STAGE_W * k);
    c.height = Math.round(STAGE_H * k);
    ctx[name].setTransform(c.width / STAGE_W, 0, 0, c.height / STAGE_H, 0, 0);
  }
  redrawAll();
}

function toStage(e) {
  return [
    (e.clientX - state.offX) / state.scale,
    (e.clientY - state.offY) / state.scale,
    state.pressureOn ? (e.pressure > 0 ? e.pressure : 0.5) : 0.5,
  ];
}

// ── 일본어 자동 표시: 가나·한자 구간에 lang="ja" ──
const JA_RE = /[　-〿぀-ヿㇰ-ㇿ㐀-䶿一-鿿豈-﫿＀-￯]+/g;
function markJapanese(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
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

// ── 획 그리기 ──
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
  for (const s of state.strokes) {
    drawStroke(s.tool === 'highlighter' ? ctx.hl : ctx.ink, s);
  }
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

// ── 지우개 (획 단위) ──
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

// ── 되돌리기·다시 하기 ──
function applyUndo() {
  const op = state.undo.pop();
  if (!op) return;
  if (op.type === 'add') {
    const i = state.strokes.indexOf(op.stroke);
    if (i >= 0) state.strokes.splice(i, 1);
  } else if (op.type === 'erase') {
    const items = [...op.items].sort((a, b) => a.index - b.index);
    for (const it of items) state.strokes.splice(it.index, 0, it.stroke);
  } else if (op.type === 'clear') {
    state.strokes = op.prev.slice();
  }
  state.redo.push(op);
  redrawAll();
  save();
  updateDebug();
}

function applyRedo() {
  const op = state.redo.pop();
  if (!op) return;
  if (op.type === 'add') {
    state.strokes.push(op.stroke);
  } else if (op.type === 'erase') {
    for (const it of op.items) {
      const i = state.strokes.indexOf(it.stroke);
      if (i >= 0) state.strokes.splice(i, 1);
    }
  } else if (op.type === 'clear') {
    state.strokes = [];
  }
  state.undo.push(op);
  redrawAll();
  save();
  updateDebug();
}

function pushOp(op) {
  state.undo.push(op);
  state.redo = [];
}

// ── 저장 (IndexedDB, 화면별 획 목록) ──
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

function inkKey(pageId) {
  return `${COURSE_ID}|${pageId}`;
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  const pageId = PAGES[state.page].id;
  const strokes = state.strokes.map(({ id, tool, color, width, pressure, points }) => ({ id, tool, color, width, pressure, points }));
  saveTimer = setTimeout(async () => {
    try {
      const d = await db();
      const tx = d.transaction('ink', 'readwrite');
      tx.objectStore('ink').put({
        course_id: COURSE_ID,
        page_id: pageId,
        ink_set: 'default',
        font_scale: 1,
        updated: new Date().toISOString(),
        strokes,
      }, inkKey(pageId));
    } catch (err) {
      debugText.textContent = `저장 실패: ${err && err.message}`;
    }
  }, 300);
}

async function load(pageId) {
  try {
    const d = await db();
    return await new Promise((resolve) => {
      const req = d.transaction('ink').objectStore('ink').get(inkKey(pageId));
      req.onsuccess = () => resolve(req.result ? req.result.strokes : []);
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

// ── 화면 이동 ──
async function showPage(index) {
  if (index < 0 || index >= PAGES.length) return;
  clearTimeout(saveTimer);
  // 지금 화면의 판서는 넘기기 전에 바로 저장
  if (content.childElementCount) await flushSave();
  state.page = index;
  const page = PAGES[index];
  content.className = page.lines ? 'lines' : '';
  content.innerHTML = page.html;
  markJapanese(content);
  state.strokes = await load(page.id);
  state.undo = [];
  state.redo = [];
  redrawAll();
  $('pageno').textContent = `${index + 1} / ${PAGES.length}`;
  updateDebug();
  try { localStorage.setItem('noah-board:page', String(index)); } catch { /* 저장 못 해도 무시 */ }
}

function flushSave() {
  return new Promise((resolve) => {
    const pageId = PAGES[state.page].id;
    const strokes = state.strokes.map(({ id, tool, color, width, pressure, points }) => ({ id, tool, color, width, pressure, points }));
    db().then((d) => {
      const tx = d.transaction('ink', 'readwrite');
      tx.objectStore('ink').put({ course_id: COURSE_ID, page_id: pageId, ink_set: 'default', font_scale: 1, updated: new Date().toISOString(), strokes }, inkKey(pageId));
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    }).catch(() => resolve());
  });
}

// ── 펜 입력 ──
function isPen(e) {
  return e.pointerType === 'pen' || e.pointerType === 'mouse';
}

function onPointerDown(e) {
  if (e.pointerType === 'touch') {
    // 펜을 쓰는 중이거나 막 뗀 뒤의 손가락·손바닥은 무시
    if (state.activePen !== null || performance.now() - state.lastPenUp < PEN_QUIET_MS) {
      state.ignoredTouches++;
      updateDebug();
      return;
    }
    if (state.swipe) {
      state.swipe.cancelled = true; // 손가락 두 개 이상 → 스와이프 아님
    } else {
      state.swipe = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), cancelled: false };
    }
    return;
  }
  if (!isPen(e) || (e.pointerType === 'mouse' && e.button !== 0)) return;
  e.preventDefault();
  try { viewport.setPointerCapture(e.pointerId); } catch { /* 무시 */ }
  state.activePen = e.pointerId;
  state.swipe = null;
  toolbar.classList.add('collapsed');
  requestWakeLock();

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
    return;
  }
  if (e.pointerId !== state.activePen) return;
  e.preventDefault();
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
    const sw = state.swipe;
    if (sw && sw.id === e.pointerId) {
      state.swipe = null;
      const dx = e.clientX - sw.x;
      const dy = e.clientY - sw.y;
      const dt = performance.now() - sw.t;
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
    if (state.erasing.items.length) {
      pushOp({ type: 'erase', items: state.erasing.items });
      save();
    }
    state.erasing = null;
  } else if (state.drawing) {
    const s = state.drawing;
    state.drawing = null;
    clearCtx(ctx.live);
    state.strokes.push(s);
    drawStroke(s.tool === 'highlighter' ? ctx.hl : ctx.ink, s);
    pushOp({ type: 'add', stroke: s });
    save();
  }
  updateDebug();
}

function updateDebug() {
  const st = state.stats;
  const parts = [VERSION, toolLabel(), `획 ${state.strokes.length}`];
  if (st) {
    const sec = Math.max(0.001, (performance.now() - st.t0) / 1000);
    parts.push(`${st.type} · 점 ${st.n} · ${Math.round(st.n / sec)}점/초 · 필압 ${st.pmin.toFixed(2)}–${st.pmax.toFixed(2)}`);
  }
  if (state.ignoredTouches) parts.push(`무시한 터치 ${state.ignoredTouches}`);
  debugText.textContent = parts.join(' | ');
}

// ── 화면 꺼짐 방지 (iPadOS 18.4 이상 홈 화면 웹앱에서만 동작, 안 되면 무시) ──
let wakeLock = null;
async function requestWakeLock() {
  if (wakeLock || !('wakeLock' in navigator)) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch { /* 지원하지 않음 */ }
}

// ── 도구 막대 ──
function setTool(tool, color) {
  state.tool = tool;
  if (color) state.color = color;
  for (const b of document.querySelectorAll('#tools .tool')) {
    const same = b.dataset.tool === tool && (tool !== 'pen' || b.dataset.color === state.color);
    b.classList.toggle('active', same);
  }
  const dot = document.querySelector('#toggle .dot');
  if (tool === 'highlighter') {
    dot.style.background = 'rgba(255, 214, 0, 0.9)';
    dot.style.border = 'none';
  } else if (tool === 'eraser') {
    dot.style.background = '#fff';
    dot.style.border = '2px solid #999';
  } else {
    dot.style.background = PEN_COLORS[state.color];
    dot.style.border = 'none';
  }
}

// 버튼: iPad Safari에서는 click이 늦거나 빠지는 경우가 있어 pointerup에서 바로 처리
function onTap(el, fn) {
  let downId = null;
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    downId = e.pointerId;
  });
  el.addEventListener('pointerup', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (downId !== e.pointerId) return;
    downId = null;
    fn(e);
  });
  el.addEventListener('pointercancel', () => { downId = null; });
  // 키보드·접근성용 (pointerup으로 이미 처리한 click은 무시)
  el.addEventListener('click', (e) => {
    e.preventDefault();
    if (e.detail === 0) fn(e);
  });
}

const TOOL_NAMES = { black: '검정 펜', red: '빨강 펜', blue: '파랑 펜', highlighter: '형광펜', eraser: '지우개' };
function toolLabel() {
  return state.tool === 'pen' ? TOOL_NAMES[state.color] : TOOL_NAMES[state.tool];
}

onTap($('toggle'), () => toolbar.classList.toggle('collapsed'));
for (const b of document.querySelectorAll('#tools .tool')) {
  onTap(b, () => {
    setTool(b.dataset.tool, b.dataset.color);
    updateDebug();
  });
}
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
      redrawAll();
      save();
      updateDebug();
    }
  }, 700);
});
for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) {
  clearBtn.addEventListener(ev, () => {
    clearTimeout(clearTimer);
    clearBtn.classList.remove('holding');
  });
}

onTap($('pressureBtn'), () => {
  state.pressureOn = !state.pressureOn;
  $('pressureBtn').textContent = state.pressureOn ? '필압 ON' : '필압 OFF';
});

viewport.addEventListener('pointerdown', onPointerDown);
viewport.addEventListener('pointermove', onPointerMove);
viewport.addEventListener('pointerup', onPointerUp);
viewport.addEventListener('pointercancel', onPointerUp);
// iOS의 길게 누르기 메뉴·확대 막기
document.addEventListener('touchmove', (e) => { if (!toolbar.contains(e.target)) e.preventDefault(); }, { passive: false });
document.addEventListener('gesturestart', (e) => e.preventDefault());
window.addEventListener('resize', layout);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushSave();
});

// 컴퓨터에서 시험할 때: 좌우 화살표로 화면 이동
window.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowRight') showPage(state.page + 1);
  if (e.key === 'ArrowLeft') showPage(state.page - 1);
});

// ── 시작 ──
setTool('pen', 'black');
layout();
let startPage = 0;
try { startPage = Math.min(PAGES.length - 1, Math.max(0, Number(localStorage.getItem('noah-board:page')) || 0)); } catch { /* 무시 */ }
showPage(startPage);
updateDebug();
