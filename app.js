/* TAPP – App-Logik. Keine Daten im Code: Aufgaben liegen im Browser und, wenn verbunden, als JSON im Daten-Repo. */
'use strict';

const APP_VERSION = 15;
const KEY_DATA = 'aufgaben.data';
const KEY_UI = 'aufgaben.ui';
const KEY_SYNC = 'aufgaben.sync';
const TOMBSTONE_DAYS = 90;
const SYNC_DELAY = 1500;
const SYNC_EVERY = 120000;

const ROLES = [
  { id: 'dc', label: 'DC' },
  { id: 'dm', label: 'DM' },
  { id: 'qm', label: 'QM' },
  { id: 'it', label: 'IT' },
  { id: 'meta', label: 'Meta' }
]; // Bauhaus-Look: Rollen nur als Wort, ohne Farbe
const RECUR = { '': 'einmalig', d: 'täglich', wd: 'werktags', w: 'wöchentlich', w2: 'alle 2 Wochen', m: 'monatlich', y: 'jährlich', tage: 'an Wochentagen …' };
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const PRIOS = ['A', 'B', 'C', 'D'];
const EFFORTS = ['S', 'M', 'L', 'XL'];
const PERIODS = [['heute', 'Heute'], ['morgen', 'Morgen'], ['woche', 'Woche'], ['naechste', 'Nächste'], ['alle', 'Alle']];
const TITLES = { heute: 'Heute', morgen: 'Morgen', woche: 'Diese Woche', naechste: 'Nächste Woche', alle: 'Alle Aufgaben' };
const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const WDL = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];

/* ---------- Datum (lokal, als JJJJ-MM-TT) ---------- */
const pad = n => String(n).padStart(2, '0');
const toStr = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d, 12); };
const today = () => toStr(new Date());
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return toStr(d); };
const diffDays = (a, b) => Math.round((parse(a) - parse(b)) / 864e5);
const short = s => { const d = parse(s); return WD[d.getDay()] + ' ' + d.getDate() + '.' + (d.getMonth() + 1) + '.'; };
const dm = s => { const d = parse(s); return d.getDate() + '.' + (d.getMonth() + 1) + '.'; };
function stepDate(s, r, days) {
  const d = parse(s);
  if (r === 'tage' && days && days.length) { do { d.setDate(d.getDate() + 1); } while (!days.includes(d.getDay())); return toStr(d); }
  if (r === 'd') d.setDate(d.getDate() + 1);
  else if (r === 'w') d.setDate(d.getDate() + 7);
  else if (r === 'w2') d.setDate(d.getDate() + 14);
  else if (r === 'wd') { do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6); }
  else if (r === 'm') { const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + 1); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); }
  else if (r === 'y') d.setFullYear(d.getFullYear() + 1);
  return toStr(d);
}
function nextDue(due, r, days) {
  let n = stepDate(due, r, days);
  const t = today();
  while (n <= t) n = stepDate(n, r, days); // Verpasstes staut sich nicht: der nächste Termin liegt nach heute
  return n;
}
const hhmm = () => { const d = new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const recurLabel = t => t.recur === 'tage' ? (t.recurDays && t.recurDays.length ? DAY_ORDER.filter(d => t.recurDays.includes(d)).map(d => WD[d]).join(', ') : 'Wochentage wählen') : RECUR[t.recur];
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

/* ---------- Speicher ---------- */
function load(key, fallback) { try { const v = JSON.parse(localStorage.getItem(key)); return v == null ? fallback : v; } catch (e) { return fallback; } }
function store(key, v) { localStorage.setItem(key, JSON.stringify(v)); }

let db = load(KEY_DATA, { schema: 1, tasks: [] });
if (!Array.isArray(db.tasks)) db = { schema: 1, tasks: [] };
const ui = Object.assign({ period: 'woche', role: 'all', theme: 'dark', addRole: 'it' }, load(KEY_UI, {}), { showDone: false });
let open = { id: null, field: null, confirm: false };

const live = () => db.tasks.filter(t => !t.deleted);
const byId = id => db.tasks.find(t => t.id === id && !t.deleted);
function save() { store(KEY_DATA, db); }
function saveUi() { store(KEY_UI, { period: ui.period, role: ui.role, theme: ui.theme, addRole: ui.addRole }); } // «Erledigte zeigen» gilt nur bis zum nächsten Öffnen

function change(id, fields, opts) {
  const t = byId(id);
  if (!t) return;
  Object.assign(t, fields, { updatedAt: Date.now() });
  save();
  scheduleSync();
  if (!opts || !opts.quiet) render();
}

/* ---------- Ansicht: Gruppen und Filter ---------- */
function groupKey(t, td) {
  if (!t.due) return 'none';
  const d = diffDays(t.due, td);
  if (d < 0) return t.done ? td : 'over';
  if (d <= 6) return t.due;
  return 'later';
}
function nextWorkday(td) {
  let d = addDays(td, 1);
  while ([0, 6].includes(parse(d).getDay())) d = addDays(d, 1);
  return d;
}
function visibleToday(t, td) {
  return !t.done || (t.doneAt || '') >= td; // Erledigtes verschwindet, wenn sein Tag vorbei ist
}
function inPeriod(t, p, td) {
  if (p === 'alle') return true;
  if (!t.due) return false;
  const d = diffDays(t.due, td);
  if (d < 0) return true; // Überfälliges bleibt in jedem Zeitraum sichtbar
  if (p === 'heute') return d === 0;
  if (p === 'morgen') return d === 1;
  if (p === 'woche') return d <= ((7 - parse(td).getDay()) % 7); // laufende Woche bis Sonntag
  if (p === 'naechste') {
    const wd = parse(td).getDay();
    const mon = addDays(td, ((8 - wd) % 7) || 7);
    return t.due >= mon && t.due <= addDays(mon, 6);
  }
  return true;
}
const roleOf = id => ROLES.find(r => r.id === id) || ROLES[ROLES.length - 1];

/* Notiz: nur **fett** und Aufzählung mit «- » */
function inlineMd(text) {
  return text.split(/(\*\*[^*]+\*\*)/).filter(Boolean).map(p => /^\*\*[^*]+\*\*$/.test(p) ? el('strong', { text: p.slice(2, -2) }) : p);
}
function noteView(text) {
  const box = el('div', { class: 'note-view' });
  let ul = null;
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*[-*•]\s+(.*)$/);
    if (m) { if (!ul) { ul = el('ul'); box.append(ul); } ul.append(el('li', null, inlineMd(m[1]))); continue; }
    ul = null;
    box.append(line.trim() ? el('p', null, inlineMd(line)) : el('p', { class: 'gap' }));
  }
  return box;
}
function noteKeys(e) {
  if (e.key !== 'Enter' || e.shiftKey) return;
  const ta = e.target, v = ta.value, pos = ta.selectionStart;
  const ls = v.lastIndexOf('\n', pos - 1) + 1;
  const line = v.slice(ls, pos);
  const m = line.match(/^(\s*[-*•]\s+)(.*)$/);
  if (!m) return;
  e.preventDefault();
  if (!m[2].trim()) { ta.setRangeText('', ls, pos, 'end'); }   // leerer Punkt beendet die Aufzählung
  else ta.setRangeText('\n' + m[1], pos, ta.selectionEnd, 'end');
  ta.dispatchEvent(new Event('input'));
}

/* ---------- Rendern ---------- */
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
}

function render() {
  const td = today();
  const focus = rememberFocus();
  const all = live().filter(t => visibleToday(t, td));
  const roleOk = t => ui.role === 'all' || t.role === ui.role;
  const openCount = (p, list) => list.filter(t => !t.done && inPeriod(t, p, td)).length;

  // Zeitraum
  $$('[data-periods]').forEach(box => {
    box.replaceChildren(...PERIODS.map(([id, label]) => el('button', {
      type: 'button', 'aria-pressed': String(ui.period === id),
      onclick: () => { ui.period = id; open.id = null; saveUi(); render(); }
    }, el('span', { class: 'lbl', text: label }), el('span', { class: 'n', text: String(openCount(id, all.filter(roleOk))) }))));
  });
  // Rollen
  const inP = all.filter(t => inPeriod(t, ui.period, td));
  $$('[data-roles]').forEach(box => {
    const list = [{ id: 'all', label: 'Alle' }].concat(ROLES);
    box.replaceChildren(...list.map(r => el('button', {
      type: 'button', 'aria-pressed': String(ui.role === r.id),
      onclick: () => { ui.role = r.id; open.id = null; saveUi(); render(); }
    }, el('span', { class: 'lbl', text: r.label }),
      el('span', { class: 'n', text: String(inP.filter(t => !t.done && (r.id === 'all' || t.role === r.id)).length) }))));
  });
  $$('[data-title]').forEach(h => { h.textContent = TITLES[ui.period]; });

  // Liste. Am PC zeigt «Heute» zwei Spalten: links Überfälliges und heute, rechts bis zum nächsten Arbeitstag
  const cols = desktop() && ui.period === 'heute';
  const nwd = nextWorkday(td);
  const inView = (cols ? all.filter(t => t.due && t.due <= nwd) : inP).filter(roleOk);
  // Erledigtes ist ausgeblendet; unten zeigt ein Umschalter, wie viel heute erledigt ist, und blendet es bei Bedarf ein
  const doneN = inView.filter(t => t.done).length;
  const shown = ui.showDone ? inView : inView.filter(t => !t.done);
  const keys = ['over'];
  for (let i = 0; i <= 6; i++) keys.push(addDays(td, i));
  keys.push('later', 'none');
  const list = $('#list');
  const build = ks => {
    const out = [];
    for (const k of ks) {
      const tasks = shown.filter(t => groupKey(t, td) === k).sort((a, b) => (a.done - b.done) || (a.ord - b.ord));
      if (!tasks.length) continue;
      let label, date = '', cls = '';
      if (k === 'over') { label = 'Überfällig'; cls = 'over'; }
      else if (k === 'later') label = 'Später';
      else if (k === 'none') label = 'Ohne Tag';
      else if (k === td) { label = 'Heute'; date = short(k); cls = 'today'; }
      else if (k === addDays(td, 1)) { label = 'Morgen'; date = short(k); }
      else { label = WDL[parse(k).getDay()]; date = dm(k); }
      const head = el('div', { class: 'ghead' },
        el('span', { class: 'glabel ' + cls, text: label }),
        date ? el('span', { class: 'gdate', text: date }) : null,
        el('span', { class: 'n', text: String(tasks.filter(t => !t.done).length) }),
        k === 'over' ? el('button', { type: 'button', class: 'quiet', onclick: allToday }, 'Alle auf heute') : null);
      out.push(el('section', { class: 'group' }, head, el('div', { class: 'rows', 'data-group': k }, tasks.map(t => row(t, k, td)))));
    }
    return out;
  };
  let groups;
  list.classList.toggle('cols', cols);
  if (cols) {
    const right = [];
    for (let d = addDays(td, 1); d <= nwd; d = addDays(d, 1)) right.push(d);
    const L = build(['over', td]), R = build(right);
    if (!L.length) L.push(el('div', { class: 'empty', text: 'Heute nichts offen.' }));
    if (!R.length) R.push(el('section', { class: 'group' }, el('div', { class: 'ghead' }, el('span', { class: 'glabel', text: WDL[parse(nwd).getDay()] }), el('span', { class: 'gdate', text: dm(nwd) })), el('div', { class: 'empty', text: 'Noch nichts geplant.' })));
    groups = [el('div', { class: 'col', 'data-col': td }, L), el('div', { class: 'col', 'data-col': nwd }, R)];
    $$('[data-title]').forEach(h => { h.textContent = 'Heute | ' + WDL[parse(nwd).getDay()]; });
  } else {
    groups = build(keys);
    if (!groups.length) groups.push(el('div', { class: 'empty', text: live().length ? 'Nichts offen in diesem Zeitraum.' : 'Noch keine Aufgaben. Oben eine erfassen.' }));
  }
  // Am PC steht der Umschalter oben neben dem Titel, damit er bei langer Liste nicht unter dem Rand verschwindet; am Handy unter der Liste
  const doneBtn = () => el('button', { type: 'button', class: 'done-toggle', 'aria-pressed': String(!!ui.showDone),
    onclick: () => { ui.showDone = !ui.showDone; render(); } }, ui.showDone ? 'Erledigte ausblenden' : 'Erledigt · ' + doneN);
  const doneTop = $('[data-done]');
  if (doneTop) doneTop.replaceChildren(doneN && desktop() ? doneBtn() : '');
  if (doneN && !desktop()) groups.push(doneBtn());
  list.replaceChildren(...groups);
  restoreFocus(focus);
}

// Bauhaus: Kopfzeile = Rolle · Prio · Aufwand · Wiederkehr (· Datum), rechts feste Plätze für Zeichen in 1-px-Linie
const SVG = {
  rec: 'M6.5 1a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11', // Kreis
  note: 'M1.5 1.5h10v10h-10z',                        // Quadrat
  list: 'M1 3h11 M1 6.5h11 M1 10h11'                  // drei Linien
};
function icon(kind, on, label) {
  const box = el('span', { class: 'ic', title: on ? label : null, 'aria-label': on ? label : null, role: on ? 'img' : null });
  if (on) box.innerHTML = '<svg width="13" height="13" viewBox="0 0 13 13" aria-hidden="true"><path d="' + SVG[kind] + '" fill="none" stroke="currentColor" stroke-width="1"/></svg>';
  return box;
}
function rowMeta(t, dueTxt, overdue) {
  const parts = [el('span', { class: 'mrole', text: roleOf(t.role).label }), el('span', { class: 'mprio p-' + t.prio, text: 'Prio ' + t.prio })];
  if (t.effort) parts.push(el('span', { class: 'meff', text: t.effort }));
  if (t.recur) parts.push(el('span', { text: recurLabel(t).replace(/, /g, ' ') }));
  if (dueTxt) parts.push(el('span', { class: overdue ? 'mover' : '', text: dueTxt }));
  const line = el('span', { class: 'rmeta' });
  parts.forEach((p, i) => { if (i) line.append(el('span', { class: 'msep', 'aria-hidden': 'true', text: '·' })); line.append(p); });
  return line;
}

function row(t, k, td) {
  const isOpen = open.id === t.id;
  const items = t.items || [];
  const overdue = t.due && !t.done && t.due < td;
  const dueTxt = t.due && (k === 'over' || k === 'later' || (t.done && t.due < td)) ? dm(t.due) : '';
  const role = roleOf(t.role);
  const r = el('div', { class: 'row' + (isOpen ? ' open' : '') + (t.done ? ' done' : ''), 'data-id': t.id },
    el('div', { class: 'rhead' },
      el('button', { type: 'button', class: 'chk', 'aria-label': t.done ? 'Wieder öffnen' : 'Erledigt', onclick: () => toggleDone(t.id) }, el('span', { text: '✓' })),
      el('button', { type: 'button', class: 'rbody', 'aria-expanded': String(isOpen), 'aria-label': role.label + ': ' + t.title, onclick: () => toggleOpen(t.id) },
        rowMeta(t, dueTxt, overdue),
        el('span', { class: 'rtitle', text: t.title })),
      el('span', { class: 'ricons' },
        icon('rec', !!t.recur, t.recur ? 'Wiederkehr: ' + recurLabel(t) : ''),
        icon('note', !!t.note, 'Notiz'),
        icon('list', items.length > 0, 'Liste ' + items.filter(i => i.done).length + '/' + items.length))));
  if (isOpen) r.append(editPanel(t));
  return r;
}

function editPanel(t) {
  const f = open.field;
  const td = today();
  const fields = [
    ['tag', t.due ? short(t.due) : 'Ohne Tag'], ['rolle', roleOf(t.role).label], ['prio', 'Prio ' + t.prio],
    ['aufwand', t.effort || 'Aufwand'], ['wieder', t.recur ? recurLabel(t) : 'einmalig'], ['notiz', 'Notiz'], ['liste', 'Liste']
  ];
  const line = el('div', { class: 'eline' });
  fields.forEach(([id, label], i) => {
    line.append(el('button', { type: 'button', 'aria-pressed': String(f === id), onclick: () => { open.field = f === id ? null : id; open.confirm = false; open.noteEdit = false; render(); } }, label));
    if (i < fields.length - 1) line.append(el('span', { class: 'sep', 'aria-hidden': 'true', text: '·' }));
  });
  const choice = (vals, cur, apply) => el('div', { class: 'choices' }, vals.map(([v, l]) => el('button', { type: 'button', 'aria-pressed': String(cur === v), onclick: () => change(t.id, apply(v)) }, l)));
  let extra = null;
  if (f === 'tag') {
    extra = el('div', { class: 'choices' },
      [[td, 'Heute'], [addDays(td, 1), 'Morgen'], ['', 'Ohne Tag']].map(([v, l]) => el('button', { type: 'button', 'aria-pressed': String((t.due || '') === v), onclick: () => change(t.id, { due: v }) }, l)),
      el('input', { type: 'date', value: t.due || '', 'aria-label': 'Datum', style: 'width:auto;min-height:38px', onchange: e => change(t.id, { due: e.target.value || '' }) }));
  }
  if (f === 'rolle') extra = choice(ROLES.map(r => [r.id, r.label]), t.role, v => ({ role: v }));
  if (f === 'prio') extra = choice(PRIOS.map(p => [p, p]), t.prio, v => ({ prio: v }));
  if (f === 'aufwand') extra = choice(EFFORTS.map(p => [p, p]), t.effort, v => ({ effort: v }));
  if (f === 'wieder') {
    extra = el('div', { class: 'items' },
      choice(Object.entries(RECUR).map(([v, l]) => [v, v === 'tage' ? 'an Wochentagen' : l]), t.recur || '', v => v === 'tage' && !(t.recurDays && t.recurDays.length) ? { recur: v, recurDays: [parse(t.due || td).getDay()] } : { recur: v }),
      t.recur === 'tage' ? dayPicker(t.recurDays || [], days => change(t.id, { recurDays: days })) : null);
  }
  if (f === 'notiz') {
    if (t.note && !open.noteEdit) {
      extra = el('div', { class: 'note-wrap', role: 'button', tabindex: '0', title: 'Antippen zum Bearbeiten',
        onclick: () => { open.noteEdit = true; render(); const a = $('.row.open textarea'); if (a) { a.focus(); a.setSelectionRange(a.value.length, a.value.length); } },
        onkeydown: e => { if (e.key === 'Enter') e.target.click(); } }, noteView(t.note));
    } else {
      const ta = el('textarea', { 'data-k': 'note', 'aria-label': 'Notiz', placeholder: 'Notiz', onkeydown: noteKeys,
        oninput: e => change(t.id, { note: e.target.value }, { quiet: true }), onblur: e => { open.noteEdit = false; if (!(e.relatedTarget && e.relatedTarget.tagName === 'BUTTON' && e.relatedTarget.closest('.row.open'))) setTimeout(render, 0); } });
      ta.value = t.note || '';
      extra = el('div', { class: 'items' }, ta, el('div', { class: 'note-hint', text: '**fett**  ·  - Aufzählung' }));
    }
  }
  if (f === 'liste') {
    const items = (t.items || []).map((it, i) => {
      const txt = el('input', { type: 'text', class: 'itext', 'data-k': 'item-' + i, 'aria-label': 'Punkt ' + (i + 1), enterkeyhint: 'done',
        oninput: e => { const v = e.target.value; change(t.id, { items: byId(t.id).items.map((x, j) => j === i ? { ...x, text: v } : x) }, { quiet: true }); },
        onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } },
        onblur: e => { if (!e.target.value.trim()) change(t.id, { items: byId(t.id).items.filter((x, j) => j !== i) }); } });
      txt.value = it.text;
      return el('div', { class: 'item' + (it.done ? ' done' : '') },
        el('button', { type: 'button', class: 'box', 'aria-label': it.done ? 'Wieder öffnen' : 'Erledigt', onclick: () => change(t.id, { items: t.items.map((x, j) => j === i ? { ...x, done: !x.done } : x) }) }, '✓'),
        txt,
        el('button', { type: 'button', class: 'idel', 'aria-label': 'Punkt löschen', title: 'Löschen', onclick: () => change(t.id, { items: t.items.filter((x, j) => j !== i) }) }, '×'));
    });
    const inp = el('input', { type: 'text', 'data-k': 'item', placeholder: '+ Punkt', 'aria-label': 'Neuer Punkt', enterkeyhint: 'done' });
    const form = el('form', { onsubmit: e => { e.preventDefault(); const v = inp.value.trim(); if (!v) return; change(t.id, { items: (t.items || []).concat([{ text: v, done: false }]) }); } }, inp);
    extra = el('div', { class: 'items' }, items, form);
  }
  const title = el('input', { type: 'text', 'data-k': 'title', 'aria-label': 'Text', oninput: e => { change(t.id, { title: e.target.value }, { quiet: true }); const s = document.querySelector('.row.open .rtitle'); if (s) s.textContent = e.target.value; } });
  title.value = t.title;
  const foot = el('div', { class: 'efoot' },
    el('button', { type: 'button', class: 'quiet', 'aria-label': 'Nach oben', onclick: () => move(t.id, -1) }, '↑'),
    el('button', { type: 'button', class: 'quiet', 'aria-label': 'Nach unten', onclick: () => move(t.id, 1) }, '↓'),
    el('span', { class: 'grow' }),
    open.confirm
      ? [el('span', { style: 'color:var(--muted)', text: 'Löschen?' }),
         el('button', { type: 'button', class: 'quiet danger', onclick: () => remove(t.id) }, 'Ja, löschen'),
         el('button', { type: 'button', class: 'quiet', onclick: () => { open.confirm = false; render(); } }, 'Behalten')]
      : el('button', { type: 'button', class: 'ghost', onclick: () => { open.confirm = true; render(); } }, 'Löschen'));
  return el('div', { class: 'edit' }, title, line, extra, foot);
}

function dayPicker(sel, onChange) {
  return el('div', { class: 'choices days', role: 'group', 'aria-label': 'Wochentage' }, DAY_ORDER.map(d => el('button', {
    type: 'button', 'aria-pressed': String(sel.includes(d)),
    onclick: () => { const n = sel.includes(d) ? sel.filter(x => x !== d) : sel.concat([d]); if (n.length) onChange(n); }
  }, WD[d])));
}

function rememberFocus() {
  const a = document.activeElement;
  if (!a || !a.closest || !a.closest('.row.open')) return null;
  return { k: a.getAttribute('data-k'), s: a.selectionStart, e: a.selectionEnd };
}
function restoreFocus(f) {
  if (!f || !f.k) return;
  const n = document.querySelector('.row.open [data-k="' + f.k + '"]');
  if (!n) return;
  n.focus({ preventScroll: true });
  try { n.setSelectionRange(f.s, f.e); } catch (e) { /* Datumsfeld */ }
}

/* ---------- Aktionen ---------- */
function toggleOpen(id) {
  if (dragJustEnded) return;
  open = { id: open.id === id ? null : id, field: null, confirm: false };
  render();
}
function toggleDone(id) {
  const t = byId(id);
  if (!t) return;
  const td = today();
  if (!t.done) {
    change(id, { done: true, doneAt: td }, { quiet: true });
    if (t.recur && t.due && !t.spawned) {
      // Die nächste Aufgabe entsteht als eigene Zeile
      const n = { ...t, id: uid(), done: false, doneAt: '', due: nextDue(t.due, t.recur, t.recurDays), items: (t.items || []).map(i => ({ ...i, done: false })), created: td, updatedAt: Date.now(), ord: t.ord, spawned: false };
      db.tasks.push(n);
      t.spawned = true; t.updatedAt = Date.now();
      save();
    }
  } else {
    change(id, { done: false, doneAt: '' }, { quiet: true });
  }
  render();
}
function allToday() {
  const td = today();
  live().filter(t => !t.done && t.due && t.due < td && (ui.role === 'all' || t.role === ui.role)).forEach(t => { t.due = td; t.updatedAt = Date.now(); });
  save(); scheduleSync(); render();
}
function remove(id) {
  const i = db.tasks.findIndex(t => t.id === id);
  if (i < 0) return;
  db.tasks[i] = { id, deleted: true, updatedAt: Date.now() }; // Grabstein, damit die Aufgabe nicht vom anderen Gerät zurückkommt
  open = { id: null, field: null, confirm: false };
  save(); scheduleSync(); render();
}
function siblings(id) {
  const td = today();
  const t = byId(id);
  const k = groupKey(t, td);
  return live().filter(x => visibleToday(x, td) && groupKey(x, td) === k && !x.done).sort((a, b) => a.ord - b.ord);
}
function move(id, dir) {
  const list = siblings(id);
  const i = list.findIndex(x => x.id === id), j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  reorder(id, list[j].id, dir > 0 ? 'after' : 'before');
}
function reorder(id, targetId, where) {
  const list = siblings(id).filter(x => x.id !== id);
  const ti = list.findIndex(x => x.id === targetId);
  if (ti < 0) return;
  const at = where === 'after' ? ti + 1 : ti;
  const prev = list[at - 1], next = list[at];
  let ord;
  if (prev && next) ord = (prev.ord + next.ord) / 2;
  else if (prev) ord = prev.ord + 1;
  else if (next) ord = next.ord - 1;
  else return;
  change(id, { ord });
}
function addTask(text) {
  const td = today();
  const day = $('#add-day').value;
  let due = td;
  if (day === 'morgen') due = addDays(td, 1);
  if (day === 'ohne') due = '';
  if (day === 'datum') due = $('#add-date').value || td;
  const sameDay = live().filter(t => (t.due || '') === due);
  const ord = sameDay.length ? Math.max(...sameDay.map(t => t.ord)) + 1 : 0;
  db.tasks.push({
    id: uid(), title: text, role: $('#add-role').value, prio: $('#add-prio').value, effort: $('#add-effort').value,
    due, recur: $('#add-recur').value, recurDays: $('#add-recur').value === 'tage' ? addRecurDays.slice() : [], note: '', items: [], done: false, doneAt: '', ord, created: td, updatedAt: Date.now()
  });
  ui.addRole = $('#add-role').value; saveUi();
  save(); scheduleSync(); render();
}

/* ---------- Erfassen ---------- */
let addRecurDays = [];
function renderAddDays() {
  const box = $('#add-days');
  const on = $('#add-recur').value === 'tage';
  box.hidden = !on;
  if (on) box.replaceChildren(dayPicker(addRecurDays, d => { addRecurDays = d; renderAddDays(); }));
}
function setupAdd() {
  const form = $('#add'), input = $('#add-text');
  $('#add-role').replaceChildren(...ROLES.map(r => el('option', { value: r.id, text: r.label })));
  $('#add-role').value = ui.addRole;
  $('#add-recur').replaceChildren(...Object.entries(RECUR).map(([v, l]) => el('option', { value: v, text: v ? l : 'nicht wiederholen' })));
  $('#add-recur').addEventListener('change', () => { if ($('#add-recur').value === 'tage' && !addRecurDays.length) addRecurDays = [new Date().getDay()]; renderAddDays(); });
  $('#add-day').addEventListener('change', e => {
    const isDate = e.target.value === 'datum';
    $('#add-date-l').hidden = !isDate;
    $('.add-opts').classList.toggle('has-date', isDate);
    if (isDate && !$('#add-date').value) $('#add-date').value = addDays(today(), 2);
  });
  input.addEventListener('focus', () => form.classList.add('open'));
  // Erfassen ist ausgeblendet; das Plus neben dem Titel blendet es ein und wieder aus
  const showAdd = on => {
    form.hidden = !on;
    $$('.add-toggle').forEach(b => b.setAttribute('aria-expanded', String(on)));
    if (on) input.focus(); else { form.classList.remove('open'); input.blur(); }
  };
  $$('.add-toggle').forEach(b => b.addEventListener('click', () => showAdd(form.hidden)));
  input.addEventListener('keydown', e => { if (e.key === 'Escape') showAdd(false); });
  // Ohne Knopf: Enter erfasst (das Datumsfeld würde das implizite Absenden sonst verhindern)
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
  form.addEventListener('submit', e => {
    e.preventDefault();
    const v = input.value.trim();
    if (!v) return;
    addTask(v);
    input.value = '';
    $('#add-recur').value = ''; renderAddDays();
    if (!desktop()) showAdd(false); // Am Handy klappt das Erfassen nach dem Anlegen zu; am PC bleibt es offen für die nächste
  });
  document.addEventListener('pointerdown', e => {
    if (!form.contains(e.target) && !e.target.closest('.add-toggle') && !desktop() && !form.hidden && !input.value.trim()) showAdd(false); // am Handy auch beim Tippen ausserhalb, wenn nichts eingegeben ist
  });
}
const desktop = () => matchMedia('(min-width: 980px)').matches;
matchMedia('(min-width: 980px)').addEventListener('change', () => render());

/* ---------- Ziehen: Handy kurz halten, PC mit der Maus ---------- */
let drag = null, dragJustEnded = false;
function setupDrag() {
  const list = $('#list');
  list.addEventListener('touchstart', e => {
    const r = e.target.closest('.row');
    if (!r || r.classList.contains('open') || r.classList.contains('done') || e.target.closest('.chk') || e.touches.length > 1) return;
    const t = e.touches[0];
    const pending = { row: r, x: t.clientX, y: t.clientY };
    pending.timer = setTimeout(() => { if (navigator.vibrate) navigator.vibrate(15); startDrag(r, pending.y); }, 400);
    drag = { pending };
  }, { passive: true });
  list.addEventListener('touchmove', e => {
    if (!drag) return;
    const t = e.touches[0];
    if (drag.pending && !drag.active) {
      if (Math.abs(t.clientY - drag.pending.y) > 8 || Math.abs(t.clientX - drag.pending.x) > 8) { clearTimeout(drag.pending.timer); drag = null; } // normales Wischen scrollt
      return;
    }
    if (drag.active) { e.preventDefault(); moveDrag(t.clientY); }
  }, { passive: false });
  const endTouch = () => { if (!drag) return; if (drag.pending) clearTimeout(drag.pending.timer); if (drag.active) endDrag(); else drag = null; };
  list.addEventListener('touchend', endTouch);
  list.addEventListener('touchcancel', endTouch);
  list.addEventListener('contextmenu', e => { if (drag && drag.active) e.preventDefault(); });

  list.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    const r = e.target.closest('.row');
    if (!r || r.classList.contains('open') || r.classList.contains('done') || e.target.closest('.chk')) return;
    drag = { mouse: { row: r, y: e.clientY, x: e.clientX } };
  });
  window.addEventListener('mousemove', e => {
    if (!drag || !drag.mouse) return;
    if (!drag.active) { if (Math.abs(e.clientY - drag.mouse.y) > 5 || Math.abs(e.clientX - drag.mouse.x) > 5) startDrag(drag.mouse.row, drag.mouse.y, drag.mouse.x); else return; }
    e.preventDefault();
    moveDrag(e.clientY, e.clientX);
  });
  window.addEventListener('mouseup', () => { if (drag && drag.active) endDrag(); else drag = null; });
}
function startDrag(row, y, x) {
  const mouse = drag && drag.mouse;
  drag = { active: true, row, startY: y, startX: x, id: row.dataset.id, mouse, target: null, where: null, col: null };
  row.classList.add('dragging');
}
function moveDrag(y, x) {
  const { row } = drag;
  const cols = $('#list').classList.contains('cols');
  row.style.transform = 'translate(' + (cols && x != null ? x - drag.startX : 0) + 'px,' + (y - drag.startY) + 'px)';
  // In zwei Spalten darf eine Aufgabe in die andere Spalte; sonst nur innerhalb ihrer Gruppe
  const peers = Array.from((cols ? $('#list') : row.parentElement).querySelectorAll('.row:not(.dragging):not(.done)'));
  drag.col = null;
  if (cols && x != null) for (const c of $$('#list .col')) { const b = c.getBoundingClientRect(); if (x >= b.left && x <= b.right) drag.col = c.dataset.col; }
  peers.forEach(p => p.classList.remove('drop-before', 'drop-after'));
  drag.target = null;
  for (const p of peers) {
    const b = p.getBoundingClientRect();
    if (y >= b.top && y <= b.bottom && (x == null || !cols || (x >= b.left && x <= b.right))) { drag.target = p.dataset.id; drag.where = y < b.top + b.height / 2 ? 'before' : 'after'; p.classList.add('drop-' + drag.where); break; }
  }
  const box = $('#list').getBoundingClientRect();
  if (y < box.top + 40) $('#list').scrollTop -= 8;
  if (y > box.bottom - 40) $('#list').scrollTop += 8;
}
function endDrag() {
  const { row, target, where, id, col } = drag;
  row.classList.remove('dragging');
  row.style.transform = '';
  drag = null;
  dragJustEnded = true;
  setTimeout(() => { dragJustEnded = false; }, 50);
  const t = byId(id), tt = target && byId(target);
  if (tt && tt.due !== t.due && groupKey(tt, today()) !== 'over') { change(id, { due: tt.due }, { quiet: true }); reorder(id, target, where); return; }
  if (target && !(tt && groupKey(tt, today()) === 'over' && groupKey(t, today()) !== 'over')) { reorder(id, target, where); return; }
  if (col && col !== t.due && !(col === today() && groupKey(t, today()) === 'over')) { const last = live().filter(x => x.due === col).reduce((m, x) => Math.max(m, x.ord), 0); change(id, { due: col, ord: last + 1 }); return; }
  render();
}

/* ---------- Neue Version: offene Fenster laden sie von selbst ---------- */
let lastCheck = 0;
async function checkUpdate() {
  if (location.protocol !== 'https:' && !window.TAPP_UPDATE_TEST) return;
  if (Date.now() - lastCheck < 60000) return; // höchstens einmal pro Minute
  lastCheck = Date.now();
  try {
    const html = await (await fetch('./?u=' + Date.now(), { cache: 'no-store' })).text();
    const m = html.match(/app\.js\?v=(\d+)/);
    if (!m || +m[1] <= APP_VERSION) return;
    if (open.id || (document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName))) return; // nicht mitten im Bearbeiten
    location.reload();
  } catch (e) { /* offline: später wieder */ }
}

/* ---------- Abgleich über die GitHub Contents API ---------- */
let syncCfg = load(KEY_SYNC, null);
let sha = null, syncTimer = null, syncing = false, again = false, status = { text: 'Nur auf diesem Gerät', bad: false };

function setStatus(text, bad) {
  status = { text, bad: !!bad };
  $$('.status').forEach(b => { b.textContent = text; b.classList.toggle('bad', !!bad); });
}
function scheduleSync() {
  if (!syncCfg) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(sync, SYNC_DELAY);
}
function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function b64decode(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
function apiUrl() {
  const base = (window.AUFGABEN_API || 'https://api.github.com');
  return base + '/repos/' + syncCfg.repo + '/contents/' + encodeURIComponent(syncCfg.path || 'tasks.json').replace(/%2F/g, '/');
}
function headers() {
  return { Authorization: 'Bearer ' + syncCfg.token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
}
class SyncError extends Error { constructor(msg, code) { super(msg); this.code = code; } }
async function pull() {
  let res;
  try { res = await fetch(apiUrl(), { headers: headers(), cache: 'no-store' }); }
  catch (e) { throw new SyncError('offline', 0); }
  if (res.status === 404) {
    // Datei noch nicht da – oder Repository falsch. Unterscheiden über das Repository selbst.
    const repo = await fetch(apiUrl().split('/contents/')[0], { headers: headers(), cache: 'no-store' }).catch(() => null);
    if (!repo || !repo.ok) throw new SyncError('Repository nicht gefunden', 404);
    return { data: { schema: 1, tasks: [] }, sha: null };
  }
  if (res.status === 401) throw new SyncError('Token abgelehnt', 401);
  if (res.status === 403) throw new SyncError('Kein Zugriff (403)', 403);
  if (!res.ok) throw new SyncError('GitHub antwortet ' + res.status, res.status);
  const j = await res.json();
  let data;
  try { data = JSON.parse(b64decode(j.content || '')); } catch (e) { throw new SyncError('Datei im Repository ist kein gültiges JSON', 0); }
  if (!data || !Array.isArray(data.tasks)) data = { schema: 1, tasks: [] };
  return { data, sha: j.sha };
}
function merge(a, b) {
  // Pro Aufgabe zusammenführen: die jüngere Fassung gewinnt. Grabsteine älter als 90 Tage fallen weg.
  const m = new Map();
  for (const t of a.concat(b)) {
    const cur = m.get(t.id);
    if (!cur || (t.updatedAt || 0) > (cur.updatedAt || 0)) m.set(t.id, t);
  }
  const limit = Date.now() - TOMBSTONE_DAYS * 864e5;
  return Array.from(m.values()).filter(t => !(t.deleted && t.updatedAt < limit));
}
const canon = tasks => JSON.stringify(tasks.slice().sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0)));
async function push(tasks, baseSha) {
  const body = { message: 'Aufgaben ' + new Date().toISOString(), content: b64encode(JSON.stringify({ schema: 1, app: APP_VERSION, tasks }, null, 1)) };
  if (baseSha) body.sha = baseSha;
  let res;
  try { res = await fetch(apiUrl(), { method: 'PUT', headers: Object.assign({ 'Content-Type': 'application/json' }, headers()), body: JSON.stringify(body) }); }
  catch (e) { throw new SyncError('offline', 0); }
  if (res.status === 409 || res.status === 422) return { conflict: true };
  if (res.status === 401) throw new SyncError('Token abgelehnt', 401);
  if (res.status === 403) throw new SyncError('Token darf nicht schreiben (403)', 403);
  if (res.status === 404) throw new SyncError('Repository nicht gefunden', 404);
  if (!res.ok) throw new SyncError('GitHub antwortet ' + res.status, res.status);
  const j = await res.json();
  return { sha: j.content && j.content.sha };
}
async function sync() {
  if (!syncCfg) { setStatus('Nur auf diesem Gerät'); return; }
  if (syncing) { again = true; return; }
  if (navigator.onLine === false) { setStatus('Offline'); return; }
  syncing = true;
  clearTimeout(syncTimer);
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const remote = await pull();
      const merged = merge(db.tasks, remote.data.tasks);
      const changedLocal = canon(merged) !== canon(db.tasks);
      db.tasks = merged;
      save();
      if (changedLocal) render();
      if (canon(merged) === canon(remote.data.tasks)) { sha = remote.sha; break; }
      const r = await push(merged, remote.sha);
      if (r.conflict) continue; // Konflikt: neu holen, mischen, noch einmal schreiben
      sha = r.sha;
      break;
    }
    setStatus('Abgeglichen ' + hhmm());
  } catch (e) {
    if (e.code === 0 && e.message === 'offline') setStatus('Offline');
    else setStatus('Abgleich misslang: ' + e.message, true);
  } finally {
    syncing = false;
    if (again) { again = false; scheduleSync(); }
  }
}

/* ---------- Einstellungen ---------- */
function setupSettings() {
  const dlg = $('#settings');
  const msg = $('#s-msg');
  $$('[data-open-settings]').forEach(b => b.addEventListener('click', () => {
    $('#s-repo').value = syncCfg ? syncCfg.repo : '';
    $('#s-path').value = syncCfg ? syncCfg.path : 'tasks.json';
    $('#s-token').value = syncCfg ? syncCfg.token : '';
    msg.textContent = status.text; msg.classList.toggle('bad', status.bad);
    markTheme();
    dlg.showModal();
  }));
  $$('[data-theme]').forEach(b => b.addEventListener('click', () => { ui.theme = b.dataset.theme; saveUi(); applyTheme(); markTheme(); }));
  $('#s-connect').addEventListener('click', async () => {
    const repo = $('#s-repo').value.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/$/, '');
    const token = $('#s-token').value.trim();
    const path = $('#s-path').value.trim() || 'tasks.json';
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { msg.textContent = 'Repository in der Form konto/repo-name eintragen.'; msg.classList.add('bad'); return; }
    if (!token) { msg.textContent = 'Token fehlt.'; msg.classList.add('bad'); return; }
    syncCfg = { repo, token, path };
    store(KEY_SYNC, syncCfg);
    msg.textContent = 'Verbinde …'; msg.classList.remove('bad');
    await sync();
    msg.textContent = status.text; msg.classList.toggle('bad', status.bad);
  });
  $('#s-disconnect').addEventListener('click', () => {
    syncCfg = null; localStorage.removeItem(KEY_SYNC);
    setStatus('Nur auf diesem Gerät');
    msg.textContent = 'Getrennt. Die Aufgaben bleiben auf diesem Gerät.'; msg.classList.remove('bad');
  });
}
function applyTheme() {
  document.body.classList.toggle('dark', ui.theme !== 'light');
  document.querySelector('meta[name=theme-color]').setAttribute('content', ui.theme === 'light' ? '#ffffff' : '#2e3133');
}
function markTheme() { $$('[data-theme]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.theme === (ui.theme === 'light' ? 'light' : 'dark')))); }

/* ---------- Start ---------- */
function start() {
  applyTheme();
  setupAdd();
  setupDrag();
  setupSettings();
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && open.id && !$('#settings').open) { open.id = null; render(); } });
  render();
  setStatus(syncCfg ? 'Verbinde …' : 'Nur auf diesem Gerät');
  sync();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { render(); sync(); checkUpdate(); } });
  window.addEventListener('focus', checkUpdate);
  window.addEventListener('online', sync);
  window.addEventListener('offline', () => { if (syncCfg) setStatus('Offline'); });
  setInterval(() => { if (document.visibilityState === 'visible') { sync(); checkUpdate(); } }, SYNC_EVERY);
  setTimeout(checkUpdate, 3000);
  let day = today();
  setInterval(() => { if (today() !== day) { day = today(); render(); } }, 60000);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
start();
