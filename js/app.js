// app.js - the hub page: who is here, which view, and the chrome around it.
//
// The sign-in itself is the shared core's (core/v1/hub.js): the same screen
// every app shows. Once somebody is in, this page is three views:
//
//   #/            the front page: a tile per app, its overview on its face
//   #/accounts    people down, apps across (hub masters only)
//   #/log         who changed which account (hub masters only)
//
// Whether anyone MAY read or change anything is decided by the hub's rules
// (firestore.rules), never by what this page chooses to draw.

import { VERSION } from './version.js';
import { Hub } from '../core/v1/hub.js';
import { el, icon, menu, toast } from './ui.js';
import { HUB_NAME } from './registry.js';
import { makeBackend } from './backend.js';
import { reasonOf } from './errors.js';

const $ = (id) => document.getElementById(id);
const THEME_KEY = 'stella.hub.theme';
const SHELL_KEY = 'stella.hub.shell';

const state = { me: null, backend: null, impl: null, fresh: false };
// Counts the pages asked for. A page that loads slower than the next one asked
// for must not draw over it (Accounts reads every joined app's lists, and took
// long enough on 27 Nov to draw itself over Home): each render is told whether
// it is still the latest (ctx.stale) and checks before it draws.
let routes = 0;

const VIEWS = {
  '': { module: './views/launcher.js', tab: '#/' },
  edit: { module: './views/launcher.js', tab: '#/' },          // arranging your own tiles
  accounts: { module: './views/accounts.js', tab: '#/accounts', master: true },
  log: { module: './views/account-log.js', tab: '#/log', master: true },
};

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* a private window keeps nothing */ } },
};

function setTheme(name) {
  // Every colour changes at once: no button fading over on its own (css/hub.css, .theme-switching).
  const root = document.documentElement;
  root.classList.add('theme-switching');
  if (name === 'workshop') root.dataset.theme = 'workshop';
  else delete root.dataset.theme;
  store.set(THEME_KEY, name === 'workshop' ? 'workshop' : null);
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-switching')));
}

/** Something stopped the page before it could draw: say what, and offer the one thing that helps. */
function problem(heading, detail, reason = '') {
  const view = $('view');
  view.textContent = '';
  view.append(el('div', { class: 'state-msg', role: 'alert' },
    el('h1', { class: 'h1' }, heading),
    el('p', {}, detail),
    reason ? el('p', { class: 'reason' }, `For the admin: ${reason}. Version ${VERSION}.`) : null,
    el('button', { class: 'btn', type: 'button', onclick: () => location.reload() }, 'Reload')));
}

/**
 * Was the hub opened afresh: its icon tapped, its address typed or bookmarked?
 * Only then does a chosen start page open by itself (views/launcher.js). Not
 * when somebody came back to it from an app (the switcher's "The hub", a
 * link), reloaded it, or went back to it, and never for ?stay. Read before the
 * address is tidied below.
 */
function openedAfresh(params) {
  if (params.has('stay')) return false;
  if (location.hash.replace(/^#\/?/, '') !== '') return false;
  let how = 'navigate';
  try { how = performance.getEntriesByType('navigation')[0]?.type ?? 'navigate'; } catch { /* an old browser: as a fresh open */ }
  if (how !== 'navigate') return false;
  if (params.get('from') === 'icon') return true;
  try { return new URL(document.referrer).origin !== location.origin; } catch { return true; }   // no referrer at all
}

function drawChrome(current) {
  $('hubName').textContent = HUB_NAME;
  document.title = HUB_NAME;
  $('who').textContent = state.me.name || state.me.email;

  const tabs = $('tabs');
  tabs.hidden = !state.me.master;
  tabs.replaceChildren(...(state.me.master ? [['#/', 'Home'], ['#/accounts', 'Accounts'], ['#/log', 'Account log']] : [])
    .map(([href, label]) => el('a', { href, 'aria-current': href === current ? 'page' : null }, label)));

  const cog = $('cogBtn');
  cog.hidden = false;
  if (!cog.firstChild) {
    cog.append(icon('cog'));
    cog.addEventListener('click', () => {
      const light = document.documentElement.dataset.theme === 'workshop';
      menu(cog, [
        { heading: state.me.email },
        { label: 'Password', icon: 'key', onSelect: () => Hub.openPassword() },
        { label: 'Edit tiles', icon: 'app', onSelect: () => { location.hash = '#/edit'; } },
        'sep',
        { label: 'Dark', checked: !light, onSelect: () => setTheme('stella') },
        { label: 'Light', checked: light, onSelect: () => setTheme('workshop') },
        'sep',
        ...(canPopUp() ? [{ label: 'Pop-ups on this PC', toggle: true, checked: popupsOn(), onSelect: togglePopups }, 'sep'] : []),
        { label: 'Sign out', onSelect: async () => { await Hub.signOut(); location.reload(); } },
        { heading: `Version ${VERSION}` },
      ], { label: 'Settings' });
    });
  }
}

// POP-UPS, per PC (core/v1/hub-impl.js pops them, from whichever Stella tab
// checks the counts). On wherever Edge allows them, unless turned off here.
// Desk PCs only: iOS gives a web page none, and a phone's tabs sleep.
const POPUPS = 'stella.hub.popups';
function canPopUp() {
  const ipad = navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent);
  return typeof Notification === 'function' && !ipad && matchMedia('(hover: hover) and (pointer: fine)').matches;
}
function popupsOn() {
  try { return Notification.permission === 'granted' && localStorage.getItem(POPUPS) !== 'off'; } catch { return false; }
}
async function togglePopups() {
  const keep = (v) => { try { localStorage.setItem(POPUPS, v); } catch { /* a private window keeps nothing */ } };
  if (popupsOn()) { keep('off'); toast('Pop-ups are off on this PC.'); return; }
  let allowed = Notification.permission;
  if (allowed === 'default') { try { allowed = await Notification.requestPermission(); } catch { allowed = 'denied'; } }
  if (allowed === 'granted') { keep('on'); toast('Pop-ups are on for this PC, while a Stella page is open.'); return; }
  toast('Edge is blocking pop-ups from this site. Click the padlock beside the address, set Notifications to Allow, then turn them on here.', { warn: true, ms: 10000 });
}

/** The demo says it is the demo, and lets the page be looked at as anyone in it. */
function drawDemoStrip() {
  const note = $('modeNote');
  const b = state.backend;
  if (!b.demo) { note.hidden = true; return; }
  const sel = el('select', { class: 'sel', id: 'viewAs' },
    b.people().map((p) => el('option', { value: p.uid, selected: p.uid === state.me.uid }, p.name || p.email)));
  sel.addEventListener('change', async () => {
    b.viewAs(sel.value);
    await state.impl.refresh();          // the note follows; Hub.onChange reloads the page
    location.reload();
  });
  const again = el('button', { class: 'btn small', type: 'button' }, 'Start the demo again');
  again.addEventListener('click', async () => {
    b.reset();
    await Hub.signOut();
    location.reload();
  });
  note.replaceChildren(
    el('span', {}, 'Demo. Every person here is invented and nothing is saved online.'),
    el('span', { class: 'sp' }),
    el('label', { for: 'viewAs' }, 'View as', sel),
    again);
  note.hidden = false;
}

async function route() {
  const mine = ++routes;
  const stale = () => mine !== routes;
  const name = location.hash.replace(/^#\/?/, '').split('/')[0];
  const v = VIEWS[name] ?? VIEWS[''];
  if (v.master && !state.me.master) { location.replace('#/'); return; }
  drawChrome(v.tab);
  const view = $('view');
  try {
    const mod = await import(v.module);
    await mod.render(view, { me: state.me, backend: state.backend, impl: state.impl, redraw: route, toast, stale, fresh: state.fresh });
    state.fresh = false;                 // a start page opens once, on the page's first drawing
  } catch (e) {
    console.error(e);
    if (!stale()) problem('This page did not load', e?.message ?? String(e));
  }
}

async function boot() {
  console.info(`${HUB_NAME} ${VERSION} · core ${Hub.version}`);
  // The hub's own page inside a panel over itself (an app's logo, say, led
  // back here): the panel is simply closed instead (js/panel.js).
  if (Hub.inPanel()) { Hub.done(); return; }
  // Inside the hub's own home-screen icon every app shares this storage, so
  // the switcher may be shown there (see core/v1/hub.js, inAppIcon). Being
  // standalone is not enough to know it: from inside ANOTHER app's icon the hub
  // opens in a Safari view that shares that icon's storage and counts as
  // standalone too, and marking it would show the switcher there (iOS 18,
  // 23 Nov). That view is always reached by a link from the app's page, so it
  // has a referrer; the hub's own icon, opened from the Home Screen, has none.
  // Its start address also carries ?from=icon (manifest.json), for systems that
  // honour it; on Pete's iPad (iOS 18.7) that alone did not mark the icon.
  const params = new URLSearchParams(location.search);
  state.fresh = openedAfresh(params);
  const standalone = navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
  if (params.get('from') === 'icon' || (standalone && !document.referrer)) store.set(SHELL_KEY, '1');
  if (params.has('from')) {
    params.delete('from');
    const q = params.toString();
    history.replaceState(null, '', `${location.pathname}${q ? `?${q}` : ''}${location.hash}`);
  }

  try {
    await Hub.signIn();                // "Sign in": the screen names no hub (11 Dec)
    state.impl = await Hub._impl();
    state.me = Hub.me();
    state.backend = await makeBackend(state.impl);
  } catch (e) {
    console.error(e);
    problem('The hub could not start', 'Check the connection. If it keeps happening, the hub may be mid-update: try again in ten minutes.', reasonOf(e));
    return;
  }
  if (!state.me) { location.reload(); return; }

  // Signed out, or somebody else signed in, here or in another tab: start again.
  // The same person with other apps (a tile ticked, a role given, here or in
  // another tab): the front page, if it is showing, is drawn again with them.
  Hub.onChange((me) => {
    if (!me || me.uid !== state.me.uid) { location.reload(); return; }
    const before = JSON.stringify([state.me.apps, state.me.master]);
    state.me = me;
    if (JSON.stringify([me.apps, me.master]) !== before && location.hash.replace(/^#\/?/, '').split('/')[0] === '') route();
  });
  drawDemoStrip();
  // Every app this person has, hidden tiles included, a tap away: the same
  // switcher every app's header carries (core/v1/hub.js), beside the cog.
  Hub.switcher($('hubSlot'));
  window.addEventListener('hashchange', route);
  await route();

  // The page was drawn from this browser's note, which the core re-checks at
  // most once a day. The hub page is where people look for their apps, so it
  // asks the hub every time it opens: a tile ticked or a role given since, from
  // another browser, shows now (Hub.onChange above draws the front page again).
  state.impl.refresh().catch(() => { /* not reachable now: the note stands */ });
}

boot();
