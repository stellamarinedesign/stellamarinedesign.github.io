// chart.js - the one small chart a card may carry (js/cards.js, `chart`).
//
// A CARD SENDS NUMBERS AND THIS DRAWS THEM: the same way for every app, in
// both themes, from the family's tokens (css/hub.css, .chart). Three kinds:
//   bars   a short run of counts       orders per day this week
//   line   a longer run of counts      jobs due, week by week
//   meter  one count against a whole   jobs done of this week's
//          (and how many of the rest are late, in amber, when it says)
//
// HOW IT IS DRAWN (the family's chart rules):
//   - one colour for the data (--chart); text never wears it. The one other is
//     a meter's late part, in the family's amber, beside the words "4 late"
//   - columns 24px wide at most, rounded at the top only, from one baseline
//   - a 2px line over a faint wash, its marked point a dot ringed in the
//     tile's own colour
//   - numbers written sparingly: the one marked `now` (else the last) beside
//     the chart's title, and the highest on its column. Any other is read by
//     pointing at it, tapping it, or stepping through with the arrow keys,
//     and a screen reader is given every value.
//   - nothing moves as it is drawn: the page is opened dozens of times a day
//
// Built from page elements and percentages rather than a measured drawing, so
// it fits any tile width without being drawn again.

import { el } from './ui.js';

const fmt = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 1 });
const num = (v) => fmt.format(v);
const said = (v, unit) => (unit ? `${num(v)} ${unit}` : num(v));

/** "<b>4</b> orders · Fri": the value first, then what it is. */
function figure(node, v, unit, label) {
  node.replaceChildren(el('b', {}, num(v)), unit ? ` ${unit}` : '', label ? el('span', { class: 'c-of' }, ` · ${label}`) : '');
}

/**
 * The chart, ready to place on a tile. `open()` is the tile's own door: a
 * mouse click on the chart opens the app, as anywhere else on the tile does,
 * while a tap on a touch screen reads the value under the finger instead.
 */
export function drawChart(c, { open = null } = {}) {
  const fig = el('span', { class: 'c-fig' });
  const head = el('figcaption', { class: 'c-head' }, el('span', { class: 'c-title' }, c.title), fig);
  const node = el('figure', { class: `chart c-${c.kind}` }, head);

  if (c.kind === 'meter') {
    const share = Math.min(1, c.value / c.total);
    // How many of the rest are late: amber, straight after the done part, never past the whole.
    const late = c.late ? Math.min(1 - share, c.late / c.total) : 0;
    const pc = (f) => ({ width: `${(f * 100).toFixed(2)}%` });
    fig.replaceChildren(el('b', {}, num(c.value)), ` of ${said(c.total, c.unit)}`,
      ...(c.late ? [' · ', el('span', { class: 'c-late' }, el('b', {}, num(c.late)), ' late')] : []));
    const track = el('div', {
      class: `c-track${late ? ' has-late' : ''}`, role: 'meter', 'aria-label': c.title || 'Progress',
      'aria-valuemin': '0', 'aria-valuemax': String(c.total), 'aria-valuenow': String(Math.min(c.value, c.total)),
      'aria-valuetext': `${num(c.value)} of ${said(c.total, c.unit)}${c.late ? `, ${num(c.late)} late` : ''}`,
    });
    // With a late part the track is three pieces, each its own colour, 2px of
    // the tile between them; a piece with nothing in it is left out.
    if (late) {
      const rest = 1 - share - late;
      track.append(...[
        share > 0 ? el('i', { class: 'c-fill', style: pc(share) }) : null,
        el('i', { class: 'c-fill c-late-fill', style: pc(late) }),
        rest > 0.0001 ? el('i', { class: 'c-rest', style: pc(rest) }) : null,
      ].filter(Boolean));
    } else track.append(el('i', { class: 'c-fill', style: pc(share) }));
    node.append(track);
    return node;
  }

  const list = c.kind === 'bars' ? c.bars : c.points;
  const n = list.length;
  const max = Math.max(...list.map((p) => p.value));
  const scale = (v) => (max > 0 ? v / max : 0);
  const marked = list.findIndex((p) => p.now);
  const home = marked >= 0 ? marked : n - 1;           // the value said beside the title
  const top = list.findIndex((p) => p.value === max && max > 0);

  const plot = el('div', {
    class: 'c-plot', role: 'img', tabindex: '0',
    'aria-label': `${c.title ? `${c.title}: ` : ''}${list.map((p) => `${p.label || ''} ${said(p.value, c.unit)}`.trim()).join(', ')}`,
  });
  let marks = [];
  let hover = null;

  if (c.kind === 'bars') {
    node.style.setProperty('--n', String(n));
    // A count of one beside a count of ninety still shows: never thinner than 3%. Nothing is drawn for none.
    const tall = (v) => (v > 0 ? Math.max(3, scale(v) * 100) : 0);
    marks = list.map((p, i) => el('div', { class: `c-col${p.now ? ' is-now' : ''}` },
      i === top || i === home ? el('span', { class: 'c-val' }, num(p.value)) : null,
      el('i', { class: 'c-bar', style: { height: `${tall(p.value).toFixed(2)}%` } })));
    plot.append(...marks);
  } else {
    // The line in a box of its own, 1000 wide and 100 high, stretched to the
    // tile: the stroke keeps its 2px however it is stretched.
    const x = (i) => (n === 1 ? 0 : (i / (n - 1)) * 1000);
    const y = (v) => 100 - scale(v) * 100;
    const pts = list.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(2)}`);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 1000 100');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('class', 'c-svg');
    svg.setAttribute('aria-hidden', 'true');
    const path = (cls, d) => {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('class', cls);
      p.setAttribute('d', d);
      p.setAttribute('vector-effect', 'non-scaling-stroke');
      return p;
    };
    svg.append(path('c-area', `M0,100 L${pts.join(' L')} L1000,100 Z`), path('c-path', `M${pts.join(' L')}`));
    const at = (i) => ({ left: `${(x(i) / 10).toFixed(2)}%`, top: `${y(list[i].value).toFixed(2)}%` });
    const cross = el('i', { class: 'c-cross', hidden: true });
    hover = el('i', { class: 'c-dot c-hover', hidden: true });
    plot.append(el('div', { class: 'c-in' }, svg, cross, el('i', { class: 'c-dot', style: at(home) }), hover));
    hover.cross = cross;
    hover.at = at;
  }

  // Under the chart: every label when there are few, else the first, the marked one and the last.
  const shown = (i) => n <= 7 || i === 0 || i === n - 1 || i === home;
  const axis = el('div', { class: 'c-axis' }, list.map((p, i) => el('span', {
    class: i === home && list[i].now ? 'is-now' : null,
    style: c.kind === 'line' ? { left: `${n === 1 ? 0 : (i / (n - 1)) * 100}%` } : null,
  }, shown(i) ? p.label : '')));
  node.append(plot, axis);

  // Reading one value: the figure beside the title says it, and its mark shows which.
  let on = null;
  const show = (i) => {
    on = i;
    figure(fig, list[i].value, c.unit, list[i].label);
    if (c.kind === 'bars') marks.forEach((m, j) => m.classList.toggle('is-on', j === i && i !== home));
    else {
      const away = i !== home;
      hover.hidden = !away;
      hover.cross.hidden = !away;
      if (away) {
        const p = hover.at(i);
        Object.assign(hover.style, p);
        hover.cross.style.left = p.left;
      }
    }
  };
  const rest = () => { on = null; show(home); on = null; };
  const indexAt = (clientX) => {
    const r = (c.kind === 'bars' ? plot : plot.firstChild).getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientX - r.left) / Math.max(1, r.width)));
    return c.kind === 'bars' ? Math.min(n - 1, Math.floor(f * n)) : Math.round(f * (n - 1));
  };

  let lastPointer = 'mouse';
  plot.addEventListener('pointermove', (e) => { lastPointer = e.pointerType; show(indexAt(e.clientX)); });
  plot.addEventListener('pointerdown', (e) => { lastPointer = e.pointerType; show(indexAt(e.clientX)); });
  plot.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') rest(); });
  plot.addEventListener('click', () => { if (lastPointer === 'mouse' && open) open(); });
  plot.addEventListener('blur', rest);
  plot.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, Home: -n, End: n }[e.key];
    if (step === undefined) { if (e.key === 'Enter' && open) open(); return; }
    e.preventDefault();
    show(Math.min(n - 1, Math.max(0, (on ?? home) + step)));
  });
  rest();
  return node;
}
