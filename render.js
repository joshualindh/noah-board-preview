// 노아 보드 — noah-board/1 항목을 수업 화면 HTML로 바꾼다.
// 화면에 바로 보이는 것 / 「정답」을 누를 때만 보이는 것 / 교사만 보는 것(길게 누르기)을 나눈다.

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// 글자 꾸미기: {{빈칸}}, **굵게**, __밑줄__, 줄바꿈
export function md(s) {
  let h = esc(s);
  h = h.replace(/\{\{(.+?)\}\}/g, (_, a) => `<span class="blank"><span class="ans">${a}</span></span>`);
  h = h.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  h = h.replace(/__(.+?)__/g, '<u>$1</u>');
  // 빈 괄호 ( ) 는 판서로 글자를 써 넣을 수 있게 넓힌다
  h = h.replace(/\(\s*\)/g, '(<span class="paren-gap"></span>)').replace(/（\s*）/g, '（<span class="paren-gap"></span>）');
  h = h.replace(/\n/g, '<br>');
  return h;
}

const MARKS = {
  circled: ['①', '②', '③', '④', '⑤'],
  number: ['1.', '2.', '3.', '4.', '5.'],
  alpha: ['a.', 'b.', 'c.', 'd.', 'e.'],
};

const LANG_ATTR = (l) => (l ? ` lang="${esc(l)}"` : '');

// 한 화면(page)을 그린다. 돌려주는 값:
//   html     — 수업 화면 본문
//   answers  — (0.2.4부터 비어 있음) 해설은 각 문제 바로 아래 .a-inline 으로 html 안에 들어감
//   notes    — 교사만 보는 메모·대본 HTML 목록 (길게 누르기)
//   hasReveal — 「정답」 버튼이 필요한가
//   bg       — 빈 판서 화면 배경 (none | lines | grid)
export function renderPage(page, ctx) {
  const out = { html: '', answers: [], notes: [], hasReveal: false, bg: 'none' };
  const parts = [];
  for (const item of page.items || []) {
    parts.push(renderItem(item, ctx, out, false));
  }
  out.html = parts.join('');
  if (out.html.includes('class="blank"')) out.hasReveal = true;
  if (out.answers.length) out.hasReveal = true;
  return out;
}

function note(out, label, text) {
  if (text) out.notes.push(`<div class="n-item"><span class="n-label">${esc(label)}</span>${md(text)}</div>`);
}

function scriptHtml(script) {
  return (script || []).map((l) => `<div class="s-line">${l.speaker ? `<span class="s-who">${esc(l.speaker)}:</span> ` : ''}${md(l.text)}</div>`).join('');
}

// 문제마다 해설(정답·해설·대본)을 그 문제 바로 아래에 붙인다. 「정답」을 누르거나 정답 선택지를 누르면 보인다.
function renderItem(item, ctx, out, nested) {
  const start = out.answers.length;
  const html = renderItemBody(item, ctx, out, nested);
  const mine = out.answers.splice(start);
  if (!mine.length) return html;
  out.hasReveal = true;
  return `${html}<div class="a-inline">${mine.join('')}</div>`;
}

function renderItemBody(item, ctx, out, nested) {
  const lang = item.lang;
  note(out, '메모', item.teacher_note);
  switch (item.type) {
    case 'explain': return explain(item, out);
    case 'choice': return choice(item, ctx, out, nested);
    case 'fill_blank': return fillBlank(item, out);
    case 'listening': return listening(item, ctx, out);
    case 'reading': return reading(item, ctx, out);
    case 'word_list': return wordList(item, out);
    case 'qa': return qa(item, out, lang);
    case 'blank':
      out.bg = item.background || 'none';
      return item.title ? `<div class="it blank-page"><h2>${md(item.title)}</h2></div>` : '<div class="it blank-page"></div>';
    case 'pdf_page':
      return `<div class="it unsupported">PDF·이미지 화면은 2단계에서 지원합니다${item.title ? ` (${esc(item.title)})` : ''}.</div>`;
    default:
      return `<div class="it unsupported">지원하지 않는 화면: ${esc(item.type)}</div>`;
  }
}

function explain(item, out) {
  let h = '<div class="it explain">';
  if (item.title) h += `<h2>${md(item.title)}</h2>`;
  if (item.body) h += `<p class="body">${md(item.body)}</p>`;
  if (item.table && Array.isArray(item.table.rows)) {
    h += '<table class="tbl">';
    if (Array.isArray(item.table.header)) h += `<thead><tr>${item.table.header.map((c) => `<th>${md(c)}</th>`).join('')}</tr></thead>`;
    h += `<tbody>${item.table.rows.map((r) => `<tr>${r.map((c) => `<td${/^\s*\{\{[^{}]+\}\}\s*$/.test(String(c)) ? ' class="cell-blank"' : ''}>${md(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  }
  if (Array.isArray(item.examples) && item.examples.length) {
    h += `<ul class="examples">${item.examples.map((e) => `<li><span class="ex-text">${md(e.text)}</span>${e.note ? `<span class="ex-note">${md(e.note)}</span>` : ''}</li>`).join('')}</ul>`;
  }
  return h + '</div>';
}

function choiceList(item, ctx) {
  const marks = MARKS[ctx.answerStyle] || MARKS.circled;
  const ch = item.choices || [];
  const plainLen = Math.max(0, ...ch.map((c) => String(c).replace(/\{\{|\}\}|\*\*|__/g, '').length));
  const cols = plainLen <= 4 ? 4 : plainLen <= 13 ? 2 : 1;
  return `<ol class="choices cols${Math.min(cols, ch.length || 1)}">${ch.map((c, i) =>
    `<li class="ch${item.answer === i + 1 ? ' correct' : ''}"><span class="mark">${marks[i] || i + 1}</span><span class="ch-text">${md(c)}</span></li>`).join('')}</ol>`;
}

function choice(item, ctx, out, nested) {
  let h = `<div class="it choice${nested ? ' nested' : ''}">`;
  if (item.instruction) h += `<p class="inst">${md(item.instruction)}</p>`;
  if (item.example) h += `<div class="example"><span class="ex-label">〈보기〉</span>${md(item.example)}</div>`;
  if (item.passage) h += `<div class="passage">${md(item.passage)}</div>`;
  const no = item.number != null ? `<span class="qno">${esc(item.number)}.</span> ` : '';
  if (item.question) h += `<p class="q">${no}${md(item.question)}</p>`;
  else if (no) h += `<p class="q qno-only">${no}</p>`;
  h += choiceList(item, ctx);
  h += '</div>';
  if (item.answer) out.answers.push(`<div class="a-item"><span class="a-label">${item.number != null ? esc(item.number) + '. ' : ''}정답</span> ${(MARKS[ctx.answerStyle] || MARKS.circled)[item.answer - 1] || item.answer}${item.explanation ? ` — ${md(item.explanation)}` : ''}</div>`);
  else if (item.explanation) out.answers.push(`<div class="a-item">${md(item.explanation)}</div>`);
  return h;
}

function fillBlank(item, out) {
  let h = '<div class="it fill">';
  if (item.instruction) h += `<p class="inst">${md(item.instruction)}</p>`;
  h += `<p class="fill-text">${md(item.text)}</p></div>`;
  if (item.explanation) out.answers.push(`<div class="a-item"><span class="a-label">발음·해설</span> ${md(item.explanation)}</div>`);
  if (item.script && item.script.length) out.notes.push(`<div class="n-item"><span class="n-label">읽을 문장</span>${scriptHtml(item.script)}</div>`);
  return h;
}

function questions(item, ctx, out) {
  return (item.questions || []).map((q) => renderItem(q, ctx, out, true)).join('');
}

function listening(item, ctx, out) {
  let h = '<div class="it listening">';
  if (item.instruction) h += `<p class="inst">${md(item.instruction)}</p>`;
  h += '<div class="listen-tag">듣기</div>';
  h += questions(item, ctx, out);
  h += '</div>';
  if (item.script && item.script.length) {
    out.notes.push(`<div class="n-item"><span class="n-label">대본</span>${scriptHtml(item.script)}</div>`);
    if (item.script_on_answer) out.answers.push(`<div class="a-item a-script"><span class="a-label">대본</span>${scriptHtml(item.script)}</div>`);
  }
  if (item.explanation) out.answers.push(`<div class="a-item"><span class="a-label">해설</span> ${md(item.explanation)}</div>`);
  return h;
}

function reading(item, ctx, out) {
  const style = item.passage_style || 'plain';
  let h = '<div class="it reading">';
  if (item.instruction) h += `<p class="inst">${md(item.instruction)}</p>`;
  if (style === 'notice' && item.notice) {
    const n = item.notice;
    h += `<div class="notice">${n.title ? `<div class="n-title">${md(n.title)}</div>` : ''}<table>${(n.rows || []).map((r) =>
      `<tr><th>${md(r[0])}</th><td>${md(r[1])}</td></tr>`).join('')}</table>${n.note ? `<div class="n-note">${md(n.note)}</div>` : ''}</div>`;
  } else if (style === 'message' && Array.isArray(item.messages)) {
    const first = item.messages[0] && item.messages[0].from;
    h += `<div class="msgs">${item.messages.map((m) => `<div class="msg ${m.from === first ? 'left' : 'right'}"><div class="from">${esc(m.from)}</div><div class="bubble">${md(m.text)}</div>${m.time ? `<div class="time">${esc(m.time)}</div>` : ''}</div>`).join('')}</div>`;
  } else if (item.passage) {
    h += `<div class="passage">${md(item.passage)}</div>`;
  }
  h += questions(item, ctx, out);
  h += '</div>';
  if (item.explanation) out.answers.push(`<div class="a-item"><span class="a-label">해설</span> ${md(item.explanation)}</div>`);
  return h;
}

function wordList(item, out) {
  const test = item.mode === 'test';
  const toTerm = (item.direction || 'meaning_to_term') === 'meaning_to_term';
  const words = item.words || [];
  const cols = words.length > 6 ? 2 : 1;
  let h = `<div class="it words">${item.title ? `<h2>${md(item.title)}</h2>` : ''}<ol class="wl cols${cols}">`;
  h += words.map((w) => {
    const term = `<span class="w-term">${md(w.term)}</span>`;
    const mean = `<span class="w-mean">${md(w.meaning)}</span>`;
    if (!test) return `<li>${term}<span class="w-sep">—</span>${mean}</li>`;
    if (toTerm) return `<li>${mean}<span class="w-sep">→</span><span class="blank"><span class="ans">${md(w.term)}</span></span></li>`;
    return `<li>${term}<span class="w-sep">→</span><span class="blank"><span class="ans">${md(w.meaning)}</span></span></li>`;
  }).join('');
  return h + '</ol></div>';
}

function qa(item, out, lang) {
  let h = `<div class="it qa"><p class="prompt"${LANG_ATTR(lang)}>${md(item.prompt)}</p>`;
  if (item.answer) h += `<p class="qa-ans reveal"${LANG_ATTR(item.answer_lang)}>${md(item.answer)}</p>`;
  h += '</div>';
  if (item.answer) out.hasReveal = true;
  if (item.explanation) out.answers.push(`<div class="a-item"><span class="a-label">해설</span> ${md(item.explanation)}</div>`);
  return h;
}
