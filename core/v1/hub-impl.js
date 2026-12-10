// hub-impl.js - everything the shared core does that needs more than a note
// in localStorage: the hub's own sign-in, reading a key, and the few things it
// draws inside OTHER apps' pages (the sign-in screen, the "no access" cards,
// the password dialog, the app switcher).
//
// hub.js fetches this file only when one of those is needed. A device that is
// already signed in to its app never loads it.
//
// IT DRAWS INSIDE PAGES IT DOES NOT OWN. The board, material ordering, design
// scheduling and the drawings app each have their own stylesheet, and this
// file's screens appear in all of them. So everything it draws lives under one
// element (.shub), starts from a clean slate there, carries its own copy of
// the family's colours, and is named with a prefix no app uses.
//
// THE SIGN-IN FORM IS ORDINARY PAGE MARKUP, not shadow DOM: a real <form>
// with a username and a current-password field, which is what password
// managers and the iPad keychain look for.

// ---------------------------------------------------------------------------
// The hub's own Firebase project: PUBLIC identifiers, from Firebase console ->
// Project settings -> Your apps. Nothing here is a secret; what protects the
// hub is its sign-in and its rules (firestore.rules in this repo).
//
// EMPTY MEANS DEMO MODE: no Firebase at all, invented people (js/fake.js).
// The hub ran that way until its project existed (stella-hubinator, made
// 2026-11-17). To see the demo again, serve a copy with these four emptied.
// ---------------------------------------------------------------------------
export const HUB_CONFIG = {
  apiKey: 'AIzaSyDIw-Hl3O-jS1kK5gVWouHAa8Z3aVDDi3Y',
  authDomain: 'stella-hubinator.firebaseapp.com',
  projectId: 'stella-hubinator',
  appId: '1:621142621399:web:c658505c1d39347ab20492',
};

const SDK = 'https://www.gstatic.com/firebasejs/10.12.2';
const APP_NAME = 'stella-hub';
const MIN_PASSWORD = 8;

// The build stamp hub.js fetched this file with, passed on to what this file
// fetches in turn, so one release is never mixed with pieces of another.
const STAMP = new URL(import.meta.url).searchParams.get('v');
const here = (path) => new URL(path + (STAMP ? `?v=${STAMP}` : ''), import.meta.url).href;

const tidy = (e) => String(e ?? '').trim().toLowerCase();
/** A failure about the connection, or being asked to wait, rather than a refusal. */
const unsure = (e) => /network|too-many|unavailable|timeout|deadline/.test(String(e?.code ?? '').toLowerCase())
  || /failed to fetch|networkerror|load failed/i.test(String(e?.message ?? ''));

// TIME LIMITS. On patchy Wi-Fi a request can neither answer nor fail, and a
// person then looks at "Signing in…" for good. Every network step here gives
// up after a while with the code 'timeout', which hub.js takes as "the hub
// cannot be reached": its card, with Try again. A person typing is never timed.
const READ_MS = 10000;               // one read of the hub's database
const START_MS = 15000;              // Firebase's own code arriving, and its first answer
const SIGN_IN_MS = 20000;            // a sign-in, or a password swapped in an app
function within(ms, work) {
  let timer = null;
  const late = new Promise((_, no) => {
    timer = setTimeout(() => no(Object.assign(new Error('The hub took too long to answer.'), { code: 'timeout' })), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

const WRONG = 'Wrong email or password.';

// ---------------------------------------------------------------------------
// Firestore's REST answers, as plain values
// ---------------------------------------------------------------------------

function fromValue(v) {
  if (!v || typeof v !== 'object') return null;
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('mapValue' in v) return fromFields(v.mapValue?.fields);
  if ('arrayValue' in v) return (v.arrayValue?.values ?? []).map(fromValue);
  return null;
}
const fromFields = (fields) => Object.fromEntries(Object.entries(fields ?? {}).map(([k, v]) => [k, fromValue(v)]));

/** A document as Firestore's REST API returns it, as a plain object. */
export const decodeDoc = (doc) => fromFields(doc?.fields);

// ---------------------------------------------------------------------------
// counts and pop-ups (added 9 Dec): what an app's count() gives, made safe
// ---------------------------------------------------------------------------
//
// An app offers a count from its card file (the one its overview card comes
// from, named in js/registry.js), with three exports:
//   export const countFor = ['manager'];   // roles with a count; anyone else costs nothing
//   export const countEvery = 1;           // minutes between checks on a desk PC, 1 to 15
//   export async function count({ db, fs, email, role }) {
//     return { n, items: [{ id, title, body, href }], many: '{n} new orders waiting' };
//   }
// `n` is the number drawn; `items` what is waiting, newest first (50 at
// most), each with an id that never changes, for the pop-ups.

const clip = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const sitePath = (v) => (typeof v === 'string' && /^\/(?!\/)/.test(v) ? v : null);

/** What an app's count() returned, tidied: { n, items, many }, or null when there is nothing usable. */
export function tidyCount(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const n = Math.floor(Number(raw.n));
  const ids = new Set();
  const items = [];
  for (const i of Array.isArray(raw.items) ? raw.items.slice(0, 50) : []) {
    const id = clip(typeof i?.id === 'number' ? String(i.id) : i?.id, 80);
    const title = clip(i?.title, 80);
    if (!id || !title || ids.has(id)) continue;
    ids.add(id);
    items.push({ id, title, body: clip(i?.body, 120), href: sitePath(i?.href) });
  }
  const many = clip(raw.many, 60);
  return { n: Number.isFinite(n) && n > 0 ? Math.min(n, 999) : 0, items, many: many.includes('{n}') ? many : '' };
}

/**
 * Which of `items` to pop up, and what this browser has seen afterwards.
 * Only what arrived while someone was watching: if the last good check was
 * longer ago than `gap` (or there was none), everything is taken as seen,
 * silently. A PC opened in the morning shows the night's orders in its count,
 * not as a burst of pop-ups.
 */
export function freshItems(prev, items, now, gap) {
  const before = Array.isArray(prev?.ids) ? prev.ids : [];
  const known = new Set(before);
  const at = Number(prev?.at);
  const watching = Number.isFinite(at) && now >= at && now - at < gap;
  const pop = watching ? items.filter((i) => !known.has(i.id)) : [];
  const ids = items.map((i) => i.id);
  const kept = [...ids, ...before.filter((id) => !ids.includes(id))].slice(0, 200);
  return { pop, seen: { at: now, ids: kept } };
}

// ---------------------------------------------------------------------------
// the hub's sign-in: Firebase, or the demo
// ---------------------------------------------------------------------------

async function firebaseProvider() {
  const [{ initializeApp, getApps }, fa] = await Promise.all([
    import(`${SDK}/firebase-app.js`),
    import(`${SDK}/firebase-auth.js`),
  ]);
  // A NAMED app. Three of the apps load this same SDK build, so this page may
  // already hold their own default app; the hub's must not be mistaken for it.
  const app = getApps().find((a) => a.name === APP_NAME) ?? initializeApp(HUB_CONFIG, APP_NAME);
  const auth = fa.getAuth(app);
  await auth.authStateReady();

  const base = `https://firestore.googleapis.com/v1/projects/${HUB_CONFIG.projectId}/databases/(default)/documents`;
  // One read over REST, as the signed-in person: no second Firestore SDK on an app's page.
  async function read(path) {
    const stop = new AbortController();
    try {
      return await within(READ_MS, (async () => {
        const token = await auth.currentUser.getIdToken();
        const r = await fetch(`${base}/${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: stop.signal });
        if (r.status === 404) return null;
        if (!r.ok) throw Object.assign(new Error(`The hub answered ${r.status}`), { status: r.status, code: r.status === 403 ? 'permission-denied' : 'unavailable' });
        return decodeDoc(await r.json());
      })());
    } finally { stop.abort(); }
  }
  const current = () => (auth.currentUser ? { uid: auth.currentUser.uid, email: tidy(auth.currentUser.email) } : null);

  return {
    demo: false,
    app,
    auth,
    fa,
    joined: () => null,                    // the registry says which apps have joined
    current,
    signIn: async (email, password) => { await fa.signInWithEmailAndPassword(auth, String(email).trim(), password); return current(); },
    signOut: () => fa.signOut(auth),
    // Proves a password against the signed-in hub login, as a password change does first.
    confirm: (password) => fa.reauthenticateWithCredential(auth.currentUser, fa.EmailAuthProvider.credential(auth.currentUser.email, password)),
    changePassword: async (currentPassword, next) => {
      const user = auth.currentUser;
      // Firebase will not change a password on a stale sign-in: prove the current one first.
      await fa.reauthenticateWithCredential(user, fa.EmailAuthProvider.credential(user.email, currentPassword));
      await fa.updatePassword(user, next);
    },
    // Is this login still alive? Asking for a fresh token is what finds out.
    verify: async () => {
      if (!auth.currentUser) return 'gone';
      try { await auth.currentUser.getIdToken(true); return 'ok'; }
      catch (e) { return /network|timeout|unavailable/.test(String(e?.code ?? '').toLowerCase()) ? 'offline' : 'gone'; }
    },
    readPerson: (uid) => read(`directory/${uid}`),
    isMaster: async (uid) => {
      try { const d = await read('config/access'); return Array.isArray(d?.masters) && d.masters.includes(uid); }
      catch { return false; }             // the rules let only a master read it
    },
    readKey: (uid, project) => read(`keys/${uid}/p/${project}`),

    /**
     * Swap a password the person typed for their key, in ONE APP's project:
     * sign in there with it and change it. A Firebase app of its own, in
     * memory, so the app's own session on this page is never touched.
     */
    async swapPassword({ project, email, current, next }) {
      const { PROJECTS } = await import(here('../../js/registry.js'));
      const p = PROJECTS[project];
      if (!p) throw Object.assign(new Error('Not an app the hub knows'), { code: 'unknown-app' });
      const name = `stella-hub:link:${project}`;
      let a = getApps().find((x) => x.name === name);
      if (!a) {
        a = initializeApp(p.config, name);
        fa.initializeAuth(a, { persistence: fa.inMemoryPersistence });
        if (p.appCheck) {
          try {
            const ac = await import(`${SDK}/firebase-app-check.js`);
            ac.initializeAppCheck(a, { provider: new ac.ReCaptchaV3Provider(p.appCheck), isTokenAutoRefreshEnabled: true });
          } catch (e) { console.warn('[hub] App Check did not start:', e?.message ?? e); }
        }
      }
      const au = fa.getAuth(a);
      const c = await fa.signInWithEmailAndPassword(au, String(email).trim(), current);
      try { await fa.updatePassword(c.user, next); } finally { await fa.signOut(au).catch(() => {}); }
    },

    /** Note in the person's own record that they linked this app (a master's Accounts screen then checks it). */
    async markLinked(uid, project) {
      const now = new Date().toISOString();
      const mask = [`linked.\`${project}\``, 'at'].map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join('&');
      const r = await within(READ_MS, auth.currentUser.getIdToken().then((token) => fetch(`${base}/self/${uid}?${mask}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: { at: { stringValue: now }, linked: { mapValue: { fields: { [project]: { stringValue: now } } } } } }),
      })));
      if (!r.ok) throw Object.assign(new Error(`The hub answered ${r.status}`), { status: r.status });
    },
  };
}

// ---------------------------------------------------------------------------
// what it draws
// ---------------------------------------------------------------------------

const TAGS = 'div,span,p,h2,h3,form,label,input,button,a,ul,li,img,header,footer,section,nav';
const BLOCK = 'div,p,h2,h3,form,ul,li,header,footer,section,nav';

// The family's tokens (css/style.css and css/themes.css), under short names.
const CSS = `
.shub{all:initial;--g:#0e0a0a;--bg:#1c1c1b;--bg2:#333331;--sf:#282827;--bd:#454542;--bd2:#5e5e5a;--tx:#fff;--tx2:#d2d2ce;--tx3:#b0b0ab;
--ac:#af1f24;--act:#fff;--rt:#ff7369;--fc:#ea372e;--sb:#af1f24;--st:#fff;--tt:uppercase;--ts:.1em;--scrim:rgba(0,0,0,.55);--sh:0 12px 40px rgba(0,0,0,.5);--ok:#1f7a3a;--warn:#af1f24;
--cb:#ea372e;--ct:#fff;--ce:none;
--r:8px;--rl:11px;--ease:cubic-bezier(.23,1,.32,1);
--font:"Sweet Sans Pro","Sweet Sans",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
--head:"Friz Quadrata Pro","Friz Quadrata BT","Friz Quadrata",Georgia,serif;
font-family:var(--font);font-size:14.5px;line-height:1.4;color:var(--tx);color-scheme:dark;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%}
.shub[data-theme=workshop]{--g:#fff;--bg:#f5f4f0;--bg2:#eceae4;--sf:#fff;--bd:#d4d2c8;--bd2:#b8b6ac;--tx:#1a1a18;--tx2:#5a5a54;--tx3:#6f6f68;
--ac:#1a1a18;--act:#f5f4f0;--rt:#b91c1c;--fc:#2563eb;--sb:#eff6ff;--st:#1d4ed8;--tt:none;--ts:.02em;--scrim:rgba(26,26,24,.35);--sh:0 12px 40px rgba(0,0,0,.18);--ok:#15803d;--warn:#b91c1c;--r:6px;--rl:10px;color-scheme:light;
--cb:#fffbeb;--ct:#b45309;--ce:inset 0 0 0 1px #b45309}
.shub :is(${TAGS}){all:unset;box-sizing:border-box}
.shub :is(${BLOCK}){display:block}
.shub [hidden]{display:none!important}
.shub ::selection{background:var(--sb);color:var(--st)}
.shub :focus-visible{outline:2px solid var(--fc);outline-offset:2px}
.shub .shub-ico{fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;flex-shrink:0}

.shub .shub-screen{position:fixed;inset:0;z-index:2147483000;background:var(--g);overflow:auto;display:grid;place-items:center;padding:24px 16px}
.shub .shub-col{width:100%;max-width:352px;display:grid;gap:16px;justify-items:stretch}
.shub .shub-col.shub-card,.shub .shub-head{text-align:center}
.shub .shub-head{display:grid;gap:8px}
.shub .shub-mark{width:56px;height:56px;object-fit:contain;justify-self:center;display:block}
.shub .shub-place{font-family:var(--head);font-weight:700;font-size:19px;line-height:1.25;letter-spacing:var(--ts);text-transform:var(--tt);text-align:center;text-wrap:balance}
.shub .shub-title{font-family:var(--head);font-weight:700;font-size:19px;line-height:1.25;text-wrap:balance}
.shub .shub-say{color:var(--tx2);overflow-wrap:anywhere;text-wrap:pretty}
.shub .shub-form{display:grid;gap:12px}
.shub .shub-field{display:grid;gap:6px}
.shub .shub-label{font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:var(--tx3)}
.shub .shub-input{display:block;width:100%;height:36px;padding:0 12px;background:var(--bg);color:var(--tx);border:1px solid var(--bd);border-radius:var(--r);font-size:16px;caret-color:var(--fc)}
.shub .shub-input[aria-invalid=true]{border-color:var(--rt)}
.shub .shub-reveal-wrap{position:relative;display:block}
.shub .shub-reveal-wrap .shub-input{padding-right:64px}
.shub .shub-reveal-wrap .shub-input::-ms-reveal{display:none}
.shub .shub-reveal{position:absolute;right:4px;top:4px;height:28px;padding:0 10px;border-radius:calc(var(--r) - 2px);color:var(--tx3);font-size:13px;cursor:pointer}
.shub .shub-reveal:hover{color:var(--tx);background:var(--bg2)}
.shub .shub-err{color:var(--rt);font-size:13px;min-height:18px;overflow-wrap:anywhere}
.shub .shub-note{color:var(--tx3);font-size:13px;overflow-wrap:anywhere;text-wrap:pretty}
.shub .shub-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:36px;padding:0 14px;border-radius:var(--r);font-weight:600;cursor:pointer;border:1px solid var(--bd2);color:var(--tx2);text-align:center;white-space:nowrap;transition:background-color 120ms var(--ease),border-color 120ms var(--ease),transform 120ms var(--ease)}
.shub .shub-btn:hover{background:var(--bg);color:var(--tx)}
.shub .shub-btn.shub-primary{background:var(--ac);border-color:var(--ac);color:var(--act)}
.shub .shub-btn.shub-primary:hover{filter:brightness(1.12)}
/* Pressed: a step darker and a touch smaller, as the family's buttons are. */
.shub .shub-btn:active:not(:disabled){background:var(--bg2);transform:scale(.97)}
.shub .shub-btn.shub-primary:active:not(:disabled){background:var(--ac);filter:brightness(.94)}
.shub .shub-btn:disabled{cursor:default;color:var(--tx3);background:transparent;border-color:var(--bd);border-style:dashed;filter:none}
.shub .shub-link{justify-self:center;display:inline-flex;align-items:center;min-height:36px;padding:0 8px;color:var(--tx3);font-size:13px;cursor:pointer;border-radius:var(--r)}
.shub .shub-link:hover{color:var(--tx)}
.shub .shub-link:disabled{cursor:default;opacity:.6}
.shub .shub-acts{display:flex;flex-wrap:wrap;gap:8px}
.shub .shub-screen .shub-acts .shub-btn{flex:1 1 140px}

.shub .shub-scrim{position:fixed;inset:0;z-index:2147483001;background:var(--scrim);display:grid;place-items:center;padding:16px;overflow:auto}
.shub .shub-box{width:100%;max-width:440px;background:var(--sf);border:1px solid var(--bd);border-radius:var(--rl);box-shadow:var(--sh);padding:20px;display:grid;gap:14px}
.shub .shub-box .shub-title{font-size:16px;line-height:1.3}
.shub .shub-box .shub-form{gap:14px}
.shub .shub-hint{color:var(--tx3);font-size:13px}

.shub .shub-pop{position:fixed;z-index:2147483002;width:324px;max-width:calc(100vw - 16px);background:var(--sf);border:1px solid var(--bd);border-radius:var(--rl);box-shadow:var(--sh);padding:12px;transform-origin:var(--ox,100%) 0;animation:shub-pop 150ms var(--ease)}
.shub .shub-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:4px}
.shub .shub-app{display:grid;justify-items:center;align-content:start;gap:6px;padding:12px 4px 10px;min-height:84px;border-radius:var(--r);color:var(--tx2);cursor:pointer;text-align:center;font-size:13px;line-height:1.25;overflow-wrap:anywhere}
.shub .shub-app:hover{background:var(--bg);color:var(--tx)}
.shub .shub-app[aria-current=page]{background:var(--bg2);color:var(--tx);font-weight:600}
.shub .shub-app{position:relative}
.shub .shub-app-n{position:absolute;top:6px;left:calc(50% + 6px);min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--cb);color:var(--ct);box-shadow:var(--ce);font-size:11px;font-weight:700;line-height:18px;font-variant-numeric:tabular-nums;text-align:center}
.shub .shub-foot{display:flex;align-items:center;gap:10px;margin-top:8px;padding-top:10px;border-top:1px solid var(--bd)}
.shub .shub-who{flex:1;min-width:0;display:grid}
.shub .shub-who b{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.shub .shub-who span{color:var(--tx3);font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.shub .shub-home{display:inline-flex;align-items:center;gap:6px;height:36px;padding:0 10px;border-radius:var(--r);color:var(--tx2);cursor:pointer;font-weight:600;white-space:nowrap}
.shub .shub-home:hover{background:var(--bg);color:var(--tx)}
.shub .shub-sheet-scrim{position:fixed;inset:0;z-index:2147483001;background:var(--scrim);animation:shub-fade 200ms var(--ease)}

.shub .shub-toast{position:fixed;z-index:2147483003;left:50%;bottom:24px;transform:translateX(-50%);max-width:min(560px,calc(100vw - 32px));background:var(--ok);color:#fff;border-radius:var(--r);box-shadow:var(--sh);padding:10px 14px;font-weight:600;animation:shub-rise 200ms var(--ease)}
.shub .shub-toast.shub-warn{background:var(--warn)}

@keyframes shub-pop{from{opacity:0;transform:scale(.96)}}
@keyframes shub-fade{from{opacity:0}}
@keyframes shub-rise{from{opacity:0;transform:translate(-50%,8px)}}
@keyframes shub-sheet{from{transform:translateY(100%)}}
/* A refused value: the field shakes once, as well as turning red and saying why. */
@keyframes shub-shake{17%{transform:translateX(-10px)}33%{transform:translateX(10px)}50%{transform:translateX(-6px)}67%{transform:translateX(6px)}83%{transform:translateX(-3px)}}
.shub .shub-shake{animation:shub-shake 360ms cubic-bezier(.77,0,.175,1)}

@media (max-width:699px),(pointer:coarse){
  .shub .shub-input,.shub .shub-btn,.shub .shub-home{height:44px}
  .shub .shub-reveal{top:0;right:0;height:44px;padding:0 14px}
  .shub .shub-link{display:inline-flex;align-items:center;min-height:44px;padding:0 12px}
}
@media (max-width:699px){
  .shub .shub-pop{left:0!important;right:0;top:auto!important;bottom:0;width:auto;max-width:none;border-radius:var(--rl) var(--rl) 0 0;border-width:1px 0 0;padding:16px 12px calc(16px + env(safe-area-inset-bottom));animation:shub-sheet 260ms var(--ease)}
  .shub .shub-app{min-height:92px;font-size:14.5px}
}
@media (prefers-reduced-motion:reduce){
  .shub .shub-pop,.shub .shub-sheet-scrim,.shub .shub-toast,.shub .shub-shake{animation:none}
  .shub .shub-btn{transition:none}
}
`;

// One stroke weight on a 24 grid, as every icon in the family is drawn.
const ICONS = {
  board: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M9 9.5v10M14.5 9.5v10"/>',
  box: '<path d="M3.5 8 12 3.5 20.5 8v8L12 20.5 3.5 16z"/><path d="M3.5 8 12 12.5 20.5 8M12 12.5v8"/>',
  pencil: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/>',
  sheet: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  tool: '<path d="M14.5 6.5a4 4 0 0 0 5 5L11 20a2.1 2.1 0 0 1-3-3z"/><path d="m14.5 6.5 3-3"/>',
  home: '<path d="M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/>',
  app: '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/>',
};

/** Firebase's error codes are not sentences. Make them ones. */
function say(e) {
  const code = String(e?.code ?? '').toLowerCase();
  if (/invalid-credential|invalid-login|wrong-password|user-not-found|invalid-email|missing-password/.test(code)) return WRONG;
  if (code.includes('too-many-requests')) return 'Too many attempts. Wait a minute and try again.';
  if (/network|unavailable|timeout/.test(code) || /failed to fetch|load failed/i.test(String(e?.message ?? ''))) return 'No connection. Check the network and try again.';
  if (code.includes('user-disabled')) return 'That login has been disabled.';
  if (code.includes('weak-password')) return 'Firebase wants a stronger password than that.';
  if (code.includes('requires-recent-login')) return 'Sign out, sign in again, and then change it.';
  return 'That did not work. Try again.';
}

/** The implementation. hub.js calls this once and hands it the note's writers through `attach`. */
export function createImpl() {
  let ctx = null;                    // { writeUser, writeOut, note, hub } from hub.js
  let providerPromise = null;
  let registryPromise = null;
  let root = null;
  let inerted = [];
  let popover = null;

  const provider = () => (providerPromise ??= (HUB_CONFIG.apiKey
    ? within(START_MS, firebaseProvider())
    : import(here('../../js/fake.js')).then((m) => m.demoProvider())
  ).catch((e) => { providerPromise = null; throw e; }));
  const registry = () => (registryPromise ??= import(here('../../js/registry.js')).catch((e) => { registryPromise = null; throw e; }));

  // ------------------------------------------------------------------- drawing

  function h(tag, props = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  }

  /**
   * "Notify the admin": an email to the hub's admin (registry.js, ADMIN_CONTACT),
   * written for the person in their own mail app, naming the address and the
   * app. The hub sends nothing. On a device with no mail set up it does
   * nothing, and the person asks in person.
   */
  function notifyLink({ email = () => '', title = '', body = null, primary = false } = {}) {
    const a = h('a', { class: primary ? 'shub-btn shub-primary' : 'shub-link', hidden: true }, 'Notify the admin');
    let to = '';
    let hubName = '';
    const write = () => {
      const who = tidy(email());
      const what = !title || title === hubName ? 'the hub' : `${title} through the hub`;
      a.href = `mailto:${to}?subject=${encodeURIComponent(who ? `Hub login: ${who}` : 'Hub login')}`
        + `&body=${encodeURIComponent(body ?? `I can't sign in to ${what}${who ? ` as ${who}` : ''}. Could you check my hub login?`)}`;
    };
    registry().then((reg) => {
      if (!reg.ADMIN_CONTACT) return;
      to = reg.ADMIN_CONTACT;
      hubName = reg.HUB_NAME;
      write();
      a.hidden = false;
    }).catch(() => {});
    // The address typed may have changed since: written again as it is opened.
    a.addEventListener('click', () => { if (to) write(); });
    return a;
  }
  function icon(name, size = 22) {
    const t = document.createElement('template');
    t.innerHTML = `<svg class="shub-ico" viewBox="0 0 24 24" width="${size}" height="${size}" style="width:${size}px;height:${size}px" aria-hidden="true" focusable="false">${ICONS[name] ?? ICONS.app}</svg>`;
    return t.content.firstChild;
  }

  /** The one element everything is drawn under, wearing the host page's theme. */
  function mount() {
    if (!document.getElementById('shub-css')) document.head.append(h('style', { id: 'shub-css' }, CSS));
    if (!root?.isConnected) { root = h('div', { class: 'shub' }); document.body.append(root); }
    if (document.documentElement.dataset.theme === 'workshop') root.setAttribute('data-theme', 'workshop');
    else root.removeAttribute('data-theme');
    return root;
  }
  // While a full screen is up, nothing behind it can be reached by Tab or by a screen reader.
  function block() {
    for (const n of document.body.children) {
      if (n !== root && !n.hasAttribute('inert')) { n.setAttribute('inert', ''); inerted.push(n); }
    }
  }
  function unblock() { for (const n of inerted) n.removeAttribute('inert'); inerted = []; }

  function showScreen(node) {
    mount();
    root.querySelector('.shub-screen')?.remove();
    root.append(node);
    block();
  }
  function closeScreens() {
    root?.querySelector('.shub-screen')?.remove();
    unblock();
  }

  const mark = () => h('img', { class: 'shub-mark', src: new URL('../../images/brand/stella-icon.png', import.meta.url).href, alt: '', width: '56', height: '56' });
  const field = (label, control, id) => h('div', { class: 'shub-field' }, h('label', { class: 'shub-label', for: id }, label), control);
  function passwordInput(id, autocomplete) {
    const input = h('input', { class: 'shub-input', id, type: 'password', name: autocomplete === 'current-password' ? 'password' : id, autocomplete });
    const show = h('button', { class: 'shub-reveal', type: 'button', 'aria-controls': id }, 'Show');
    show.addEventListener('click', () => {
      const on = input.type === 'password';
      input.type = on ? 'text' : 'password';
      show.textContent = on ? 'Hide' : 'Show';
      input.focus();
    });
    return { input, wrap: h('div', { class: 'shub-reveal-wrap' }, input, show) };
  }

  /** A refused value: shake the field once (the password's box with its Show button). */
  function shake(input) {
    const n = input?.closest?.('.shub-reveal-wrap') ?? input;
    if (!n) return;
    n.classList.remove('shub-shake');
    void n.offsetWidth;                // start again if it is still shaking
    n.classList.add('shub-shake');
    n.addEventListener('animationend', () => n.classList.remove('shub-shake'), { once: true });
  }
  /** A button that is doing what it says: it says so, keeps its width, and cannot be pressed twice. */
  function working(button, label) {
    button.style.minWidth = `${button.offsetWidth}px`;
    button.disabled = true;
    button.textContent = label;
  }

  function toast(message, { warn = false, ms = 4000 } = {}) {
    mount();
    root.querySelector('.shub-toast')?.remove();
    const t = h('div', { class: `shub-toast${warn ? ' shub-warn' : ''}`, role: 'status' }, message);
    root.append(t);
    setTimeout(() => t.remove(), ms);
  }

  // ---------------------------------------------------------------- the person

  /**
   * Is this hub login a member? If so write the note: who they are and which
   * apps they have. A login with no directory entry, or a disabled one, is
   * nobody as far as the hub is concerned.
   */
  async function memberNote(user) {
    const p = await provider();
    const person = await p.readPerson(user.uid);
    if (!person || person.disabled === true) return null;
    const reg = await registry();
    const apps = reg.appsFromLinks(person.links, reg.PROJECTS, p.joined());
    const master = await p.isMaster(user.uid);
    ctx.writeUser({ uid: user.uid, email: user.email, name: person.name ?? '', apps, master });
    return { uid: user.uid, email: user.email };
  }

  /** The hub login on this device, or null. The note is refreshed when it does not match. */
  async function session() {
    const p = await provider();
    const user = p.current();
    if (!user) return null;
    const n = ctx.note();
    // Signed out in the note but not in Firebase (the sign-out never reached it): finish the job.
    if (n.kind === 'out') { try { await p.signOut(); } catch { /* next time */ } return null; }
    if (n.kind === 'user' && n.uid === user.uid) return user;
    if (await memberNote(user)) return user;
    try { await p.signOut(); } catch { /* next time */ }
    return null;
  }

  async function verify() {
    const p = await provider();
    const answer = await p.verify();
    if (answer !== 'ok') return answer;
    try { return (await memberNote(p.current())) ? 'ok' : 'gone'; }
    catch { return 'offline'; }
  }

  // ---------------------------------------------------------- sign-in screen

  /** Draw the sign-in screen and resolve once a hub MEMBER has signed in. It never rejects: it stays up. */
  function signInScreen({ title = '' } = {}) {
    return new Promise((resolve) => {
      let done = false;
      const email = h('input', { class: 'shub-input', id: 'shub-email', type: 'email', name: 'username', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false' });
      const pw = passwordInput('shub-pass', 'current-password');
      const err = h('p', { class: 'shub-err', id: 'shub-signin-err', role: 'alert' });
      const demoNote = h('p', { class: 'shub-note', hidden: true });
      const go = h('button', { class: 'shub-btn shub-primary', type: 'submit' }, 'Sign in');
      // NO RESET LINK (Pete, 27 Nov): Firebase's reset emails land in junk, and a
      // mail scanner can use the link up before the person opens it. A lost
      // password goes through the admin (Accounts, Make login again).
      const notify = notifyLink({ email: () => email.value, title });
      // THE HEADING NAMES THE APP, NOT THE HUB (Pete, 11 Dec): this is everyone's
      // sign-in, and some people only ever meet it on their one app and have no
      // hub to go to. On the hub page itself (no title, or the hub's own name
      // from a hub page older than this core) it is just "Sign in".
      const plain = !title || title === 'this app';
      const place = h('h2', { class: 'shub-place', id: 'shub-signin-title' }, plain ? 'Sign in' : `Sign in to ${title}`);
      const form = h('form', { class: 'shub-form', novalidate: true },
        field('Email', email, 'shub-email'), field('Password', pw.wrap, 'shub-pass'), err, go, notify, demoNote);
      const screen = h('div', { class: 'shub-screen', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'shub-signin-title' },
        h('div', { class: 'shub-col' }, mark(), place, form));

      const fail = (message, at) => {
        err.textContent = message;
        for (const i of [email, pw.input]) { i.removeAttribute('aria-invalid'); i.removeAttribute('aria-describedby'); }
        if (at) { at.setAttribute('aria-invalid', 'true'); at.setAttribute('aria-describedby', 'shub-signin-err'); at.focus(); shake(at); }
      };
      const busy = (on) => { go.disabled = on; go.textContent = on ? 'Signing in…' : 'Sign in'; };
      for (const i of [email, pw.input]) i.addEventListener('input', () => { if (err.textContent) fail(''); });

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (done || go.disabled) return;
        fail('');
        if (!email.value.trim()) return fail('Enter your email address.', email);
        if (!pw.input.value) return fail('Enter your password.', pw.input);
        busy(true);
        try {
          const p = await provider();
          const user = await within(SIGN_IN_MS, p.signIn(email.value, pw.input.value));
          const member = await memberNote(user);
          if (!member) {
            await p.signOut().catch(() => {});
            pw.input.value = '';
            busy(false);
            return fail('That login is not set up yet: notify the admin.', email);
          }
          done = true;                 // the screen stays, busy, until the app is in or a card replaces it
          resolve(member);
        } catch (e2) {
          busy(false);
          const words = say(e2);
          // With no login in the hub at all, Firebase answers exactly as for a
          // wrong password and will not say which, so the words cover both.
          // "Your login", not "your hub login": not everyone here knows the hub.
          fail(words === WRONG ? `${WRONG} If the password is right, your login may not be set up yet: notify the admin.` : words, pw.input);
        }
      });

      showScreen(screen);
      registry().then((reg) => { if (title === reg.HUB_NAME) place.textContent = 'Sign in'; }).catch(() => {});
      provider().then((p) => {
        if (!p.demo || done) return;
        demoNote.textContent = 'Demo. Sign in as alex@example.test, password demo.';
        demoNote.hidden = false;
      }).catch(() => {});
      email.focus();
    });
  }

  // ------------------------------------------------------------------- cards

  /** A full-screen message with a way on: no access, a link that needs repairing, or no connection. */
  function card(kind, { title = 'this app', user = null } = {}) {
    const n = ctx.note();
    const addr = n.kind === 'user' ? n.email : (user?.email ?? '');
    const who = addr || 'This login';
    const words = {
      none: [`No access to ${title}`, `${who} has no role there. An admin can give it one.`],
      broken: [`${title} needs relinking`, `The link between ${who} and ${title} has stopped working. An admin can relink it.`],
      unreachable: ['The hub cannot be reached', 'Check the connection, then try again.'],
    }[kind] ?? ['Something went wrong', 'Try again.'];
    const acts = h('div', { class: 'shub-acts' });
    let notify = null;
    if (kind === 'unreachable') {
      acts.append(h('button', { class: 'shub-btn shub-primary', type: 'button', onclick: () => location.reload() }, 'Try again'));
      // When the device is back online, so is this page: nobody has to find the button.
      window.addEventListener('online', () => location.reload(), { once: true });
    } else {
      const home = h('a', { class: 'shub-btn shub-primary', href: new URL('../../', import.meta.url).pathname }, 'Open the hub');
      const out = h('button', { class: 'shub-btn', type: 'button' }, 'Sign out');
      out.addEventListener('click', async () => { working(out, 'Signing out…'); await ctx.hub.signOut(); location.reload(); });
      acts.append(home, out);
      notify = notifyLink({ email: () => addr, title });
    }
    const heading = h('h2', { class: 'shub-title', id: 'shub-card-title' }, words[0]);
    showScreen(h('div', { class: 'shub-screen', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'shub-card-title' },
      h('div', { class: 'shub-col shub-card' }, mark(), heading, h('p', { class: 'shub-say' }, words[1]), acts, notify)));
    acts.firstChild.focus();
  }

  // ------------------------------------------------- link your existing login

  /**
   * The key for this app was refused: the person's login there is still the
   * one they had before the hub, or a reset email changed its password. They
   * put it right themselves, once: their current password for the app is
   * swapped for the key the hub holds, and from then on the hub signs them in.
   * Resolves true once done. It stays up until then (or they sign out).
   */
  function linkScreen({ title = 'this app', project, user }) {
    return new Promise((resolve) => {
      let done = false;
      const n = ctx.note();
      const email = n.kind === 'user' ? n.email : (user?.email ?? '');
      const who = h('input', { type: 'email', name: 'username', autocomplete: 'username', value: email, hidden: true });
      const pw = passwordInput('shub-link-pass', 'current-password');
      const err = h('p', { class: 'shub-err', id: 'shub-link-err', role: 'alert' });
      const go = h('button', { class: 'shub-btn shub-primary', type: 'submit' }, 'Link login');
      const lost = h('button', { class: 'shub-link', type: 'button' }, "I don't know it");
      const form = h('form', { class: 'shub-form', novalidate: true }, who, field(`${title} password`, pw.wrap, 'shub-link-pass'), err, go, lost);
      const lede = h('p', { class: 'shub-say' }, `Type your current ${title} password once. After that you are signed in to it with this login.`);
      // The person's whole answer is the admin (Pete, 27 Nov). What the admin
      // then does (delete the old login in its console, Check link in Accounts)
      // is theirs to know, in SETUP.md, not this screen's to say.
      const ask = notifyLink({
        email: () => email, title, primary: true,
        body: `I don't know my old ${title} password, so I can't link it to the hub${email ? ` (${email})` : ''}. Could you reset it?`,
      });
      const help = h('div', { class: 'shub-form', hidden: true },
        h('p', { class: 'shub-say' }, `Ask the admin to reset your ${title} password. Until then you stay signed out here.`),
        ask,
        h('button', { class: 'shub-link', type: 'button', onclick: () => { help.hidden = true; form.hidden = false; lede.hidden = false; pw.input.focus(); } }, 'Back'));
      const screen = h('div', { class: 'shub-screen', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'shub-link-title' },
        h('div', { class: 'shub-col' }, mark(), h('div', { class: 'shub-head' }, h('h2', { class: 'shub-title', id: 'shub-link-title' }, `Link your ${title} login`), lede), form, help));

      const fail = (message) => {
        err.textContent = message;
        if (message) { pw.input.setAttribute('aria-invalid', 'true'); pw.input.setAttribute('aria-describedby', 'shub-link-err'); pw.input.focus(); shake(pw.input); }
        else pw.input.removeAttribute('aria-invalid');
      };
      const busy = (on) => { go.disabled = on; go.textContent = on ? 'Linking…' : 'Link login'; };
      pw.input.addEventListener('input', () => { if (err.textContent) fail(''); });
      lost.addEventListener('click', () => { form.hidden = true; lede.hidden = true; help.hidden = false; (ask.hidden ? help.querySelector('button') : ask).focus(); });
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (done || go.disabled) return;
        if (!pw.input.value) return fail(`Type your ${title} password.`);
        busy(true);
        try {
          const p = await provider();
          const key = await p.readKey(user.uid, project);
          if (!key?.k) { busy(false); return fail('This login has no key for that app now. Ask an admin.'); }
          await within(SIGN_IN_MS, p.swapPassword({ project, email: key.email || email, current: pw.input.value, next: key.k }));
          try { await p.markLinked(user.uid, project); } catch (e2) { console.warn('[hub] could not note the link:', e2?.message ?? e2); }
          done = true;                 // stays up, busy, until the app is in
          resolve(true);
        } catch (e2) {
          busy(false);
          const code = String(e2?.code ?? '').toLowerCase();
          if (/invalid-credential|invalid-login|wrong-password|user-not-found/.test(code)) fail(`That is not your ${title} password.`);
          else if (code.includes('user-disabled')) fail(`That ${title} login has been switched off. Ask an admin.`);
          else fail(say(e2));
        }
      });
      showScreen(screen);
      pw.input.focus();
    });
  }

  // --------------------------------------------------------- password dialog

  /** Change the hub password: the current one, the new one twice. Resolves true when it was changed. */
  function passwordDialog() {
    return new Promise((resolve) => {
      mount();
      const last = document.activeElement;
      const n = ctx.note();
      const cur = passwordInput('shub-pw-cur', 'current-password');
      const next = passwordInput('shub-pw-new', 'new-password');
      const again = passwordInput('shub-pw-again', 'new-password');
      const err = h('p', { class: 'shub-err', id: 'shub-pw-err', role: 'alert' });
      const save = h('button', { class: 'shub-btn shub-primary', type: 'submit' }, 'Change password');
      const cancel = h('button', { class: 'shub-btn', type: 'button' }, 'Cancel');
      // The address, hidden, so a password manager files the new password under the right login.
      const user = h('input', { type: 'email', name: 'username', autocomplete: 'username', value: n.kind === 'user' ? n.email : '', hidden: true });
      const form = h('form', { class: 'shub-form', novalidate: true },
        user,
        field('Current password', cur.wrap, 'shub-pw-cur'),
        h('div', { class: 'shub-field' }, h('label', { class: 'shub-label', for: 'shub-pw-new' }, 'New password'), next.wrap,
          h('p', { class: 'shub-hint', id: 'shub-pw-hint' }, `At least ${MIN_PASSWORD} characters.`)),
        field('New password, again', again.wrap, 'shub-pw-again'),
        err, h('div', { class: 'shub-acts' }, save, cancel));
      next.input.setAttribute('aria-describedby', 'shub-pw-hint');
      const box = h('div', { class: 'shub-box', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'shub-pw-title' },
        h('h2', { class: 'shub-title', id: 'shub-pw-title' }, 'Change password'), form);
      const scrim = h('div', { class: 'shub-scrim' }, box);

      const close = (changed) => {
        scrim.remove();
        document.removeEventListener('keydown', onKey, true);
        if (!root.querySelector('.shub-screen')) unblock();
        last?.focus?.();
        resolve(changed);
      };
      const fields = [cur.input, next.input, again.input];
      const fail = (message, at) => {
        err.textContent = message;
        for (const i of fields) { i.removeAttribute('aria-invalid'); if (i !== next.input) i.removeAttribute('aria-describedby'); }
        if (at) { at.setAttribute('aria-invalid', 'true'); if (at !== next.input) at.setAttribute('aria-describedby', 'shub-pw-err'); at.focus(); shake(at); }
      };
      for (const i of fields) i.addEventListener('input', () => i.removeAttribute('aria-invalid'));
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); }
        if (e.key === 'Tab') {
          const f = [...box.querySelectorAll('input:not([hidden]),button')].filter((x) => !x.disabled);
          if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
          else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
        }
      };
      cancel.addEventListener('click', () => close(false));
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        fail('');
        if (!cur.input.value) return fail('Type the current password first.', cur.input);
        if (next.input.value.length < MIN_PASSWORD) return fail(`The new password needs at least ${MIN_PASSWORD} characters.`, next.input);
        if (next.input.value !== again.input.value) return fail('The two new passwords are not the same.', again.input);
        if (next.input.value === cur.input.value) return fail('That is the current password.', next.input);
        working(save, 'Changing password…');
        cancel.disabled = true;
        try {
          await (await provider()).changePassword(cur.input.value, next.input.value);
          close(true);
          toast('Password changed. Use the new one from now on.');
        } catch (e2) {
          save.disabled = false;
          save.textContent = 'Change password';
          save.style.minWidth = '';
          cancel.disabled = false;
          fail(say(e2) === 'Wrong email or password.' ? 'The current password is not right.' : say(e2), cur.input);
        }
      });

      root.append(scrim);
      block();
      document.addEventListener('keydown', onKey, true);
      cur.input.focus();
    });
  }

  // ------------------------------------------------------------ app switcher

  function closeSwitcher({ refocus = true } = {}) {
    if (!popover) return;
    const { node, scrim, button, onKey, onDown } = popover;
    node.remove();
    scrim?.remove();
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('pointerdown', onDown, true);
    button.setAttribute('aria-expanded', 'false');
    if (refocus) button.focus();
    popover = null;
  }

  /** The grid of this login's apps, under the button that opened it; a sheet from the bottom on a phone. */
  async function openSwitcher(button, { current = null } = {}) {
    if (popover) { closeSwitcher(); return; }
    const n = ctx.note();
    if (n.kind !== 'user') return;
    // From the note and the registry alone. The hub's sign-in is needed only in
    // the demo, which has its own list of joined apps: starting Firebase re-checks
    // the login with Google, and the menu used to wait half a second for that on
    // the first press of every page (25 Nov).
    const [reg, p] = await Promise.all([registry(), HUB_CONFIG.apiKey ? null : provider().catch(() => null)]);
    if (popover) return;               // pressed twice while the menu's code was loading
    const tiles = reg.tilesFor(n.apps, { master: n.master, current, joined: p?.joined() ?? null, demo: Boolean(p?.demo) });
    mount();

    // Each app's own count on its icon, the app this page belongs to included.
    const counts = ctx.counts?.() ?? {};
    const links = tiles.map((t) => {
      const c = counts[t.id] ?? 0;
      return h('a', {
        class: 'shub-app', href: t.href, title: t.title, 'aria-current': t.current ? 'page' : null,
        'aria-label': c ? `${t.title}, ${c} waiting` : null,
      }, icon(t.icon, 24), c ? h('span', { class: 'shub-app-n', 'aria-hidden': 'true' }, c > 99 ? '99+' : String(c)) : null, h('span', {}, t.short));
    });
    const home = h('a', { class: 'shub-home', href: new URL('../../', import.meta.url).pathname }, icon('home', 18), 'The hub');
    const node = h('div', { class: 'shub-pop', role: 'dialog', 'aria-label': 'Apps' },
      h('nav', { class: 'shub-grid', 'aria-label': 'Your apps' }, links),
      h('div', { class: 'shub-foot' },
        h('div', { class: 'shub-who' }, n.name ? h('b', {}, n.name) : null, h('span', {}, n.email)),
        home));

    const phone = window.matchMedia('(max-width: 699px)').matches;
    const scrim = phone ? h('div', { class: 'shub-sheet-scrim' }) : null;
    if (scrim) root.append(scrim);
    root.append(node);
    if (!phone) {
      // Under the button, its right edge on the button's, kept on screen.
      const r = button.getBoundingClientRect();
      const w = node.offsetWidth;
      const left = Math.min(Math.max(8, r.right - w), window.innerWidth - w - 8);
      node.style.left = `${left}px`;
      node.style.top = `${Math.min(r.bottom + 6, window.innerHeight - node.offsetHeight - 8)}px`;
      node.style.setProperty('--ox', `${Math.round(((r.left + r.width / 2 - left) / w) * 100)}%`);
    }

    const stops = [...links, home];
    const onKey = (e) => {
      const i = stops.indexOf(document.activeElement);
      const go = (j) => { e.preventDefault(); stops[(j + stops.length) % stops.length].focus(); };
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSwitcher(); }
      else if (e.key === 'ArrowRight') go(i + 1);
      else if (e.key === 'ArrowLeft') go(i - 1);
      else if (e.key === 'ArrowDown') go(i < 0 ? 0 : Math.min(i + 3, stops.length - 1));
      else if (e.key === 'ArrowUp') go(i < 0 ? 0 : Math.max(i - 3, 0));
      else if (e.key === 'Home') go(0);
      else if (e.key === 'End') go(stops.length - 1);
      else if (e.key === 'Tab') {
        if (e.shiftKey && i <= 0) go(stops.length - 1);
        else if (!e.shiftKey && i === stops.length - 1) go(0);
      }
    };
    const onDown = (e) => { if (!node.contains(e.target) && !button.contains(e.target)) closeSwitcher({ refocus: false }); };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    button.setAttribute('aria-expanded', 'true');
    popover = { node, scrim, button, onKey, onDown };
    (links.find((a) => a.getAttribute('aria-current')) ?? links[0] ?? home).focus();
  }

  /** Hub.confirmPassword: true or false for the person signed in to the hub here; throws only when it cannot be asked. */
  async function confirmPassword(password) {
    const p = await provider();
    if (!p.current() || !password) return false;
    try {
      await within(SIGN_IN_MS, p.confirm(password));
      return true;
    } catch (e) {
      if (/invalid-credential|invalid-login|wrong-password|user-mismatch|missing-password/.test(String(e?.code ?? '').toLowerCase())) return false;
      throw e;
    }
  }

  // ---------------------------------------------------------- counts, pop-ups
  //
  // ONE TAB PER BROWSER CHECKS. Every Stella app is on the same site, so they
  // share one lock (navigator.locks): on a desk PC the tab holding it asks each
  // app that offers a count, every countEvery minutes, and writes the answers
  // where every tab draws them from (hub.js). A tab coming on screen while the
  // checker has been quiet for TAKE_OVER (Edge puts background tabs to sleep)
  // takes the lock over. A phone or an iPad holds no lock and runs no timer:
  // it asks when a page opens or comes back on screen, at most every
  // PHONE_EVERY, and never pops up (iOS has no pop-ups for a web page).
  //
  // ASKING AN APP is what the hub page does for a card: the person's key, a
  // sign-in to that app's project in memory (the page's own session is never
  // touched), Firestore Lite, and the app's own count(). Nothing is asked of a
  // login whose role the app does not count, so the floor costs nothing.

  const MIN = 60 * 1000;
  const COUNT_MS = 15000;             // one app's count, its sign-in included
  const PHONE_EVERY = 5 * MIN;
  const TAKE_OVER = 3 * MIN;
  const DEMO_EVERY = 10000;           // the demo checks every ten seconds, to be watched
  const LOCK = 'stella.hub.counts';
  const POPUPS = 'stella.hub.popups'; // 'off' on a PC whose person said no (the hub's cog menu)
  const SEEN = (uid) => `stella.hub.seen.${uid}`;

  let counting = false;
  let leading = false;
  let queued = false;
  let busy = false;
  let timer = null;
  let lastRun = 0;
  let every = MIN;
  const mods = new Map();             // project -> its card module (or null: no count there)
  const lines = new Map();            // project -> { uid, refused, pauseUntil, warned }

  const local = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* a private window keeps nothing */ } },
  };

  /** A desk PC: a mouse, and not an iPad (which says it is a Mac). */
  function onDesk() {
    try {
      const ipad = navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent);
      return !ipad && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    } catch { return false; }
  }

  /** The apps this person has a count in, with each one's module: [{ t, mod, every }]. */
  async function counted(n) {
    const reg = await registry();
    const demo = !HUB_CONFIG.apiKey;
    const p = demo ? await provider() : null;
    const out = [];
    for (const t of reg.tilesFor(n.apps, { master: n.master, joined: p?.joined() ?? null, demo })) {
      if (!t.joined || t.own) continue;
      let mod = mods.get(t.id);
      if (mod === undefined) {
        try {
          mod = demo
            ? ((await import(here('../../js/fake.js'))).DEMO_COUNTS?.[t.id] ?? null)
            : (reg.PROJECTS[t.id]?.card ? await import(reg.PROJECTS[t.id].card) : null);
          mods.set(t.id, mod);
        } catch { continue; }          // its file could not be fetched: next time
      }
      if (typeof mod?.count !== 'function') continue;
      if (Array.isArray(mod.countFor) && !mod.countFor.includes(t.role)) continue;
      out.push({ t, mod, every: Math.min(15, Math.max(1, Math.round(Number(mod.countEvery) || 1))) });
    }
    return out;
  }

  /** That app's database, signed in as this person with their key, in memory. */
  async function appDb(t, n, line) {
    const [{ initializeApp, getApps }, fa, fs, reg, p] = await Promise.all([
      import(`${SDK}/firebase-app.js`), import(`${SDK}/firebase-auth.js`), import(`${SDK}/firebase-firestore-lite.js`), registry(), provider(),
    ]);
    if (p.current()?.uid !== n.uid) throw Object.assign(new Error('Not signed in to the hub in this browser'), { code: 'no-hub' });
    const name = `stella-hub:count:${t.id}`;
    let a = getApps().find((x) => x.name === name);
    if (!a) {
      a = initializeApp(reg.PROJECTS[t.id].config, name);
      fa.initializeAuth(a, { persistence: fa.inMemoryPersistence });
    }
    const au = fa.getAuth(a);
    if (au.currentUser && line.uid !== n.uid) await fa.signOut(au);   // somebody else signed in here since
    if (!au.currentUser) {
      const k = await p.readKey(n.uid, t.id);
      if (!k?.k) { line.refused = true; throw Object.assign(new Error('No key for that app'), { code: 'not-linked' }); }
      let last = null;
      for (const password of [k.k, k.next]) {
        if (!password) continue;
        try { await within(SIGN_IN_MS, fa.signInWithEmailAndPassword(au, tidy(k.email) || n.email, password)); last = null; break; }
        catch (e) { last = e; if (unsure(e)) throw e; }
      }
      // Refused: left alone until the page is opened again, so Firebase never locks the person out.
      if (last || !au.currentUser) { line.refused = true; throw last ?? new Error('Refused'); }
      line.uid = n.uid;
    }
    return { db: fs.getFirestore(a), fs };
  }

  /**
   * Ask every app with a count once, store the answers, and pop up what is
   * new. `pops` only on a desk PC. Returns how long until the next check.
   */
  async function checkCounts({ pops = false } = {}) {
    if (busy) return every;
    const n = ctx.note();
    if (n.kind !== 'user') return every;
    busy = true;
    const demo = !HUB_CONFIG.apiKey;
    try {
      const list = await counted(n);
      const prev = ctx.countsDoc?.() ?? { apps: {} };
      const now = Date.now();
      let seen = {};
      try { seen = JSON.parse(local.get(SEEN(n.uid)) ?? '{}') ?? {}; } catch { seen = {}; }
      const apps = {};
      const popping = [];
      await Promise.all(list.map(async ({ t, mod, every: mins }) => {
        const line = lines.get(t.id) ?? {};
        lines.set(t.id, line);
        if (line.uid && line.uid !== n.uid) { line.refused = false; line.pauseUntil = 0; }
        const keep = () => { if (prev.apps?.[t.id]) apps[t.id] = prev.apps[t.id]; };   // its last count, until it goes stale
        if (line.refused || (line.pauseUntil && now < line.pauseUntil)) { keep(); return; }
        try {
          const got = tidyCount(await within(COUNT_MS, (async () => {
            const io = demo ? {} : await appDb(t, n, line);
            return mod.count({ ...io, email: n.email, role: t.role });
          })()));
          if (!got) throw new Error('Its count gave nothing the hub can use');
          apps[t.id] = { n: got.n, at: now };
          if (!pops) return;
          const fresh = freshItems(seen[t.id], got.items, now, demo ? 3 * DEMO_EVERY : Math.max(10, mins * 2 + 1) * MIN);
          seen[t.id] = fresh.seen;
          if (fresh.pop.length) popping.push({ t, items: fresh.pop, many: got.many });
        } catch (e) {
          if (String(e?.code ?? '').includes('too-many')) line.pauseUntil = now + 30 * MIN;
          keep();
          if (!line.warned) { line.warned = true; console.warn(`[hub] ${t.title}: its count could not be read.`, e?.message ?? e); }
        }
      }));
      every = demo ? DEMO_EVERY : (list.length ? Math.min(...list.map((x) => x.every)) * MIN : 5 * MIN);
      // Written even when nothing counts: `at` tells the other tabs this one is still checking, and `every` how often.
      ctx.writeCounts({ v: 1, uid: n.uid, at: now, every, apps });
      if (pops) {
        local.set(SEEN(n.uid), JSON.stringify(seen));
        for (const x of popping) popUp(x);
      }
      return every;
    } finally {
      busy = false;
      lastRun = Date.now();
    }
  }

  /** Is this page one of that app's own? Then a pop-up for it just brings this tab forward. */
  function onAppPage(t) {
    try {
      const home = new URL(t.href, location.origin);
      if (home.pathname.startsWith('/lab/')) return new URLSearchParams(location.search).get('app') === t.id;   // the demo's stand-in
      const root = home.pathname.replace(/[^/]*$/, '');
      return root !== '/' && location.pathname.startsWith(root);
    } catch { return false; }
  }

  /** Is a pop-up allowed here? Edge's permission, and the person has not turned them off on this PC. */
  const popupsOn = () => typeof Notification === 'function' && Notification.permission === 'granted' && local.get(POPUPS) !== 'off';

  /** One pop-up per new item; three or more at once, one for them all. A click opens the app at the item. */
  function popUp({ t, items, many }) {
    if (!popupsOn()) return;
    const icon = new URL('../../images/brand/stella-icon.png', import.meta.url).href;
    const show = (title, body, href, tag) => {
      try {
        const pop = new Notification(title, { body, tag, icon });
        pop.onclick = (e) => {
          e?.preventDefault?.();
          window.focus();
          if (!onAppPage(t)) window.open(href || t.href, '_blank');
          pop.close();
        };
      } catch { /* a browser that only lets a service worker pop up: none here */ }
    };
    if (items.length >= 3) {
      // One line each for the first two, then how many more: the title already says what they are.
      const lines = items.slice(0, 2).map((i) => i.body || i.title);
      lines.push(items.length > 3 ? `and ${items.length - 2} more` : (items[2].body || items[2].title));
      show(many ? many.replace('{n}', String(items.length)) : `${items.length} new in ${t.title}`,
        lines.join('\n'), t.href, `stella-hub:${t.id}:many`);
    } else {
      for (const i of items) show(i.title, i.body, i.href, `stella-hub:${t.id}:${i.id}`);
    }
  }

  async function tick() {
    clearTimeout(timer);
    timer = null;
    if (!leading) return;
    let wait = every;
    try { wait = await checkCounts({ pops: true }); } catch { wait = every; }
    if (leading) timer = setTimeout(tick, wait);
  }

  /** Wait in line for the lock, or (`steal`) take it from a tab that has gone quiet. */
  function lead(steal) {
    if (!steal && queued) return;
    if (!steal) queued = true;
    navigator.locks.request(LOCK, { steal }, () => {
      if (!steal) queued = false;
      if (leading) return undefined;  // already the checker: let this one go
      leading = true;
      tick();
      return new Promise(() => {});   // held for as long as this tab is open
    }).catch((e) => {
      if (!steal) queued = false;
      // Taken over by a tab on screen: stop, and wait in line again.
      if (e?.name === 'AbortError' && leading) { leading = false; clearTimeout(timer); timer = null; }
      lead(false);
    });
  }

  /** Start looking after the counts on this page. Once per page; hub.js calls it when the page is idle. */
  function watchCounts() {
    if (counting || typeof window === 'undefined') return;
    counting = true;
    const doc = () => ctx.countsDoc?.() ?? null;
    const age = () => Date.now() - (doc()?.at ?? 0);
    // Quiet for longer than this, the checker has gone (closed, or asleep): its next tick would have come long before.
    const gone = () => Math.max(HUB_CONFIG.apiKey ? TAKE_OVER : 3 * DEMO_EVERY, 2 * (doc()?.every ?? 0) + MIN);
    if (!onDesk() || !navigator.locks) {
      const maybe = () => { if (age() > (HUB_CONFIG.apiKey ? PHONE_EVERY : DEMO_EVERY)) checkCounts().catch(() => {}); };
      maybe();
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') maybe(); });
      return;
    }
    lead(false);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      if (leading) { if (Date.now() - lastRun > 30000) tick(); return; }
      if (age() > gone()) lead(true);
    });
  }

  // ---------------------------------------------------------------------- api

  return {
    attach(context) { ctx = context; },
    watchCounts,
    /** For the hub page's demo and its tests: one check now. */
    checkCounts,
    /** Is this the tab that checks the counts? (For looking at it from the console.) */
    checking: () => leading,
    popupsOn,
    confirmPassword,
    session,
    signInScreen,
    readKey: async (uid, project) => (await provider()).readKey(uid, project),
    verify,
    signOut: async () => { closeSwitcher({ refocus: false }); await (await provider()).signOut(); },
    passwordDialog,
    card,
    linkScreen,
    closeScreens,
    openSwitcher,
    /** Fetch what the switcher draws from, ahead of the first press. Never the sign-in. */
    warm: () => registry().then(() => {}, () => {}),
    /** Has this project joined (registry.js)? The demo keeps its own list. Throws when it cannot be read. */
    isJoined: async (project) => {
      if (!HUB_CONFIG.apiKey) return Boolean((await provider()).joined?.()?.[project]);
      return Boolean((await registry()).PROJECTS[project]?.joined);   // no Firebase loaded for this
    },
    toast,
    /** For the hub page: the sign-in behind all this, the registry, and whether this is the demo. */
    provider,
    registry,
    config: HUB_CONFIG,
    isDemo: () => !HUB_CONFIG.apiKey,
    /** Write the note again from the directory: after a master changes their own apps. */
    refresh: async () => { const p = await provider(); const u = p.current(); return u ? memberNote(u) : null; },
  };
}
