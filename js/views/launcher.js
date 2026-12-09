// views/launcher.js - the front page: one tile per app, and on each tile's
// face what needs attention in that app.
//
// THE TILE IS THE DOOR. A link lies under the whole tile, so anywhere on it
// opens the app; each overview line sits above that link and is a door of its
// own, to that one thing.
//
// THE TILES DO NOT WAIT FOR THE CARDS. They are drawn at once from what the
// hub already knows about this person; each app's card is then fetched by
// itself. Its tile starts the size it was last time (kept in this browser), so
// the page moves only when there is more or less waiting than there was.
//
// A TILE IS AS TALL AS WHAT IS IN IT, and the two columns are stacks of their
// own: nothing lines up across them, and nothing is stretched to match.
//
// THE PERSON ARRANGES THEIR OWN TILES (#/edit, from the cog): hide and order,
// for all their devices or for this one only (js/tiles.js). The tiles still
// do not wait: they are drawn from the copy of that choice this browser kept
// last time, and redrawn only if it changed on another device since.
//
// AND CHOOSES WHERE THE HUB OPENS (#/edit too, 30 Nov): this page, or one of
// their apps straight away. Only when the hub is opened afresh (its icon, its
// address); coming back to it from an app shows this page. For the floor
// iPads, which go straight into ordering.
//
// A CARD MAY CARRY A CHART and up to two buttons (js/cards.js). A button with
// `panel` opens its page over this one (js/panel.js); when the panel goes,
// the card is read again, drawn over the old one with no skeleton between.

import { el, icon, working } from '../ui.js';
import { tilesFor } from '../registry.js';
import { loadCard, roomOf, roomFor, tidyRooms, NO_CARD } from '../cards.js';
import { arrange, columns, effective, moved, toggled, tidyPrefs, same, HOME, tidyStart, tidyHere, startId, startTile } from '../tiles.js';
import { friendly } from '../errors.js';
import { drawChart } from '../chart.js';
import { openPanel } from '../panel.js';
import { Hub } from '../../core/v1/hub.js';

// The start: this browser's copy of the person's own ('' for this page, null
// when this browser has never read it), and this device's own (an id, HOME, or
// null for "as the person's").
const START_MINE = (uid) => `stella.hub.start.mine.${uid}`;
const START_HERE = (uid) => `stella.hub.start.here.${uid}`;
const starts = {
  mine(uid) { try { const v = localStorage.getItem(START_MINE(uid)); return v === null ? null : tidyStart(v); } catch { return null; } },
  setMine(uid, v) { try { localStorage.setItem(START_MINE(uid), tidyStart(v)); } catch { /* nothing kept */ } },
  here(uid) { try { return tidyHere(localStorage.getItem(START_HERE(uid))); } catch { return null; } },
  setHere(uid, v) { try { if (tidyHere(v) === null) localStorage.removeItem(START_HERE(uid)); else localStorage.setItem(START_HERE(uid), tidyHere(v)); } catch { /* nothing kept */ } },
};
const within = (ms, work) => Promise.race([work, new Promise((r) => setTimeout(() => r(null), ms))]);

// This browser's copy of the person's choice, and this device's own choice.
const MINE = (uid) => `stella.hub.tiles.mine.${uid}`;
const HERE = (uid) => `stella.hub.tiles.here.${uid}`;
// Set while a change to the person's own choice has not reached the hub (offline,
// say): the next visit sends it, instead of overwriting it with the hub's older copy.
const UNSENT = (uid) => `stella.hub.tiles.unsent.${uid}`;
// How much room each tile's card took last time (cards.js).
const ROOMS = (uid) => `stella.hub.rooms.${uid}`;
const rooms = {
  get(uid) { try { return tidyRooms(JSON.parse(localStorage.getItem(ROOMS(uid)))); } catch { return {}; } },
  set(uid, pid, n) { try { localStorage.setItem(ROOMS(uid), JSON.stringify({ ...this.get(uid), [pid]: n })); } catch { /* nothing kept */ } },
};
const flag = {
  get(k) { try { return localStorage.getItem(k) === '1'; } catch { return false; } },
  set(k, on) { try { if (on) localStorage.setItem(k, '1'); else localStorage.removeItem(k); } catch { /* nothing kept */ } },
};

/** Send the person's own choice to the hub. True once it is there. */
async function sendMine(backend, uid, prefs) {
  try {
    await backend.hub.setSelf(uid, { tiles: tidyPrefs(prefs), at: backend.hub.now() });
    flag.set(UNSENT(uid), false);
    return true;
  } catch (e) {
    flag.set(UNSENT(uid), true);
    throw e;
  }
}
const local = {
  get(k) { try { const v = localStorage.getItem(k); return v ? tidyPrefs(JSON.parse(v)) : null; } catch { return null; } },
  set(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(tidyPrefs(v))); } catch { /* a private window keeps nothing */ } },
};

/**
 * The person's own record in the hub, read once per drawing of this page: their
 * tiles and their start. Resolves { doc } (doc null when they have none yet),
 * or null when it cannot be read. The start it holds is kept in this browser
 * for next time.
 */
function selfReader(backend, uid) {
  let read = null;
  return () => (read ??= backend.hub.getSelf(uid).then((doc) => {
    starts.setMine(uid, doc?.start);
    return { doc: doc ?? null };
  }, () => null));
}

/** The person's own tile choice, from what was read: null when it could not be. */
const tilesIn = (got) => (got ? tidyPrefs(got.doc?.tiles ?? null) : null);

export async function render(view, ctx) {
  const { me, backend } = ctx;
  const tiles = tilesFor(me.apps, { master: me.master, joined: backend.joined(), demo: backend.demo });
  const editing = location.hash.replace(/^#\/?/, '').split('/')[0] === 'edit';
  const self = selfReader(backend, me.uid);

  // A login with one app has no use for a page of one tile. (Not in the demo,
  // where the point is to look at this page.)
  if (!editing && tiles.length === 1 && !me.master && !backend.demo && !new URLSearchParams(location.search).has('stay')) {
    location.replace(tiles[0].href);
    return;
  }

  // Opened afresh, by a person who chose to start in an app: straight there.
  // A device that has never read the person's choice reads it first, but
  // waits no more than a moment for it.
  if (!editing && ctx.fresh) {
    let mine = starts.mine(me.uid);
    const here = starts.here(me.uid);
    if (here === null && mine === null) {
      const got = await within(2500, self());
      if (ctx.stale?.()) return;
      mine = tidyStart(got?.doc?.start);
    }
    const go = startTile(tiles, mine, here);
    if (go) { location.replace(go.href); return; }
  }

  view.textContent = '';
  view.append(el('h1', { class: 'sr-only' }, editing ? 'Edit your tiles' : 'Your apps'));
  if (!tiles.length) {
    view.append(el('div', { class: 'empty' },
      el('b', {}, 'No apps yet. '),
      // A master's own role is never theirs to give; what they can do for themselves is tick a tile, or link.
      me.master ? 'Tick the apps you use, or link yourself to one, under Accounts.' : 'A hub admin gives this login its apps.'));
    return;
  }

  const kept = local.get(MINE(me.uid));
  const unsent = flag.get(UNSENT(me.uid)) && kept;

  if (editing) {
    const got = await self();
    if (ctx.stale?.()) return;           // another page was asked for meanwhile
    const mine = unsent ? kept : (tilesIn(got) ?? kept ?? tidyPrefs(null));
    local.set(MINE(me.uid), mine);
    editor(view, ctx, tiles, mine, got ? tidyStart(got.doc?.start) : (starts.mine(me.uid) ?? ''));
    return;
  }

  const draw = (mine) => drawTiles(view, ctx, tiles, effective(mine, local.get(HERE(me.uid))));
  draw(kept);
  // A change made here that never reached the hub goes now; otherwise, one
  // made on another device since this browser last looked is drawn, once.
  if (unsent) { sendMine(backend, me.uid, kept).catch(() => {}); self(); return; }
  self().then((got) => {
    const mine = tilesIn(got);
    if (!mine || same(mine, kept)) return;
    local.set(MINE(me.uid), mine);
    if (!local.get(HERE(me.uid)) && location.hash.replace(/^#\/?/, '') === '') draw(mine);
  });
}

function drawTiles(view, { me, backend }, tiles, prefs) {
  const shown = arrange(tiles, prefs).filter((t) => !t.hidden);
  view.querySelector('.tiles, .empty')?.remove();
  if (!shown.length) {
    view.append(el('div', { class: 'empty' }, el('b', {}, 'Every tile is hidden. '), el('a', { href: '#/edit' }, 'Edit tiles')));
    return;
  }
  const grid = el('div', { class: 'tiles' });
  const nodes = shown.map((t) => tile(t, me, backend));
  // The tiles themselves are moved, so a card already drawn stays drawn.
  stack = () => grid.replaceChildren(...columns(nodes, phone.matches ? 1 : 2).map((c) => el('div', { class: 'tile-col' }, c)));
  stack();
  view.append(grid);
}

// A CARD FOLLOWS ITS APP'S COUNT. The tab that checks the counts (the core)
// may be this one or another; when an app's number changes, its card is read
// again, so the lines under it match the grid's number. Only for an app with a
// count of its own, and never while its card is being read.
const following = new Map();          // project -> { face, t, me, backend, shown }
let followingCounts = false;
function followCounts() {
  if (followingCounts) return;
  followingCounts = true;
  Hub._counts?.((counts) => {
    for (const [pid, f] of following) {
      if (!f.face.isConnected) { following.delete(pid); continue; }
      if (!(pid in counts) || f.shown === undefined || f.face.hasAttribute('aria-busy')) continue;
      if (counts[pid] !== f.shown) fill(f.face, f.t, f.me, f.backend, { again: true });
    }
  });
}

// One column on a phone (css/hub.css's own band), two from there up.
const phone = matchMedia('(max-width: 699px)');
let stack = () => {};
phone.addEventListener('change', () => stack());

// ---------------------------------------------------------------------------
// editing: hide and order, for all devices or this one
// ---------------------------------------------------------------------------

function editor(view, ctx, tiles, mineAtStart, startAtStart) {
  const { me, backend, toast } = ctx;
  let mine = mineAtStart;
  let here = local.get(HERE(me.uid));
  let scope = here ? 'here' : 'all';
  let startMine = startAtStart;          // '' for this page, else an app's id
  let startHere = starts.here(me.uid);   // null, HOME or an app's id
  // Each change goes to the hub at once, one after another, so leaving the
  // page straight after a click loses nothing.
  let sending = Promise.resolve();
  let warned = false;

  const current = () => (scope === 'here' ? effective(mine, here) : mine);
  const saveMine = () => sending;
  const change = (next, focus) => {
    if (scope === 'here') { here = tidyPrefs(next); local.set(HERE(me.uid), here); }
    else {
      mine = tidyPrefs(next);
      local.set(MINE(me.uid), mine);
      flag.set(UNSENT(me.uid), true);
      const prefs = mine;
      sending = sending.then(() => sendMine(backend, me.uid, prefs)).catch((e) => {
        if (!warned) { warned = true; toast(`Kept on this device; it goes to your other devices when the hub can be reached. ${friendly(e)}`, { warn: true, ms: 8000 }); }
      });
    }
    draw(focus);
  };

  const scopeBtn = (value, label) => el('button', {
    class: 'seg-btn', type: 'button', 'aria-pressed': String(scope === value),
    onclick: () => { if (scope !== value) { scope = value; draw(); } },
  }, label);

  function draw(focus = null) {
    const arranged = arrange(tiles, current());
    const bar = el('div', { class: 'edit-bar' },
      el('div', { class: 'seg', role: 'group', 'aria-label': 'Change the tiles on' },
        scopeBtn('all', 'All my devices'), scopeBtn('here', 'This device only')),
      here ? el('button', {
        class: 'btn small', type: 'button',
        onclick: () => { here = null; local.set(HERE(me.uid), null); scope = 'all'; draw(); toast('This device shows your usual tiles again.'); },
      }, 'Use my usual tiles here') : null,
      el('span', { class: 'sp' }),
      el('button', { class: 'btn primary', type: 'button', onclick: async (e) => { working(e.currentTarget, 'Saving…'); await saveMine(); location.hash = '#/'; } }, 'Finish editing'));

    const grid = el('div', { class: 'tiles editing' });
    const startRow = drawStart();
    arranged.forEach((t, i) => {
      const earlier = el('button', {
        class: 'ib', type: 'button', 'data-move': `${t.id}:-1`, disabled: i === 0,
        'aria-label': `Move ${t.title} earlier`, title: 'Earlier', onclick: () => change(moved(arranged, t.id, -1), `${t.id}:-1`),
      }, icon('chevLeft', 18));
      const later = el('button', {
        class: 'ib', type: 'button', 'data-move': `${t.id}:1`, disabled: i === arranged.length - 1,
        'aria-label': `Move ${t.title} later`, title: 'Later', onclick: () => change(moved(arranged, t.id, 1), `${t.id}:1`),
      }, icon('chevRight', 18));
      const hide = el('button', {
        class: 'btn small', type: 'button', 'data-move': `${t.id}:hide`, 'aria-pressed': String(t.hidden),
        'aria-label': `${t.hidden ? 'Show' : 'Hide'} ${t.title}`, onclick: () => change(toggled(arranged, t.id, !t.hidden), `${t.id}:hide`),
      }, t.hidden ? 'Show' : 'Hide');
      const ico = icon(t.icon, 22);
      ico.classList.add('t-ico');
      grid.append(el('article', { class: `tile${t.hidden ? ' is-hidden' : ''}` },
        el('div', { class: 't-head' }, ico,
          el('div', { class: 't-id' }, el('h2', { class: 't-name' }, t.title), t.hidden ? el('span', { class: 'chip outline' }, 'Hidden') : null)),
        el('div', { class: 't-edit' }, earlier, later, el('span', { class: 'sp' }), hide)));
    });

    view.replaceChildren(el('h1', { class: 'sr-only' }, 'Edit your tiles'), bar, startRow, grid);
    if (focus === 'start') { view.querySelector('#startSel')?.focus(); return; }
    if (focus) {
      const b = view.querySelector(`[data-move="${focus}"]`);
      (b && !b.disabled ? b : view.querySelector(`[data-move^="${focus.split(':')[0]}:"]:not([disabled])`))?.focus();
    }
  }

  // Where the hub opens: this page, or one of their apps. For the devices the
  // scope above says, like the tiles; a device's own start leaves its tiles
  // alone, and the other way round.
  function drawStart() {
    const title = (id) => tiles.find((t) => t.id === id)?.title;
    const value = scope === 'here' ? startId(startMine, startHere ?? '') : (title(startMine) ? startMine : '');
    const sel = el('select', { class: 'sel', id: 'startSel' },
      el('option', { value: '' }, 'Show this page'),
      tiles.map((t) => el('option', { value: t.id, selected: t.id === value }, `Open ${t.title}`)));
    sel.addEventListener('change', () => setStart(sel.value, sel));
    // Changing every device, on a device that has a start of its own: say so, or the change seems to do nothing here.
    const own = scope === 'all' && startHere !== null;
    return el('div', { class: 'start-row' },
      el('label', { for: 'startSel' }, 'When the hub opens'),
      sel,
      own ? el('span', { class: 'start-note' }, `This device: ${title(startId('', startHere)) ? `opens ${title(startId('', startHere))}` : 'shows this page'}.`) : null,
      own ? el('button', {
        class: 'btn small', type: 'button',
        onclick: () => { startHere = null; starts.setHere(me.uid, null); draw('start'); toast('This device opens like your other devices again.'); },
      }, 'Use my usual start here') : null,
      el('span', { class: 'start-hint' }, 'Coming back to the hub from an app always shows this page.'));
  }

  async function setStart(id, sel) {
    if (scope === 'here') {
      startHere = id ? tidyStart(id) : HOME;
      starts.setHere(me.uid, startHere);
      draw('start');
      return;
    }
    const before = startMine;
    startMine = tidyStart(id);
    starts.setMine(me.uid, startMine);
    sel.disabled = true;
    // In line with the tiles' changes, and never blocking the next of them if it fails.
    const job = sending.then(() => backend.hub.setSelf(me.uid, { start: startMine, at: backend.hub.now() }));
    sending = job.catch(() => {});
    try {
      await job;
    } catch (e) {
      startMine = before;
      starts.setMine(me.uid, before);
      toast(`Not saved. ${friendly(e)}`, { warn: true, ms: 8000 });
    }
    draw('start');
  }
  draw();
}

// ---------------------------------------------------------------------------
// a tile
// ---------------------------------------------------------------------------

function tile(t, me, backend) {
  const head = el('div', { class: 't-head' });
  const ico = icon(t.icon, 22);
  ico.classList.add('t-ico');
  const chev = icon('chevRight', 18);
  chev.classList.add('t-chev');
  // The name and what goes with it wrap as one group, so a narrow tile puts
  // the chips under the name instead of squeezing the name.
  // NO ROLE HERE (Pete, 27 Nov, as in the apps): a person's role is shown on
  // the admin's Accounts and Account log pages and nowhere else.
  const id = el('div', { class: 't-id' }, el('h2', { class: 't-name' }, t.title));
  // A project still being tried: its tile is drawn for hub masters and nobody else.
  if (t.stage === 'dev') id.append(el('span', { class: 'chip' }, 'Admins only'));
  if (t.own) id.append(el('span', { class: 'chip outline' }, 'Own sign-in'));
  head.append(ico, id, chev);

  const face = el('div', { class: 't-face' });
  const node = el('article', { class: 'tile' },
    el('a', { class: 'tile-go', href: t.href, 'aria-label': `Open ${t.title}` }),
    head,
    face,
    t.pages.length ? el('div', { class: 't-foot' }, t.pages.map((p) => el('a', { href: p.href }, p.title))) : null);

  if (t.joined && !t.own && backend.hasCard(t.id)) {
    following.set(t.id, { face, t, me, backend, shown: undefined });
    followCounts();
    fill(face, t, me, backend);
  }
  return node;
}

/**
 * Fetch one tile's card and draw it where its skeleton was. `again`: it is
 * being read again (a panel has closed), so the card already drawn stays,
 * faded, until the new one replaces it: no skeleton, no jump.
 */
async function fill(face, t, me, backend, { again = false } = {}) {
  const lines = roomFor(rooms.get(me.uid), t.id);
  face.setAttribute('aria-busy', 'true');
  if (again) face.classList.add('is-reading');
  else if (lines !== NO_CARD) {
    face.dataset.room = String(lines);
    face.replaceChildren(
      el('div', { class: 't-label' }, el('span', { class: 'sr-only' }, `Loading ${t.title}`), ' '),
      ...(lines ? Array.from({ length: lines }, () => el('div', { class: 'skel' })) : [el('div', { class: 'skel short' })]));
  }

  const got = await loadCard(backend, t, me);
  const f = following.get(t.id);
  if (f?.face === face) f.shown = got.state === 'ready' ? (got.card.count ?? 0) : undefined;
  face.removeAttribute('aria-busy');
  face.classList.remove('is-reading');
  const now = roomOf(got);
  if (now !== null) { rooms.set(me.uid, t.id, now); delete face.dataset.room; }

  if (got.state === 'none') { face.replaceChildren(); return; }
  // Not linked there yet: nothing has failed, the person has one step to take.
  if (got.state === 'link') {
    face.replaceChildren(el('div', { class: 't-quiet', role: 'status' }, 'Sign in once to see what is waiting here.',
      el('a', { class: 'btn small', href: t.href }, `Sign in to ${t.title}`)));
    return;
  }
  if (got.state === 'failed') {
    const again = el('button', { class: 'btn small', type: 'button' }, 'Try again');
    again.addEventListener('click', () => fill(face, t, me, backend));
    face.replaceChildren(el('div', { class: 't-quiet', role: 'status' }, 'Not available just now.', again));
    return;
  }

  const { card } = got;
  const label = el('div', { class: 't-label' }, card.title || 'Now');
  if (card.count) label.append(el('span', { class: 'count', 'aria-label': `${card.count} waiting` }, card.count > 99 ? '99+' : String(card.count)));
  // A chart under the lines, and the card's buttons at the foot of its face.
  const door = () => face.closest('.tile')?.querySelector('.tile-go')?.click();
  const chart = card.chart ? drawChart(card.chart, { open: door }) : null;
  // A meter under the chart (or alone): one more figure, joined to the chart above it.
  const meter = card.meter ? drawChart(card.meter) : null;
  const acts = card.actions.length
    ? el('div', { class: 't-acts' }, card.actions.map((a, i) => action(a, i, face, t, me, backend)))
    : null;
  // replaceChildren would write a missing chart or button row as the word "null".
  const put = (...parts) => face.replaceChildren(...parts.filter(Boolean));
  if (!card.items.length) {
    // Good news, when the card says so: the family's green tick, drawn still
    // (nothing on this page animates as it loads).
    put(label, card.cleared
      ? el('div', { class: 't-cleared' }, el('span', { class: 't-tick', 'aria-hidden': 'true' }, icon('check', 24)), el('p', {}, card.empty || 'Nothing waiting.'))
      : el('div', { class: 't-quiet' }, card.empty || 'Nothing waiting.'), chart, meter, acts);
    return;
  }
  put(label, el('ul', { class: 'lines' }, card.items.map((i, n) => el('li', {}, line(i, n, face, t, me, backend)))), chart, meter, acts);
}

/** Open `href` over this page for one job; once it has gone, read the card again and put the focus back. */
function inPanel(href, job, face, t, me, backend, again) {
  openPanel({
    href, title: t.title, job, ico: t.icon,
    onClose: async () => {
      await fill(face, t, me, backend, { again: true });
      if (!document.activeElement || document.activeElement === document.body) face.querySelector(again)?.focus({ preventScroll: true });
    },
  });
}

/**
 * One of a card's buttons. A plain one opens its page; one with `panel` opens
 * it over this page, and the card is read again once the panel has gone,
 * with the focus back on the same button.
 */
function action(a, i, face, t, me, backend) {
  if (!a.panel) return el('a', { class: 'btn small', href: a.href, 'data-act': String(i) }, a.label);
  return el('button', {
    class: 'btn small', type: 'button', 'data-act': String(i),
    onclick: () => inPanel(a.href, a.label, face, t, me, backend, `[data-act="${i}"]`),
  }, a.label);
}

/** One line of a card. With `panel`, a click opens it over this page; it is still a link, so it can open in a tab of its own. */
function line(i, n, face, t, me, backend) {
  const parts = [
    el('span', { class: 'l-title' }, i.title),
    i.sub ? el('span', { class: 'l-sub' }, i.sub) : null,
    i.when ? el('span', { class: `l-when${i.late ? ' late' : ''}` }, i.when, i.late ? el('span', { class: 'sr-only' }, ', late') : null) : null,
  ];
  if (!i.href) return el('div', { class: 'line' }, parts);
  const a = el('a', { class: 'line', href: i.href, 'data-line': String(n) }, parts);
  if (i.panel) {
    a.addEventListener('click', (e) => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;   // a tab of its own, as asked
      e.preventDefault();
      inPanel(i.href, i.title, face, t, me, backend, `[data-line="${n}"]`);
    });
  }
  return a;
}
