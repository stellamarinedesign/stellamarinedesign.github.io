// cards.js - the overview: each app's own card, one at a time.
//
// THE HUB KNOWS NOTHING ABOUT ANOTHER APP'S DATA. An app that wants a place on
// the front page publishes a small module in its OWN repo and names it in the
// registry (`card`). The hub signs in to that app's project as the person
// looking, hands the module a read handle, and draws what it returns:
//
//   export async function card({ db, fs, email, role }) {
//     return {
//       title: 'Orders waiting',          // the label over the lines
//       count: 3,                         // optional: a number that needs attention
//       items: [{ title, sub, when, href, late }],   // up to three are shown
//       href: '/material-ordering/manager.html',     // optional: where the label goes
//       empty: 'No orders waiting.',      // optional: said when items is empty
//       cleared: true,                    // optional: nothing waiting is GOOD NEWS: the
//                                         //   empty words under a green tick (27 Nov)
//       actions: [{ label, href, panel }],  // optional: up to two buttons (30 Nov)
//       chart: { kind, ... },             // optional: one small chart (30 Nov)
//     };
//   }
//
// A LINE may open in the panel too (`panel: true` beside its `href`): an order
// opened at its email step, emailed, and the panel gone again.
//
// BUTTONS (`actions`) are shortcuts into the app, never the job itself:
//   { label: 'Import', href: '/Production-Scheduling/?do=import', panel: true }
// `label` says what happens (24 characters at most). `href` is a page of the
// app, opened at the job. `panel: true` opens it in a panel over the front
// page (js/panel.js): the app's page, whole, for that one job. When the app
// says it is done (Hub.done() in core/v1/hub.js), or the person closes it,
// the panel goes and this card is read again. Without `panel` the button
// simply opens the page.
//
// A CHART (`chart`) is numbers, never a picture: the hub draws it (js/chart.js),
// the same way for every app, in both themes. Three kinds:
//   { kind: 'bars',  title: 'Orders this week', unit: 'orders',
//     bars: [{ label: 'Mon', value: 3 }, ... { label: 'Fri', value: 1, now: true }] }   2 to 14 bars
//   { kind: 'line',  title: 'Jobs due by week', unit: 'jobs',
//     points: [{ label: '7 Dec', value: 12 }, ...] }                                   2 to 26 points
//   { kind: 'meter', title: 'Done this week', unit: 'jobs', value: 18, total: 25 }
// Counts, so nothing below zero. `now` marks today, or this week: its value is
// written beside the chart's title. A chart should answer a question someone
// asks ("are we behind this week?"), not decorate the tile.
//
// A METER may also carry `late`: how many of the rest are late. It is drawn
// in amber straight after the done part, and said beside the title ("38 of
// 60 orders · 4 late"). Done and late together are at most the whole; with
// none late it is the plain meter. (Hub 2026-12-09.2.)
//
// A METER UNDER THE CHART (`meter`, hub 2026-12-09.2): a card may send one
// as well as its chart, drawn under it, or on its own without one:
//   meter: { title: 'Done this week', unit: 'orders', value: 38, total: 60, late: 4 }
// The same rules as the meter kind, with no `kind`. A hub older than this
// one leaves it out, so a card may send it before the hub draws it.
//
// `db` and `fs` are Firestore Lite (js/firebase.js): fs.getDoc, fs.getDocs,
// fs.query, fs.where, fs.limit and so on. A card returns DATA ONLY, never
// markup, and returns null when this person has nothing to see (a floor login
// gets no manager's queue). What the app's rules refuse, the card cannot read.
//
// A card that is slow, broken or missing costs its own tile a line of text and
// nothing else: each loads by itself, with a time limit.

import { kindOf } from './errors.js';

const LIMIT = 8000;
const MAX_ITEMS = 3;

const text = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');

/**
 * Only an address on this site, written from its root. A card is another
 * repo's code: whatever it returns as a link is not followed anywhere else.
 */
export function sitePath(href) {
  const s = typeof href === 'string' ? href.trim() : '';
  return /^\/(?!\/)[^\s\\]*$/.test(s) ? s : null;
}

const MAX_ACTIONS = 2;
const MAX_VALUE = 1e9;

/** Buttons a card asked for: a label and a page on this site each, two at most. */
export function normaliseActions(raw) {
  return (Array.isArray(raw) ? raw : [])
    .filter((a) => a && typeof a === 'object' && text(a.label, 24) && sitePath(a.href))
    .slice(0, MAX_ACTIONS)
    .map((a) => ({ label: text(a.label, 24), href: sitePath(a.href), panel: a.panel === true }));
}

const amount = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(v, MAX_VALUE) : null);

/** A run of values (bars, or a line's points): labels and counts, one marked `now` at most. null if fewer than two. */
function run(raw, max, labelMax) {
  if (!Array.isArray(raw)) return null;
  let marked = false;
  const out = [];
  for (const p of raw) {
    if (out.length === max) break;
    if (!p || typeof p !== 'object' || amount(p.value) === null) continue;
    const now = p.now === true && !marked;
    if (now) marked = true;
    out.push({ label: text(p.label, labelMax), value: amount(p.value), now });
  }
  return out.length >= 2 ? out : null;
}

/** The chart a card asked for, made safe to draw. null if there is none or it cannot be drawn. */
export function normaliseChart(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const head = { title: text(raw.title, 40), unit: text(raw.unit, 16) };
  if (raw.kind === 'bars') { const bars = run(raw.bars, 14, 8); return bars ? { kind: 'bars', ...head, bars } : null; }
  if (raw.kind === 'line') { const points = run(raw.points, 26, 12); return points ? { kind: 'line', ...head, points } : null; }
  if (raw.kind === 'meter') {
    const value = amount(raw.value);
    const total = amount(raw.total);
    const late = amount(raw.late);
    if (value === null || !total) return null;
    return { kind: 'meter', ...head, value, total, ...(late ? { late } : {}) };
  }
  return null;
}

/** A card's meter under its chart (`meter`): the meter kind without its `kind`. null if there is none. */
const normaliseMeter = (raw) => (raw && typeof raw === 'object' && !Array.isArray(raw) ? normaliseChart({ ...raw, kind: 'meter' }) : null);

/** What a card returned, made safe to draw: strings trimmed, three lines at most, links kept on this site. */
export function normaliseCard(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const items = (Array.isArray(raw.items) ? raw.items : [])
    .filter((i) => i && typeof i === 'object' && text(i.title, 120))
    .slice(0, MAX_ITEMS)
    .map((i) => {
      const href = sitePath(i.href);
      return { title: text(i.title, 120), sub: text(i.sub, 120), when: text(i.when, 24), href, late: i.late === true, panel: i.panel === true && Boolean(href) };
    });
  const count = Number.isFinite(raw.count) && raw.count > 0 ? Math.min(Math.floor(raw.count), 999) : null;
  return {
    title: text(raw.title, 40), count, items, href: sitePath(raw.href), empty: text(raw.empty, 80), cleared: raw.cleared === true,
    actions: normaliseActions(raw.actions), chart: normaliseChart(raw.chart), meter: normaliseMeter(raw.meter),
  };
}

// HOW MUCH ROOM A CARD TOOK LAST TIME, so this time its tile starts that size,
// counted in lines: its lines, 0 for "nothing waiting", -1 for no card at all,
// with a chart and a row of buttons counted as the lines they are about as
// tall as. Kept by this browser, per person (views/launcher.js); a
// convenience and never more.
export const NO_CARD = -1;
// A cleared card (its `cleared`, with nothing waiting) stands as tall as two lines.
const CLEARED_ROOM = 2;
// A bar or line chart is about two lines tall; a meter, and a row of buttons, one each.
const CHART_ROOM = { bars: 2, line: 2, meter: 1 };
const METER_ROOM = 1;
const ACTIONS_ROOM = 1;
export const MAX_ROOM = MAX_ITEMS + 2 + METER_ROOM + ACTIONS_ROOM;

/** What to remember of a load. null: it failed, so what was remembered stands. */
export function roomOf(got) {
  if (got.state === 'none') return NO_CARD;
  if (got.state === 'link') return 0;                  // one quiet line, as "nothing waiting"
  if (got.state !== 'ready') return null;
  const { card } = got;
  return (card.items.length || (card.cleared ? CLEARED_ROOM : 0))
    + (card.chart ? CHART_ROOM[card.chart.kind] : 0)
    + (card.meter ? METER_ROOM : 0)
    + (card.actions?.length ? ACTIONS_ROOM : 0);
}

/** What was kept, made safe to use. */
export function tidyRooms(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [pid, n] of Object.entries(raw).slice(0, 40)) if (Number.isInteger(n) && n >= NO_CARD && n <= MAX_ROOM) out[pid] = n;
  return out;
}

/** The lines to hold room for. Never seen before: one. */
export const roomFor = (rooms, pid) => rooms[pid] ?? 1;

/**
 * One tile's card.
 *   { state: 'none' }            the app supplies none, or has nothing for this person
 *   { state: 'ready', card }     drawn as lines (or its `empty` words when there are none)
 *   { state: 'link' }            this person's login there is not linked yet
 *                                (Waiting), or the app refused its key: they
 *                                sign in to the app once, and the hub's own
 *                                screen there links it. Not a failure.
 *   { state: 'failed' }          it threw, or took too long
 */
export async function loadCard(backend, tile, me, { limit = LIMIT } = {}) {
  // No card for an app this person still signs in to the old way: the hub holds no key to read it with.
  if (!tile.joined || tile.own || !backend.hasCard(tile.id)) return { state: 'none' };
  let timer = null;
  try {
    const raw = await Promise.race([
      backend.card(tile.id, { email: me.email, role: tile.role }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The card took too long.')), limit); }),
    ]);
    const card = normaliseCard(raw);
    return card ? { state: 'ready', card } : { state: 'none' };
  } catch (e) {
    const kind = kindOf(e);
    if (kind === 'not-linked' || kind === 'credential') return { state: 'link' };
    console.warn(`[hub] ${tile.id} card:`, e?.message ?? e);
    return { state: 'failed' };
  } finally {
    clearTimeout(timer);
  }
}
