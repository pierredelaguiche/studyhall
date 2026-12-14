import { html, Icon, useState, useEffect, useLayoutEffect, useMemo, useRef } from '../lib.js';
import { plural, under } from './model.js';
import { stepLevels, fitLevels } from './trees.js';

const LAYOUTS = [['', 'Module default'], ['category', 'Type only'], ['week_only', 'Week only'], ['week_category', 'Week, then type'], ['category_week', 'Type, then week'],
  ['moodle', 'Moodle structure'], ['flat', 'Flat'], ['existing', 'Keep structure']];
const inside = (rel, base) => (rel === base ? '' : rel.slice(base.length + 1));
const dirOf = (rel) => rel.slice(0, Math.max(0, rel.lastIndexOf('/')));
const baseOf = (rel) => rel.slice(rel.lastIndexOf('/') + 1);
const YEAR = /^(y|yr|year)[\s_-]*0*\d{1,2}$/i;
let lastUndo = null, dragged = null;

function findNode(n, rel) { if (n.rel === rel) return n; for (const k of n.kids || []) if (k.type === 'dir' && (rel === k.rel || rel.startsWith(k.rel + '/'))) return findNode(k, rel); return null; }

function afterTree(T, base, plan, rows) {
  const names = new Map(plan.folders.filter((f) => !f.collision).map((f) => [f.from, baseOf(f.to)]));
  const remap = (rel) => { const out = [], orig = []; for (const p of rel.split('/')) { orig.push(p); out.push(names.get(orig.join('/')) || p); } return out.join('/'); };
  const byNow = new Map(rows.map((r) => [r.now, r])), files = [], dirs = new Set([base]);
  const mod = T && findNode(T.root, base);
  (function walk(n) {
    for (const k of n.kids || []) {
      if (k.type === 'dir') { dirs.add(k.rel); walk(k); }
      else if (k.status !== 'new' && k.status !== 'ignored' && k.status !== 'missing') files.push(k);
    }
  })(mod || { kids: [] });
  const root = { rel: base, name: baseOf(base), dirs: new Map(), files: [], state: '' };
  const dirNode = (rel) => {
    let cur = root;
    for (const part of inside(rel, base).split('/').filter(Boolean)) {
      const r = cur.rel + '/' + part;
      if (!cur.dirs.has(part)) cur.dirs.set(part, { rel: r, name: part, dirs: new Map(), files: [], state: '' });
      cur = cur.dirs.get(part);
    }
    return cur;
  };
  const was = new Map([...dirs].map((d) => [remap(d), d]));
  for (const f of files) {
    const row = byNow.get(f.rel), to = row && row.checked ? row.to : remap(f.rel);
    const state = !row ? 'same' : row.collision && !row.checked ? 'bad' : !row.placed && row.to === row.from ? 'open' : !row.checked ? 'off' : dirOf(row.to) !== dirOf(row.from) ? 'moved' : 'renamed';
    dirNode(dirOf(to)).files.push({ rel: to, name: baseOf(to), now: f.rel, row, state, size: f.size, cid: plan.course_id, base });
  }
  const kept = new Set([...rows.filter((r) => !r.checked).map((r) => dirOf(r.now))]);
  for (const d of dirs) if (d !== base && (!plan.empty.includes(d) || [...kept].some((k) => under(k, d)))) dirNode(remap(d));
  (function mark(n) {
    const old = was.get(n.rel);
    n.state = !old ? 'new' : old !== n.rel ? 'renamed' : '';
    n.now = old || '';
    n.dirs.forEach(mark);
  })(root);
  return root;
}

function PlanFile({ f, base, colour, edit, onCheck, onEdit, onEditing, menu }) {
  const r = f.row, tag = { moved: r && r.why, renamed: 'Renamed', bad: r && r.collision_reason, open: 'Not placed', off: 'Skipped' }[f.state];
  const title = (r ? `Now: ${inside(r.now, base) || r.now}` : inside(f.rel, base)) + '\nRight-click or drag onto a folder to change where it goes';
  const drag = (e) => { dragged = f; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', f.rel); };
  return html`<li class="file" role="treeitem">
    <div class=${`frow rf ostate-${f.state}` + (f.state === 'moved' || f.state === 'renamed' ? ` mv c${colour}` : '')} data-now=${f.now} data-to=${f.rel} title=${title}
      draggable="true" onDragStart=${drag} onDragEnd=${() => { dragged = null; }} onContextMenu=${(e) => menu(e, f)}>
      ${r ? html`<input type="checkbox" checked=${r.checked} disabled=${!r.placed && r.to === r.from} aria-label=${'Apply ' + r.name} onChange=${(e) => onCheck(r, e.target.checked)} />` : html`<span class="ocheck ph"></span>`}
      <span class="fic"><${Icon} name="file" /></span>
      ${edit === f.now ? html`<input class="opath" value=${inside(r ? r.to : f.rel, base)} aria-label=${'New path for ' + f.name}
          onKeyDown=${(e) => { if (e.key === 'Enter') onEdit(f, e.target.value); if (e.key === 'Escape') onEditing(null); }} onBlur=${(e) => onEdit(f, e.target.value)} />`
        : html`<span class="name">${f.name}</span>`}
      ${r && baseOf(r.to) !== r.name && f.state !== 'same' ? html`<s class="faint sm">${r.name}</s>` : null}
      ${tag ? html`<span class=${'otag k-' + (f.state === 'moved' ? r.kind : f.state)}>${tag}</span>` : null}
      <button class="ghost icon oedit" title="Type another path" aria-label=${'Edit path of ' + f.name} onClick=${() => onEditing(f.now)}><${Icon} name="edit" /></button>
    </div>
  </li>`;
}

const hits = (n, q) => !q || n.name.toLowerCase().includes(q) || n.files.some((f) => f.name.toLowerCase().includes(q)) || [...n.dirs.values()].some((d) => hits(d, q));

function PlanDir({ n, base, closed, toggle, colours, rp, isRoot, q }) {
  const over = (e) => { if (!dragged || !under(n.rel, dragged.base)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; e.currentTarget.classList.add('odrop'); };
  const leave = (e) => e.currentTarget.classList.remove('odrop');
  const drop = (e) => { e.preventDefault(); leave(e); const f = dragged; dragged = null; if (f) rp.retarget(f, n.rel + '/' + f.name); };
  if (!hits(n, q)) return null;
  const on = !!q || !closed.has(n.rel);
  const dirs = [...n.dirs.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const files = n.files.filter((f) => !q || f.name.toLowerCase().includes(q) || n.name.toLowerCase().includes(q)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const changed = (function count(x) { return x.files.filter((f) => f.state === 'moved' || f.state === 'renamed').length + [...x.dirs.values()].reduce((s, d) => s + count(d), 0); })(n);
  return html`<li class=${'dir' + (on ? ' open' : '')} role="treeitem" aria-expanded=${String(on)} data-open=${n.rel}>
    <div class=${'frow dir' + (isRoot ? ' rootrow' : '') + (n.state === 'renamed' ? ` mv c${colours.get(n.rel) || 0}` : '')} data-to=${n.rel} data-now=${n.state === 'renamed' ? n.now : undefined}
      onDragOver=${over} onDragEnter=${over} onDragLeave=${leave} onDrop=${drop}>
      <span class="chev" onClick=${() => toggle(n.rel)}><${Icon} name="chev" /></span>
      <span class="fic"><${Icon} name="folder" /></span><span class="name">${n.name}</span>
      ${n.state === 'new' ? html`<span class="otag k-new">new</span>` : n.state === 'renamed' ? html`<span class="otag k-renamed">renamed</span><s class="faint sm">${baseOf(n.now)}</s>` : null}
      <span class="fmeta">${changed && !on ? plural(changed, 'change') : ''}</span>
    </div>
    <ul role="group">${dirs.map((d) => html`<${PlanDir} key=${d.rel} n=${d} base=${base} closed=${closed} toggle=${toggle} colours=${colours} rp=${rp} q=${q} />`)}
      ${files.map((f) => html`<${PlanFile} key=${f.now} f=${f} base=${base} colour=${colours.get(dirOf(f.rel)) || 0} ...${rp} />`)}</ul>
  </li>`;
}

function seen(el) { while (el && el.offsetParent === null) { const li = el.closest('li'), up = li && li.parentElement.closest('li.dir'); el = up ? up.firstElementChild : null; } return el; }

function OrgArrows({ host, left, right, ver }) {
  const [geo, setGeo] = useState({ w: 0, h: 0, lines: [] }), hover = useRef(null), raf = useRef(0);
  const measure = () => {
    const h = host.current, lb = left.current, rb = right.current; if (!h || !lb || !rb) return;
    const hb = h.getBoundingClientRect(), L = lb.getBoundingClientRect(), R = rb.getBoundingClientRect();
    if (L.right > R.left + 1) return setGeo({ w: 0, h: 0, lines: [] });
    const rowsL = new Map(); lb.querySelectorAll('.frow[data-sel]').forEach((r) => rowsL.set(r.dataset.sel.slice(2), r));
    const leftRow = (rel) => { for (let r = rel; r; r = dirOf(r)) { const el = rowsL.get(r); if (el && el.offsetParent !== null) return el; } return null; };
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v)), lines = new Map(), hv = hover.current;
    rb.querySelectorAll('.frow.mv').forEach((t) => {
      const a = leftRow(t.dataset.now), b = seen(t); if (!a || !b) return;
      const id = (a.dataset.sel || '') + '\n' + (b.dataset.to || ''); if (lines.has(id)) return;
      const ar = a.getBoundingClientRect(), ic = b.querySelector('.fic') || b, br = ic.getBoundingClientRect();
      const ya = ar.top + ar.height / 2, yb = br.top + br.height / 2, off = ya < L.top || ya > L.bottom || yb < R.top || yb > R.bottom;
      const x1 = L.right - hb.left + 1, y1 = clamp(ya, L.top + 8, L.bottom - 8) - hb.top, x2 = Math.max(br.left - 6, R.left + 6) - hb.left, y2 = clamp(yb, R.top + 8, R.bottom - 8) - hb.top;
      const on = !!hv && (under(t.dataset.now, hv) || t.dataset.to === hv);
      const cls = 'ar ' + ([...t.classList].find((c) => /^c\d$/.test(c)) || 'c0') + (t.classList.contains('dir') ? ' mine' : '') + (on ? ' on' : '') + (off ? ' off' : '');
      lines.set(id, { id, x1, y1, x2, y2, k: Math.max(28, (x2 - x1) * 0.5), cls });
    });
    setGeo({ w: hb.width, h: hb.height, lines: [...lines.values()] });
  };
  const queue = () => { if (!raf.current) raf.current = requestAnimationFrame(() => { raf.current = 0; measure(); }); };
  useLayoutEffect(measure, [ver]);
  useEffect(() => {
    const h = host.current, lb = left.current, rb = right.current; if (!h || !lb || !rb) return;
    const ro = window.ResizeObserver ? new ResizeObserver(queue) : null; if (ro) [h, lb, rb].forEach((x) => ro.observe(x));
    const mo = new MutationObserver(queue); mo.observe(lb, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    const over = (e) => { const r = e.target.closest && e.target.closest('.frow'); const k = !r ? null : r.dataset.now || (r.dataset.sel ? r.dataset.sel.slice(2) : null) || r.dataset.to || null; if (k !== hover.current) { hover.current = k; queue(); } };
    const out = () => { if (hover.current) { hover.current = null; queue(); } };
    [lb, rb].forEach((b) => { b.addEventListener('scroll', queue, { passive: true }); b.addEventListener('mouseover', over); b.addEventListener('mouseleave', out); });
    addEventListener('resize', queue); const t = setTimeout(queue, 650);
    return () => { clearTimeout(t); if (ro) ro.disconnect(); mo.disconnect(); [lb, rb].forEach((b) => { b.removeEventListener('scroll', queue); b.removeEventListener('mouseover', over); b.removeEventListener('mouseleave', out); }); removeEventListener('resize', queue); if (raf.current) cancelAnimationFrame(raf.current); raf.current = 0; };
  }, [ver]);
  return html`<svg class="arrows oarrows" aria-hidden="true" viewBox=${`0 0 ${geo.w} ${geo.h}`} width=${geo.w || undefined} height=${geo.h || undefined}>
    ${geo.lines.map((l) => html`<g key=${l.id} class=${l.cls}>
      <path class="ln" d=${`M${l.x1} ${l.y1} C${l.x1 + l.k} ${l.y1} ${l.x2 - l.k} ${l.y2} ${l.x2 - 6} ${l.y2}`} />
      <circle class="tail" cx=${l.x1} cy=${l.y1} r="2.5" />
      <path class="head" d=${`M${l.x2 - 8} ${l.y2 - 4.5} L${l.x2} ${l.y2} L${l.x2 - 8} ${l.y2 + 4.5} Z`} />
    </g>`)}
  </svg>`;
}

function YearRow({ r, y, colours, onYear }) {
  const moving = r.checked && r.to !== r.from, bad = r.collision && !r.checked, at = dirOf(moving ? r.to : r.from);
  const tip = [r.course, 'Now: ' + r.from, bad ? r.collision_reason : r.why].filter(Boolean).join('\n');
  return html`<li class="file" role="treeitem">
    <div class=${'frow rf ymod ostate-' + (bad ? 'bad' : moving ? 'moved' : 'same') + (moving ? ` mv c${colours.get(at) || 0}` : '')} data-now=${moving ? r.from : undefined} data-to=${moving ? r.to : r.from} title=${tip}>
      <span class="fic"><${Icon} name="folder" /></span><span class="name">${r.name}</span>
      ${bad ? html`<span class="otag k-bad">Conflict</span>` : !moving ? html`<span class="faint sm ywhy">${r.why}</span>` : null}
      <select class="oyear" aria-label=${'Year folder for ' + r.name} onChange=${(e) => onYear(r, e.target.value)}>
        <option value="" selected=${!moving}>${dirOf(r.from) ? 'Stay in ' + dirOf(r.from) : 'Stay'}</option>
        ${Object.values(y.years).filter((n) => n !== dirOf(r.from)).map((n) => html`<option value=${n} selected=${moving && at === n}>${'→ ' + n}</option>`)}</select>
    </div></li>`;
}

function YearPane({ y, rows, colours, onYear }) {
  const groups = new Map();
  for (const n of y.existing) groups.set(n, []);
  for (const r of rows) { const d = dirOf(r.checked ? r.to : r.from); if (!groups.has(d)) groups.set(d, []); groups.get(d).push(r); }
  const loose = groups.get('') || [];
  const names = [...groups.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const item = (r) => html`<${YearRow} key=${r.course_id} r=${r} y=${y} colours=${colours} onYear=${onYear} />`;
  return html`<ul class="tree otree ytree" role="tree" aria-label="Module folders after the plan">
    ${names.map((d) => { const fresh = !y.existing.includes(d); return html`<li class="dir open" role="treeitem" aria-expanded="true" key=${d}>
      <div class=${'frow dir yrow' + (fresh ? ` mv c${colours.get(d) || 0}` : '')} data-to=${d}><span class="fic"><${Icon} name="folder" /></span><span class="name">${d}</span>
        ${fresh ? html`<span class="otag k-new">new</span>` : null}<span class="fmeta">${plural(groups.get(d).length, 'module')}</span></div>
      <ul role="group">${groups.get(d).map(item)}</ul></li>`; })}
    ${loose.length ? html`<li class="dir open" role="treeitem" aria-expanded="true"><div class="frow dir yrow"><span class="fic"><${Icon} name="folder" /></span><span class="name">Study folder</span><span class="fmeta">${plural(loose.length, 'module')}</span></div>
      <ul role="group">${loose.map(item)}</ul></li>` : null}</ul>`;
}

const changes = (plans, rows) => rows.filter((r) => r.checked && r.to !== r.from).length + plans.reduce((s, p) => s + p.folders.filter((f) => !f.collision).length, 0);

export function useOrganize({ T, reveal, reload, active }) {
  const [opts, setOptsS] = useState({ layout: '', names: true });
  const [plan, setPlan] = useState(null), [rows, setRows] = useState([]), [busy, setBusy] = useState(''), [edit, setEdit] = useState(null), [undo, setUndo] = useState(lastUndo);
  const [closed, setClosed] = useState(() => new Set()), [q, setQ] = useState(''), [years, setYears] = useState(null), [yrows, setYrows] = useState([]), [kind, setKind] = useState('tidy');
  const run = (label, fn) => async (...a) => { setBusy(label); try { await fn(...a); } catch (e) { toast(e.message, { err: true }); } finally { setBusy(''); } };
  const make = run('plan', async (paths, o = opts, k = 'tidy') => {
    const p = await api('/api/organize/plan', { paths, options: o });
    p.paths = paths; setYears(null); setYrows([]); setKind(k); setPlan(p); setEdit(null); setClosed(new Set());
    setRows(p.plans.flatMap((x) => x.moves.map((r) => ({ ...r, cid: x.course_id, base: x.folder, orig: { to: r.to, why: r.why, kind: r.kind, placed: r.placed, checked: r.checked } }))));
    if (p.outside.length) toast(`${plural(p.outside.length, 'selected item')} not in a module folder: left out`, { err: true });
    reveal(p.plans.flatMap((x) => x.moves.map((r) => r.now)));
  });
  const setOpts = (o) => { setOptsS(o); if (plan) make(plan.paths, o, kind); };
  const byType = (year) => make([year], { ...opts, layout: 'category' }, 'type');
  const discard = () => { setPlan(null); setRows([]); setEdit(null); setYears(null); setYrows([]); };
  const sortYears = run('years', async (which) => {
    const y = await api('/api/organize/years', { options: which ? { which } : {} });
    discard(); setKind('years'); setYears(y); setYrows(y.moves);
    reveal(y.moves.filter((r) => r.checked).map((r) => r.from));
  });
  const onYear = (r, name) => {
    const to = name ? name + '/' + r.name : r.from;
    if (name && yrows.some((x) => x.course_id !== r.course_id && x.checked && x.to.toLowerCase() === to.toLowerCase())) return toast('Another module already goes there', { err: true });
    setYrows((rs) => rs.map((x) => (x.course_id === r.course_id ? { ...x, to, checked: !!name && to !== r.from, collision: false, why: name ? 'Your choice' : x.why } : x)));
  };
  const set = (r, patch) => setRows((rs) => rs.map((x) => (x.from === r.from ? { ...x, ...patch } : x)));
  const onCheck = (r, on) => set(r, { checked: on });
  const rowOf = (f) => f.row || { from: f.rel, now: f.now, to: f.rel, name: f.name, kind: 'edit', why: '', placed: true, checked: false, collision: false, cid: f.cid, base: f.base, extra: true };
  const retarget = (f, to) => {
    const r = rowOf(f);
    if (!under(to, r.base) || to === r.base) return toast('Files stay inside their module folder', { err: true });
    if (to === r.to && r.checked) return;
    if (rows.some((x) => x.from !== r.from && x.checked && x.to.toLowerCase() === to.toLowerCase())) return toast('Another file already goes there', { err: true });
    if (r.extra && to === r.from) return setRows((rs) => rs.filter((x) => x.from !== r.from));
    const patch = { to, why: 'Your choice', kind: 'edit', placed: true, checked: true, collision: false };
    setRows((rs) => (rs.some((x) => x.from === r.from) ? rs.map((x) => (x.from === r.from ? { ...x, ...patch } : x)) : [...rs, { ...r, ...patch }]));
  };
  const onEdit = (f, v) => { setEdit(null); const clean = String(v || '').trim().replace(/^\/+|\/+$/g, ''); if (clean) retarget(f, f.base + '/' + clean); };
  const pick = async (f) => {
    const r = rowOf(f), dir = await App.Files.pickFolder({ title: `Where should ${f.name} go?`, text: 'Only the plan changes; nothing moves until you apply.', ok: 'Use this folder', start: dirOf(r.to) });
    if (dir !== null) retarget(f, (dir ? dir + '/' : '') + baseOf(r.to));
  };
  const menu = (e, f) => {
    e.preventDefault(); const r = f.row;
    App.Files.menu(e, [
      { label: 'Change destination…', on: true, fn: () => pick(f) },
      { label: 'Type a path…', on: true, fn: () => setEdit(f.now) },
      { label: 'Keep where it is', sep: true, on: !!r && (r.checked || !!r.extra), fn: () => (r.extra ? setRows((rs) => rs.filter((x) => x.from !== r.from)) : set(r, { checked: false })) },
      { label: 'Back to the plan', on: !!r && !!r.orig && (r.to !== r.orig.to || r.checked !== r.orig.checked), fn: () => set(r, { ...r.orig, collision: !!r.collision_reason && !r.orig.checked }) },
    ]);
  };
  const plans = plan ? plan.plans : [];
  const open = rows.filter((r) => !r.placed);
  const ask = run('ask', async () => {
    if (!(await confirmSend(plan.model))) return;
    let n = 0, who = '';
    for (const p of plans) {
      const mine = open.filter((r) => r.cid === p.course_id); if (!mine.length) continue;
      const res = await api('/api/organize/suggest', { course_id: p.course_id, scope: p.scope, options: opts, paths: mine.map((r) => r.from) }, { 'X-Page': 'files' });
      const got = res.paths || {}; n += Object.keys(got).length; who = res.target.model;
      setRows((rs) => rs.map((x) => (got[x.from] ? { ...x, to: got[x.from], why: 'Suggested', kind: 'ai', placed: true, checked: true } : x)));
    }
    toast(n ? `${plural(n, 'suggestion')} from ${who}` : 'The model left them as they are');
  });
  const ytotal = yrows.filter((r) => r.checked && r.to !== r.from).length;
  const total = years ? ytotal : changes(plans, rows);
  const applyYears = async () => {
    const res = await api('/api/organize/years/apply', { moves: yrows.map((r) => ({ course_id: r.course_id, from: r.from, to: r.to, checked: r.checked })) });
    lastUndo = { moved: res.moved, created: res.created }; setUndo(lastUndo); discard();
    toast(`Sorted ${plural(res.moved.length, 'module')} into year folders`);
    await reload();
  };
  const apply = run('apply', async () => {
    if (years) return applyYears();
    const body = plans.map((p) => ({ course_id: p.course_id, scope: p.scope, options: opts, folders: p.folders.filter((f) => !f.collision).map((f) => ({ from: f.from, to: f.to })),
      moves: rows.filter((r) => r.cid === p.course_id).map((r) => ({ from: r.from, to: r.to, checked: r.checked })), empty: p.empty }));
    const res = await api('/api/organize/apply', { plans: body });
    lastUndo = { moved: res.moved, created: res.created }; setUndo(lastUndo); discard();
    toast(`Organized: ${plural(res.moved.length, 'change')}${res.removed.length ? `, ${plural(res.removed.length, 'empty folder')} removed` : ''}`);
    await reload();
  });
  const undoIt = run('undo', async () => {
    const res = await api('/api/fs/undo', { moved: undo.moved, created: undo.created });
    lastUndo = null; setUndo(null); discard();
    toast(res.skipped.length ? `Undo restored ${res.restored.length}; ${res.skipped.length} could not be restored` : 'Organize undone', res.skipped.length ? { err: true } : {});
    await reload();
  });
  const trees = useMemo(() => (T ? plans.map((p) => afterTree(T, p.folder, p, rows.filter((r) => r.cid === p.course_id))) : []), [plan, rows, T]);
  const colours = useMemo(() => {
    if (years) return new Map([...new Set(yrows.map((r) => dirOf(r.to)).filter(Boolean))].sort().map((d, i) => [d, i % 8]));
    const ds = [...new Set([...rows.filter((r) => r.checked && r.to !== r.from).map((r) => dirOf(r.to)), ...plans.flatMap((p) => p.folders.filter((f) => !f.collision).map((f) => f.to))])].sort();
    return new Map(ds.map((d, i) => [d, i % 8]));
  }, [rows, plan, years, yrows]);
  const toggle = (rel) => setClosed((s) => { const n = new Set(s); if (n.has(rel)) n.delete(rel); else n.add(rel); return n; });
  const step = (ch) => { if (ch) setClosed((s) => { const n = new Set(s); ch.open.forEach((i) => n.delete(i)); ch.shut.forEach((i) => n.add(i)); return n; }); };
  return { kind, byType, years, yrows, sortYears, onYear, opts, setOpts, plan, plans, rows, busy, edit, setEdit, retarget, menu, undo, closed, setClosed, toggle, step, q, setQ, make, discard, onCheck, onEdit, open, ask, total, apply, undoIt, trees, colours, active };
}

export function OrganizeTools({ o }) {
  const { plan, years, busy, undo, discard, total, apply, undoIt } = o;
  return html`
    ${undo ? html`<button disabled=${!!busy} onClick=${undoIt}>Undo last organize</button>` : null}
    ${plan || years ? html`
      <button disabled=${!!busy} title="Back to the list of tidy-ups" onClick=${discard}>Discard plan</button>
      <button class="primary" id="oapply" disabled=${!!busy || !total} onClick=${apply}>${busy === 'apply' ? 'Applying…' : `Apply ${plural(total, 'change')}`}</button>` : null}`;
}

function TidyOptions({ o, layout = true }) {
  const { opts, setOpts, busy } = o;
  return html`
    ${layout ? html`<label class="oopt"><span>Layout</span><select aria-label="Layout for this plan" title="Folder layout for this plan only; the default comes from Settings › Organization" disabled=${!!busy} onChange=${(e) => setOpts({ ...opts, layout: e.target.value })}>
      ${LAYOUTS.map(([k, l]) => html`<option value=${k} selected=${opts.layout === k}>${l}</option>`)}</select></label>` : null}
    <label class="oopt"><span>Names</span><select aria-label="Names" title="Apply the folder and file name styles from Settings › Organization" disabled=${!!busy} onChange=${(e) => setOpts({ ...opts, names: e.target.value === '1' })}>
      <option value="1" selected=${opts.names}>Apply styles</option><option value="0" selected=${!opts.names}>Keep</option></select></label>`;
}

function WhichOption({ o, value, onPick }) {
  return html`<label class="oopt"><span>Modules</span><select aria-label="Which modules" title="Which module folders go into year folders; the default is in Settings" disabled=${!!o.busy} onChange=${(e) => onPick(e.target.value)}>
    <option value="ended" selected=${value === 'ended'}>Ended</option><option value="all" selected=${value === 'all'}>All</option></select></label>`;
}

function Task({ icon, title, text, children, id }) {
  return html`<li class="otask" id=${id}><span class="oticon"><${Icon} name=${icon} /></span><div class="otbody"><h3>${title}</h3><p>${text}</p><div class="otrow">${children}</div></div></li>`;
}

function Tasks({ o, sel, focusRel, T }) {
  const { busy, make, sortYears, byType } = o;
  const scope = sel.length ? sel : focusRel ? [focusRel] : [];
  const what = sel.length ? `Plan selected (${sel.length})` : focusRel ? 'Plan ' + baseOf(focusRel) : '';
  const yearDirs = ((T && T.root.kids) || []).filter((k) => k.type === 'dir' && YEAR.test(k.name)).map((k) => k.rel).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const shown = focusRel ? yearDirs.filter((d) => under(focusRel, d) || under(d, focusRel)) : yearDirs;
  return html`<ul class="otasks" aria-label="Tidy-ups">
    <${Task} id="ot-tidy" icon="files" title="Tidy inside modules" text="Sort the files in each module folder into week or type folders.">
      <${TidyOptions} o=${o} />
      <span class="otact">${focusRel ? null : html`<button class=${what ? '' : 'primary'} disabled=${!!busy} title="Plan every module folder" onClick=${() => make([])}>${busy === 'plan' && !what ? 'Planning…' : 'Plan all modules'}</button>`}
      ${what ? html`<button class="primary" id="oplan" disabled=${!!busy} title=${scope.join('\n')} onClick=${() => make(scope)}>${busy === 'plan' ? 'Planning…' : what}</button>` : null}</span>
    <//>
    ${focusRel ? null : html`<${Task} id="ot-years" icon="history" title="Sort modules into years" text="Move module folders into Y1, Y2… to archive them. Moodle keeps matching them.">
      <span class="otact"><button id="oyears" disabled=${!!busy} onClick=${() => sortYears('')}>${busy === 'years' ? 'Planning…' : 'Plan years'}</button></span>
    <//>`}
    <${Task} id="ot-type" icon="columns" title="Divide a year by type" text="Give every module in a year its Lectures, Workshops… folders.">
      ${shown.length ? shown.map((d) => html`<button class="ychip" disabled=${!!busy} title=${'Plan every module in ' + d + ' with the Type only layout'} onClick=${() => byType(d)}>${'Plan ' + d + ' by type'}</button>`)
        : html`<span class="faint sm">No year folders yet: sort modules into years first.</span>`}
    <//>
  </ul>`;
}

const TITLES = { tidy: 'Tidy inside modules', type: 'Divide by type', years: 'Sort modules into years' };

export function organizeHint(o, focusRel) {
  const { plan, plans, rows, open, total, years, yrows } = o;
  if (years) {
    const bad = yrows.filter((r) => r.collision && !r.checked).length, made = new Set(yrows.filter((r) => r.checked && r.to !== r.from).map((r) => dirOf(r.to)).filter((d) => !years.existing.includes(d))).size;
    return total ? [plural(total, 'module folder') + ' to move', made ? plural(made, 'year folder') + ' created' : '', bad ? plural(bad, 'conflict') : '', 'Moodle keeps matching them', 'one Undo reverses it all'].filter(Boolean).join(' · ')
      : 'Nothing to move: modules are in year folders, not ended, or their year is unknown.';
  }
  if (!plan) return `Pick a tidy-up on the right${focusRel ? ' for this folder' : ''}. Nothing moves until you apply.`;
  if (!plans.length) return 'Already organized: every file fits the layout and name styles.';
  const folders = plans.reduce((s, p) => s + p.folders.filter((f) => !f.collision).length, 0), empty = plans.reduce((s, p) => s + p.empty.length, 0);
  const conflicts = plans.reduce((s, p) => s + p.conflicts, 0), files = rows.filter((r) => r.checked && r.to !== r.from).length;
  return [plural(plans.length, 'module'), plural(files, 'file') + ' to move or rename', folders ? plural(folders, 'folder') + ' renamed' : '',
    empty ? plural(empty, 'emptied folder') + ' removed' : '', open.length ? `${open.length} not placed` : '', conflicts ? plural(conflicts, 'conflict') : '', total ? 'one Undo reverses it all' : ''].filter(Boolean).join(' · ');
}

export function OrganizePane({ o, host, left, focusRel, sel = [], T = null }) {
  const { plan, plans, busy, edit, setEdit, closed, setClosed, toggle, step, q, setQ, onCheck, onEdit, open, ask, trees, colours, active, years, yrows, onYear, kind, sortYears } = o;
  const body = useRef(null);
  useLayoutEffect(() => { if (plans.length) { const ch = fitLevels(body.current); if (ch) setClosed(new Set(ch.shut)); } }, [plan]);
  useEffect(() => { if (edit) { const el = document.querySelector('.pane.plan .opath'); if (el) { el.focus(); el.select(); } } }, [edit]);
  const rp = { edit, onCheck, onEdit, onEditing: setEdit, menu: o.menu, retarget: o.retarget };
  const ver = useMemo(() => ({}), [trees, closed, active, edit, q, yrows]);
  const ghost = (d, label, title) => html`<button class="ghost" title=${title} disabled=${!trees.length} onClick=${() => step(stepLevels(body.current, d))}>${label}</button>`;
  const title = years ? TITLES.years : plan ? (kind === 'type' ? 'Divide ' + (plan.paths[0] || '') + ' by type' : TITLES.tidy) : 'Organize';
  return html`<section class="pane plan" inert=${!active} aria-label="Organize">
    <header><h2>${title}</h2><div class="ptools">
      ${plan && open.length ? html`<button class="ai-ask" disabled=${!!busy || !plan.model || !!plan.model.error} title=${'Sends the names of the unplaced files, not their content, to ' + modelLine(plan.model)} onClick=${ask}>${busy === 'ask' ? 'Asking…' : `Ask ${plan.model && !plan.model.error ? plan.model.model : 'a model'} (${open.length})`}</button>` : null}
      ${plan ? html`${ghost(1, 'Expand', 'Open one more level')}${ghost(-1, 'Collapse', 'Close the deepest open level')}
      <div class="search sm"><${Icon} name="search" /><input type="search" placeholder="Filter" value=${q} aria-label="Filter the plan" onInput=${(e) => setQ(e.target.value.trim().toLowerCase())} /></div>` : null}
    </div></header>
    ${plan ? html`<div class="obar"><${TidyOptions} o=${o} layout=${kind !== 'type'} /></div>` : years ? html`<div class="obar"><${WhichOption} o=${o} value=${years.which} onPick=${sortYears} /></div>` : null}
    <div class="pbody obody" ref=${body}>
      ${years ? (yrows.length ? html`<${YearPane} y=${years} rows=${yrows} colours=${colours} onYear=${onYear} />` : html`<div class="empty"><b>No followed modules.</b></div>`)
        : !plan ? html`<${Tasks} o=${o} sel=${sel} focusRel=${focusRel} T=${T} />`
        : !plans.length ? html`<div class="empty"><b>Already organized.</b>${plan.tidy ? plural(plan.tidy, 'module') + ' checked.' : ''}</div>`
        : html`<ul class="tree otree" role="tree" aria-label="Folders after the plan">${trees.map((t, i) => html`<${PlanDir} key=${t.rel} n=${t} base=${plans[i].folder} closed=${closed} toggle=${toggle} colours=${colours} rp=${rp} isRoot=${true} q=${q} />`)}</ul>`}
    </div>
  </section>
  ${active && (plans.length || years) ? html`<${OrgArrows} host=${host} left=${left} right=${body} ver=${ver} />` : null}`;
}
