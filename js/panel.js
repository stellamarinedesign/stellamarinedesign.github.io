// panel.js - an app's page over the front page, for one job: a card's button
// with `panel: true` (js/cards.js, `actions`).
//
// THE APP'S OWN PAGE, WHOLE, in a frame. It is the same site, so the page is
// signed in exactly as it would be in its own tab, and its own screens,
// checks and rules all apply: the hub draws nothing of the job itself. The
// core tells the page it is in a panel (Hub.inPanel(), core/v1/hub.js), which
// keeps the app switcher out of it, and marks its <html data-hub-panel> so the
// app may leave out its own header there.
//
// IT CLOSES when the page says the job is done (Hub.done()), or when the
// person presses Close, or Esc while the panel's own bar has the focus. It
// never closes on a click outside it: a job half done in an app is not lost
// to a stray tap. Either way, the tile's card is read again afterwards, so
// what the job changed shows.

import { el, icon, toast } from './ui.js';

let current = null;

/**
 * Open `href` (a page on this site, checked by js/cards.js) in a panel.
 * `onClose` runs once it has gone, however it went.
 */
export function openPanel({ href, title, job, ico = 'app', onClose = () => {} }) {
  current?.close();
  const opener = document.activeElement;
  const app = document.getElementById('app');
  const name = `${title}: ${job}`;

  const frame = el('iframe', { class: 'pn-frame', src: href, title: name, 'data-hub-panel': '' });
  const shut = el('button', { class: 'btn small', type: 'button' }, icon('close', 16), 'Close');
  const mark = icon(ico, 20);
  mark.classList.add('pn-ico');
  const box = el('section', { class: 'pn', role: 'dialog', 'aria-modal': 'true', 'aria-label': name },
    el('header', { class: 'pn-head' }, mark,
      el('h2', { class: 'pn-title' }, el('span', {}, title), el('span', { class: 'pn-job' }, job)),
      el('span', { class: 'sp' }), shut),
    el('div', { class: 'pn-body' }, el('p', { class: 'pn-wait', role: 'status' }, `Opening ${title}…`), frame));
  const scrim = el('div', { class: 'pn-scrim' }, box);

  function close({ say = '' } = {}) {
    if (current?.box !== box) return;
    current = null;
    window.removeEventListener('message', onMessage);
    scrim.removeEventListener('keydown', onKey);
    scrim.remove();
    if (app) app.inert = false;
    document.documentElement.classList.remove('pn-open');
    if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
    if (say) toast(say);
    onClose();
  }
  // Only the page in this panel's frame may close it.
  function onMessage(e) {
    if (e.origin !== location.origin || e.source !== frame.contentWindow) return;
    const d = e.data;
    if (d && typeof d === 'object' && d.stellaHub === 'done') close({ say: typeof d.say === 'string' ? d.say.trim().slice(0, 80) : '' });
  }
  function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); close(); } }

  frame.addEventListener('load', () => box.classList.add('is-loaded'), { once: true });
  shut.addEventListener('click', () => close());
  window.addEventListener('message', onMessage);
  scrim.addEventListener('keydown', onKey);

  current = { box, close };
  document.body.append(scrim);
  // Everything under the panel is out of reach while it is open: no tabbing
  // to a tile behind it, and the page under it does not scroll.
  if (app) app.inert = true;
  document.documentElement.classList.add('pn-open');
  shut.focus({ preventScroll: true });
  return close;
}
