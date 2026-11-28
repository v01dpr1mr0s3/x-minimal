import css from './base.css?inline';
import classicCss from './classic.css?inline';
import nextCss from './next.css?inline';
import chatCss from './chat.css?inline';
import callsCss from './calls.css?inline';
import { DEFAULTS, KEY, sanitize, type Settings } from '../../lib/settings';
import { mountUi, type HomeFeed, type Person, type PinnedList, type Ui } from './ui';
import { capture, issueUrl } from './capture';
import { measure, timed } from './perf';
import { checkStyles } from './check';

// x–minimal runs at document_start so the first frame is already restyled: the
// stylesheet and html[data-rx-*] go in before X paints, from a localStorage
// mirror of the settings; chrome.storage then confirms them.
//
// x.com currently serves two apps. Signed out (and for some accounts) it is the
// new Tailwind app, themed through --x-* tokens; other signed-in accounts still
// get the classic React Native Web app (#react-root, data-testid). The page
// says which via html[data-rx-app="next" | "classic"], and the stylesheets
// are gated on it.

type App = 'next' | 'classic';
const PINNED_KEY = 'rx:pinnedLists';

export default defineContentScript({
  matches: ['https://x.com/*', 'https://twitter.com/*', 'https://pro.x.com/*'],
  runAt: 'document_start',
  main() {
    const html = document.documentElement;
    let s: Settings = readMirror();
    // Turning x–minimal on marks the page already open (see kick, below).
    let kick: () => void = () => {};
    let wasOn = s.enabled;
    let ui: Ui | null = null;
    let app: App | null = null;
    let href = '';
    let route = '';
    // "auto" is the system's light or dark (X on the web has no such setting
    // of its own, so following X meant auto never changed anything).
    const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
    const ground = (): 'ink' | 'paper' => (s.ground === 'auto' ? (systemDark.matches ? 'ink' : 'paper') : s.ground);
    systemDark.addEventListener('change', () => {
      if (s.ground === 'auto') applyGround();
    });
    let homeOpened = false; // home has been put on its opening tab (see holdHomeTab)
    let lastPop = 0;
    let xTheme: string | null = null; // what X itself asked for, while we force one
    let forcing = false;
    let pinnedLists: PinnedList[] = readPinnedMirror();
    let livePinnedSeen = false;
    let activeHomeFeed: HomeFeed | null = null;
    let pendingFeed: HomeFeed | null = null;
    let pendingFeedAt = 0;
    let lastFeedClick = 0;
    let emptyPinnedSince = 0;

    // ── Style and fonts ──────────────────────────────────────────────────────
    // Two sheets. The base (faces, tokens) is always on, so ⌘K can draw with
    // x–minimal off. The rest is one sheet, switched as a whole; classic's
    // rules join it only once the classic app is detected. No rule carries an
    // html[data-rx] gate: that gate made every matching rule walk to the root.
    // Split at the `rx-gate { … }` marker rule (a comment would not survive minification).
    const gate = /rx-gate\s*\{[^}]*\}/.exec(css);
    const GATE = gate ? gate.index : css.length;
    const GATED = gate ? css.slice(gate.index + gate[0].length) : '';
    const style = document.createElement('style');
    style.id = 'x-minimal';
    style.textContent = css.slice(0, GATE);
    html.append(style);
    // x–minimal is not one sheet but a row of them, in source order, each
    // tagged with the group its rules belong to: base, one route, the other
    // app, the composer. Only the groups this page needs are switched on.
    // A rule that ends in a plain div or span is tried against every element
    // X draws while you scroll, so rules for settings, lists or explore were
    // costing the home feed frames they could never use.
    const sheets = document.createElement('rx-sheets');
    sheets.id = 'x-minimal-sheets';
    type Run = { group: string; el: HTMLStyleElement; parts: Part[]; text: string };
    let runs: Run[] = [];
    let composerOn = false;
    // Signed out, x–minimal stands aside on every page: the landing and sign-in
    // pages have no column to restyle (the rail was drawn over them), and the
    // rail's notifications, chat, bookmarks and write lead nowhere without an
    // account. X sets the twid cookie only for a signed-in account, whichever
    // of its two apps it serves.
    const signedOut = () => !/(?:^|;\s*)twid=/.test(document.cookie);
    let bare = signedOut();
    const chatRuns = new Map<string, 'first' | 'cont'>();
    let watchAttrs: (() => void) | undefined;
    let composerGone = 0;
    let lastText = '';
    // A rule that names a part of X (a poll, a hover card, a user cell) is
    // left out of its sheet until that part is on the page: see PRESENT.
    function render(r: Run) {
      let text = '';
      for (const p of r.parts) if (p.need.every((n) => PRESENT.has(n))) text += `${p.text}\n`;
      if (text === r.text) return;
      r.text = text;
      r.el.textContent = text;
    }
    onNewPart = () => {
      for (const r of runs) render(r);
    };
    function setSheets(text: string) {
      lastText = text;
      runs = groupRules(text, app).map(([group, parts]) => {
        const el = document.createElement('style');
        el.dataset.rxGroup = group;
        const r: Run = { group, el, parts, text: '' };
        render(r);
        return r;
      });
      sheets.replaceChildren(...runs.map((r) => r.el));
      syncSheets();
      // The page-side stamper (stamp.content.ts) reads the names from here.
      html.setAttribute('data-rx-alias', ALIAS.size ? JSON.stringify({ exact: Object.fromEntries(ALIAS), pats: ALIAS_PAT }) : '');
      stampTree(html);
      watchAttrs?.();
    }
    function groupOn(group: string) {
      if (group === 'base') return true;
      if (group === 'next') return app !== 'classic';
      // A post page always has the reply box: its rules are there before it is.
      if (group === 'composer') return composerOn || route === 'status';
      if (group.startsWith('r:')) return group.slice(2) === route;
      if (group === 'c:an') return html.hasAttribute('data-rx-an');
      if (group === 'c:explore') return route === 'explore';
      if (group === 'c:lists') return /\/lists\b|\/i\/communities|\/communities\b/.test(location.pathname) || /[?&]f=list\b/.test(location.search); // and search's "lists" tab
      return true;
    }
    function syncSheets() {
      for (const r of runs) {
        const on = s.enabled && !bare && groupOn(r.group);
        if (on === (r.el.media === 'not all')) r.el.media = on ? '' : 'not all';
      }
    }
    setSheets(GATED);
    html.append(sheets);
    // Our sheets sit last in the document, after X's own (React Native Web
    // writes its classes into <head>), so a tie in specificity goes to x–minimal:
    // X's styling can't peek through a rule of ours that merely matches it.
    function sheetsLast() {
      if (!document.body) return;
      if (style.parentElement !== html || sheets.parentElement !== html || sheets.nextElementSibling || style.nextElementSibling !== sheets) html.append(style, sheets);
    }
    document.addEventListener('DOMContentLoaded', sheetsLast, { once: true });
    function setEnabled(_on: boolean) {
      syncSheets();
    }
    // Test builds: `rx:ab` compares every element's computed style with an
    // experimental loader rewrite off and on, on the page as it stands, and leaves the
    // differences in html[data-rx-ab]. It is how a rewrite of the loader is
    // shown to change nothing that is drawn.
    if (__E2E__) {
      // Test builds: `rx:parts` leaves the names seen so far, and the marks being watched, on <html>.
      // Test builds: `rx:measure` leaves the eight-second lag report on <html>.
      document.addEventListener('rx:measure', () => void measure(8).then((t) => html.setAttribute('data-rx-measure', t)));
      // Test builds: `rx:capture` leaves the page-structure outline on <html> instead of the clipboard.
      document.addEventListener('rx:capture', () => {
        const real = navigator.clipboard.writeText;
        navigator.clipboard.writeText = async (t: string) => html.setAttribute('data-rx-capture', t);
        void capture({ app, route, settings: s }, 'copy').finally(() => (navigator.clipboard.writeText = real));
      });
      // Test builds: `rx:report` does the same with the redacted report.
      document.addEventListener('rx:report', () => {
        const real = navigator.clipboard.writeText;
        navigator.clipboard.writeText = async (t: string) => html.setAttribute('data-rx-capture', t);
        void capture({ app, route, settings: s }, 'report').finally(() => (navigator.clipboard.writeText = real));
      });
      document.addEventListener('rx:parts', () => html.setAttribute('data-rx-parts', JSON.stringify({ present: [...PRESENT], own: [...OWN_MARKS], off: runs.flatMap((r) => r.parts.filter((p) => !p.need.every((n) => PRESENT.has(n))).map((p) => [p.need.filter((n) => !PRESENT.has(n)).join(' '), p.text])) })));
      document.addEventListener('rx:ab', () => {
        const PROPS = ['display', 'position', 'width', 'height', 'margin', 'padding', 'color', 'background-color', 'font-size', 'font-weight', 'font-family', 'line-height', 'border', 'border-radius', 'opacity', 'visibility', 'transform', 'flex', 'gap', 'text-transform', 'justify-content', 'align-items', 'top', 'left', 'right', 'bottom', 'overflow', 'box-shadow', 'text-decoration', 'letter-spacing', 'order', 'grid-template-columns', 'min-height', 'max-width', 'content'];
        const els = [...document.querySelectorAll<HTMLElement>('main *, #layers *')];
        const snap = () =>
          els.map((el) => {
            const out: string[] = [];
            for (const pseudo of [undefined, '::before', '::after']) {
              const cs = getComputedStyle(el, pseudo);
              out.push(PROPS.map((p) => cs.getPropertyValue(p)).join('|'));
            }
            return out;
          });
        const keep = EXP;
        EXP = 'plain';
        setSheets(lastText);
        const a = snap();
        EXP = '';
        setSheets(lastText);
        const b = snap();
        EXP = keep;
        const diffs: string[] = [];
        for (let i = 0; i < els.length; i++)
          for (let k = 0; k < 3; k++) {
            if (a[i]![k] === b[i]![k]) continue;
            const pa = a[i]![k]!.split('|');
            const pb = b[i]![k]!.split('|');
            const which = PROPS.filter((_, j) => pa[j] !== pb[j]).slice(0, 4).map((p) => `${p}: ${pa[PROPS.indexOf(p)]} → ${pb[PROPS.indexOf(p)]}`);
            if (diffs.length < 12) diffs.push(`${els[i]!.tagName.toLowerCase()}${els[i]!.dataset.testid ? `[${els[i]!.dataset.testid}]` : ''}${['', '::before', '::after'][k]} ${which.join('; ')}`);
          }
        html.dataset.rxAb = JSON.stringify({ elements: els.length, rules: runs.reduce((n, r) => n + (r.el.sheet?.cssRules.length ?? 0), 0), diffs });
      });
    }
    apply();

    void browser.storage.local.get([KEY, PINNED_KEY]).then((got) => {
      if (!livePinnedSeen && got[PINNED_KEY] !== undefined) {
        const next = sanitizePinned(got[PINNED_KEY]);
        if (JSON.stringify(next) !== JSON.stringify(pinnedLists)) {
          pinnedLists = next;
          writePinnedMirror(pinnedLists);
        }
      }
      // Test builds: a test that set the page's copy of the settings (and
      // says so with rx:test) is testing those settings, whatever is stored.
      if (__E2E__ && localStorage.getItem('rx:test')) return;
      if (got[KEY] === undefined) {
        // Nothing stored: a fresh install. The page's own copy of the settings
        // outlives the extension, so it can say "off" from the last time it
        // was installed; a new install starts on, whatever that copy says,
        // and is written down so the toolbar button agrees. "like what you save"
        // starts off too: that copy lives in x.com's page storage, which any
        // script on the page can write, and it would make bookmarks into
        // public likes.
        s = { ...sanitize(s), enabled: true, keep: DEFAULTS.keep };
        void browser.storage.local.set({ [KEY]: s });
      } else s = sanitize(got[KEY]);
      writeMirror(s);
      apply();
    });
    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes[PINNED_KEY]) {
        const next = sanitizePinned(changes[PINNED_KEY].newValue);
        if (JSON.stringify(next) !== JSON.stringify(pinnedLists)) {
          pinnedLists = next;
          writePinnedMirror(pinnedLists);
          ui?.update(s);
        }
      }
      if (!changes[KEY]) return;
      s = sanitize(changes[KEY].newValue);
      writeMirror(s);
      apply();
    });

    function save(next: Partial<Settings>) {
      s = { ...s, ...next };
      writeMirror(s);
      apply();
      void browser.storage.local.set({ [KEY]: s });
    }

    // ── html[data-rx-*] ──────────────────────────────────────────────────────
    // Turning x–minimal on marks the page that's already open at once (posts
    // drawn while it was off were never marked).
    function apply() {
      if (s.enabled && !wasOn) kick();
      wasOn = s.enabled;
      if (!style.isConnected) html.append(style);
      if (!sheets.isConnected) html.append(sheets);
      toggleAttr('data-rx', s.enabled && !bare);
      setEnabled(s.enabled);
      document.querySelector('[data-testid="xchatEmbedRoute"]')?.shadowRoot?.querySelector('style#x-minimal-chat')?.toggleAttribute('media', false);
      if (!s.enabled) document.querySelector('[data-testid="xchatEmbedRoute"]')?.shadowRoot?.querySelector('style#x-minimal-chat')?.setAttribute('media', 'not all');
      const callsStyle = document.querySelector('[data-testid="xcallsRemoteHost"]')?.shadowRoot?.querySelector('style#x-minimal-calls');
      callsStyle?.toggleAttribute('media', false);
      if (!s.enabled) callsStyle?.setAttribute('media', 'not all');
      html.dataset.rxFace = s.face;
      // One reading size for every face, matched by eye: mono sets wide for
      // its px, so it sits a step under the sans.
      const px = Number(s.readSize) || 14;
      const size = s.face === 'mono' ? px - 1.5 : px;
      html.style.setProperty('--rx-read-size', `${size}px`);
      html.style.setProperty('--rx-read-lh', `${Math.round(size * (s.face === 'mono' ? 1.62 : 1.53))}px`);
      html.dataset.rxSystem = s.system;
      html.dataset.rxHometabs = s.homeTabs;
      toggleAttr('data-rx-keep', s.keep);
      html.dataset.rxCounts = s.counts;
      html.dataset.rxAvatars = s.avatars;
      html.dataset.rxBanner = s.banner;
      html.dataset.rxDensity = s.density;
      html.dataset.rxBadges = s.badges;
      html.dataset.rxGrok = s.grok;
      html.dataset.rxLinks = s.links;
      if (route === 'chat' || document.querySelector('#layers [data-testid="xchatEmbedShare"]')) chatSheet();
      // Later, not now: the first apply() runs before chatSheet's own state exists.
      else if (location.pathname.startsWith('/i/calls')) window.setTimeout(chatSheet, 0);
      html.style.setProperty('--rx-case', s.case === 'x' ? 'none' : 'lowercase');
      applyGround();
      ui?.update(s);
    }

    // A forced ground only works where X's colors are tokens (the new app).
    // On classic x–minimal follows X's own display setting.
    function groundWanted() {
      if (!s.enabled || app === 'classic') return null;
      return ground() === 'ink' ? 'dark' : 'light';
    }

    function applyGround() {
      if (app === 'classic') {
        themeDirty = true; // the setting may have changed: look again
        return classicTheme();
      }
      const want = groundWanted();
      forcing = true;
      if (want) {
        if (xTheme === null) xTheme = html.getAttribute('data-theme') ?? 'light';
        html.setAttribute('data-theme', want);
      } else if (xTheme !== null) {
        html.setAttribute('data-theme', xTheme);
        xTheme = null;
      }
      forcing = false;
    }

    // Classic has no data-theme: read X's own background off <body> and lend
    // it to the palette, so every surface X draws itself still matches ours.
    let classicBg = '';
    let themeDirty = true;
    let bodyWatched = false;
    function classicTheme() {
      if (!document.body) return;
      if (!bodyWatched) {
        bodyWatched = true;
        new MutationObserver(() => (themeDirty = true)).observe(document.body, { attributes: true, attributeFilter: ['style', 'class'] });
      }
      if (!themeDirty) return;
      themeDirty = false;
      // X's own color for the page, as X wrote it on <body>. Not the computed
      // one: on a light page the sheet repaints <body> from the palette, and
      // reading that back made the palette decide its own theme (a first run
      // on a light X came up black with dark ink until a refresh).
      const bg = document.body.style.backgroundColor || getComputedStyle(document.body).backgroundColor;
      // X sometimes puts data-theme on <body> too (the trending tab, Premium
      // sheets), where the palette's own ground would then win over the one
      // read from X: keep the same two values on <body>.
      // (Dark only. On a light page the palette's paper is the ground, and
      // X's white is repainted to it in the sheet: see "Paper" in classic.css.)
      const lum = (c: string) => {
        const [r1 = 0, g1 = 0, b1 = 0] = c.match(/\d+/g)?.map(Number) ?? [];
        return 0.2126 * r1 + 0.7152 * g1 + 0.0722 * b1;
      };
      if (bg && bg !== 'rgba(0, 0, 0, 0)' && lum(bg) >= 128) {
        document.body.style.removeProperty('--rx-bg');
        document.body.style.removeProperty('--rx-surface');
      } else if (bg && bg !== 'rgba(0, 0, 0, 0)' && document.body.style.getPropertyValue('--rx-bg') !== bg) {
        document.body.style.setProperty('--rx-bg', bg);
        document.body.style.setProperty('--rx-surface', bg);
      }
      // tune → ground (ink by default): the classic app draws its colors
      // itself, so the only way to a dark or light page is X's own display
      // setting. It lives in a cookie on this browser (night_mode); when the
      // page X drew is not the ground asked for, that cookie is set and the
      // page reloaded, once. Never while something is being typed: the reload
      // would lose it, so it waits for the next look.
      if (s.enabled && bg && bg !== 'rgba(0, 0, 0, 0)') {
        const [r0 = 0, g0 = 0, b0 = 0] = bg.match(/\d+/g)?.map(Number) ?? [];
        const isDark = 0.2126 * r0 + 0.7152 * g0 + 0.0722 * b0 < 128;
        const want = ground();
        const wantDark = want === 'ink';
        let tried = '';
        try {
          tried = sessionStorage.getItem('rx:ground') ?? '';
        } catch {}
        const ae = document.activeElement as HTMLElement | null;
        const typing = !!ae && (ae.isContentEditable || /^(INPUT|TEXTAREA)$/.test(ae.tagName));
        if (isDark !== wantDark && tried !== want && typing) themeDirty = true;
        else if (isDark !== wantDark && tried !== want) {
          try {
            sessionStorage.setItem('rx:ground', want);
            document.cookie = `night_mode=${wantDark ? 2 : 0}; domain=.${location.hostname.replace(/^(www|pro)\./, '')}; path=/; max-age=31536000; secure; samesite=lax`;
            location.reload();
            return;
          } catch {}
        }
      }
      if (!bg || bg === classicBg || bg === 'rgba(0, 0, 0, 0)') return;
      classicBg = bg;
      const [r = 0, g = 0, b = 0] = bg.match(/\d+/g)?.map(Number) ?? [];
      const dark = 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
      forcing = true;
      html.setAttribute('data-theme', dark ? 'dark' : 'light');
      forcing = false;
      if (dark) {
        html.style.setProperty('--rx-bg', bg);
        html.style.setProperty('--rx-surface', bg);
      } else {
        html.style.removeProperty('--rx-bg');
        html.style.removeProperty('--rx-surface');
      }
    }

    new MutationObserver(() => {
      if (forcing) return;
      const want = groundWanted();
      if (want) {
        const now = html.getAttribute('data-theme');
        if (now !== want) {
          xTheme = now;
          applyGround();
        }
      }
      if (!style.isConnected) html.append(style);
      if (!sheets.isConnected) html.append(sheets);
    }).observe(html, { attributes: true, attributeFilter: ['data-theme'] });

    // First styling pass done: the column fades in once (data-rx-in is only
    // there for that fade).
    function markReady() {
      html.setAttribute('data-rx-ready', '');
      html.setAttribute('data-rx-in', '');
      window.setTimeout(() => html.removeAttribute('data-rx-in'), 400);
    }
    function toggleAttr(name: string, on: boolean) {
      if (on) html.setAttribute(name, '');
      else html.removeAttribute(name);
    }

    function detectApp() {
      if (app) return;
      if (document.getElementById('react-root') || document.querySelector('[data-testid="primaryColumn"]')) app = 'classic';
      else if (html.hasAttribute('data-app-env') || document.querySelector('[data-engagement-action], [data-navigation-stop]')) app = 'next';
      if (!app) return;
      html.dataset.rxApp = app;
      setSheets(GATED + (app === 'classic' ? classicCss : nextCss));
      applyGround();
    }

    // ── The rail and the palette ─────────────────────────────────────────────
    // Waits (up to a minute) for a hover card, menu or popover that wasn't
    // open when asked, lets it fill in, then captures the page structure.
    const captureNext = (mode: 'copy' | 'send' | 'report') =>
      new Promise<string>((resolve) => {
        const SEL = '#layers :is([data-testid="HoverCard"], [role="menu"], [data-rx-popover], [role="dialog"])';
        const before = new Set(document.querySelectorAll(SEL));
        const t0 = performance.now();
        const tick = () => {
          const fresh = [...document.querySelectorAll(SEL)].find((el) => !before.has(el) && el.getBoundingClientRect().width > 0);
          if (fresh) {
            window.setTimeout(() => void capture({ app, route, settings: s }, mode).then(resolve, (e) => resolve(`${mode} failed: ${e}`)), 600);
            return;
          }
          if (performance.now() - t0 > 60000) return resolve('no popup opened within a minute');
          window.setTimeout(tick, 150);
        };
        tick();
      });
    const startUi = () => {
      if (ui || !document.body) return;
      ui = mountUi({
        settings: () => s,
        save,
        go,
        goFeed,
        write,
        search,
        people: findPeople,
        reveal,
        counts: () => counts,
        feeds: () => ({ pinned: pinnedLists, active: activeHomeFeed }),
        capture: (mode) => capture({ app, route, settings: s }, mode),
        captureNext,
        // A bug report in one step: the redacted outline goes to the clipboard and GitHub's issue form opens in
        // a new tab with the page, version and browser filled in, ready for a sentence, a screenshot and a paste.
        report: async (kind) => {
          const done = kind === 'popup' ? await captureNext('report') : await capture({ app, route, settings: s }, 'report');
          if (!/^(copied|saved)/.test(done)) return done;
          const url = issueUrl({ app, route, settings: s }, kind);
          try {
            await browser.runtime.sendMessage({ type: 'rx:issue', url });
          } catch {
            window.open(url, '_blank', 'noopener');      // the extension was updated under this tab
          }
          const paste = navigator.platform.includes('Mac') ? '⌘v' : 'ctrl v';
          return done.startsWith('copied')
            ? `report copied, and a github issue is open in a new tab: write a line, add a screenshot, and paste (${paste}) into "page outline"`
            : `${done}. a github issue is open in a new tab: attach the file there`;
        },
        check: async () => {
          const text = checkStyles({ app, route });
          const bad = (text.match(/✗/g) ?? []).length;
          const res = (await browser.runtime.sendMessage({ type: 'rx:send', name: `check-${route || 'page'}`, text }).catch((e: unknown) => ({
            ok: false,
            error: /context invalidated/i.test(String(e)) ? 'x–minimal was updated: reload this tab (⌘r)' : String(e),
          }))) as { ok: boolean; error?: string } | undefined;
          return res?.ok ? `style check sent (${bad} part${bad === 1 ? '' : 's'} off)` : `send failed (${res?.error ?? 'no answer'})`;
        },
        measure: async () => {
          // Two runs of 6s while you scroll: with x–minimal, and without it.
          const parts: string[] = [];
          parts.push(`── WITH x-minimal ──\n${await measure(6)}`);
          for (const r of runs) r.el.media = 'not all';
          ui?.toast('now 6s of stock x, keep scrolling');
          await new Promise((r) => setTimeout(r, 800));
          parts.push(`── WITHOUT x-minimal ──\n${await measure(6)}`);
          syncSheets();
          const text = parts.join('\n\n');
          const res = (await browser.runtime.sendMessage({ type: 'rx:send', name: `lag-${route || 'page'}`, text }).catch((e: unknown) => ({
            ok: false,
            error: /context invalidated/i.test(String(e)) ? 'x–minimal was updated: reload this tab (⌘r)' : String(e),
          }))) as { ok: boolean; error?: string } | undefined;
          return res?.ok ? 'lag report sent' : `send failed (${res?.error ?? 'no answer'}). is the receiver running?`;
        },
      });
      ui.update(s);
      ui.route(location.pathname, route);
    };

    // ── Routes ───────────────────────────────────────────────────────────────

    function routeOf(p: string): string {
      if (p === '/home' || p === '/') return 'home';
      if (/^\/[^/]+\/status\/\d+\/media_tags\b/.test(p)) return 'modal';
      if (/^\/[^/]+\/status\/\d+\/(photo|video|analytics|quotes|retweets|likes)\b/.test(p)) return 'media';
      if (/^\/[^/]+\/status\/\d+/.test(p)) return 'status';
      // A profile's avatar or banner opened large: a layer over the profile,
      // which keeps its marks (it used to be re-read as if it were a new page).
      if (/^\/[A-Za-z0-9_]{1,15}\/(photo|header_photo)\/?$/.test(p)) return 'modal';
      if (p.startsWith('/notifications')) return 'notifications';
      if (p.startsWith('/explore') || p.startsWith('/search') || p.startsWith('/i/trends')) return 'explore';
      // "Send via chat" from a post's share menu: a dialog over the page you are on.
      if (p.startsWith('/messages/compose')) return 'modal';
      if (p.startsWith('/i/chat') || p.startsWith('/messages')) return 'chat';
      if (/^\/i\/(bookmarks|history|saved)(\/|$)/.test(p)) return 'bookmarks';
      // Dialogs with an address of their own: they open over whatever page you were on.
      if (/^\/(compose\/|i\/display|i\/keyboard_shortcuts|i\/premium_sign_up|i\/flow\/|i\/lists\/create|i\/lists\/add_member|i\/communitynotes\/noterequest|i\/bookmarks\/(add|folders?|new)|i\/verified-get-verified|i\/verified-choose|i\/safety\/report|i\/report|i\/foundmedia|settings\/profile)/.test(p)) return 'modal';
      if (p.startsWith('/i/grok')) return 'grok';
      if (p.startsWith('/settings')) return 'settings';
      if (/^\/(i|compose|jf)\b/.test(p)) return 'other';
      if (/^\/[A-Za-z0-9_]{1,15}(\/[a-z_]+)?\/?$/.test(p)) return 'profile';
      return 'other';
    }

    // A photo, video or likes list opens as a layer over the page you were on.
    // The page underneath keeps its route and its marks: re-styling and
    // re-reading a whole timeline behind the viewer made opening a photo
    // slow, and closing it slow again.
    let underHref = '';
    // The composer's marks (data-rx-compose, and data-rx-csheet for the writing
    // sheet and its drafts) come on with the /compose/ address and go with the
    // composer itself. X restores the old address the moment the sheet starts
    // to close, a few frames before it goes: dropped then, X's own size and
    // place showed for those frames, a jump. "Until no dialog is open" is not
    // it either: Quote from the photo viewer swaps the sheet into the viewer's
    // own dialog and back, and that dialog stays open. So the composer's
    // toolbar is remembered while the address is /compose/, and the marks
    // stay while it is drawn.
    let composeBody: Element | null = null;
    function composeMarks() {
      const onPath = location.pathname.startsWith('/compose/');
      if (onPath) composeBody = document.querySelector('#layers [aria-modal="true"] [data-testid="toolBar"]') ?? composeBody;
      const drawn = onPath || !!composeBody?.isConnected;
      if (!drawn) composeBody = null;
      if (drawn !== html.hasAttribute('data-rx-compose')) toggleAttr('data-rx-compose', drawn);
      // X's other compose pages (media editor, schedule) size themselves; a
      // closing sheet keeps the shape it had.
      const sheet = /^\/compose\/(post|tweet)(\/unsent\b|\/?$)/.test(location.pathname) || (!onPath && drawn && html.hasAttribute('data-rx-csheet'));
      if (sheet !== html.hasAttribute('data-rx-csheet')) toggleAttr('data-rx-csheet', sheet);
    }
    function checkRoute() {
      if (location.href === href) return false;
      const next = routeOf(location.pathname);
      // Live broadcasts and spaces are a different application (a player and a
      // live chat side by side) that this sheet's one-column layout breaks:
      // those pages are left exactly as X draws them.
      // (Not /i/spaces/start: that is only a dialog over the page you were on.)
      // Signed out, every page is left as X draws it (see signedOut).
      const nowBare = signedOut() || /^\/i\/(broadcasts|spaces)\/(?!start\b)/.test(location.pathname);
      if (nowBare !== bare) {
        bare = nowBare;
        toggleAttr('data-rx', s.enabled && !bare);
        syncSheets();
      }
      // Search results are posts (each with its own line); explore's tabs are modules.
      if (location.pathname.startsWith('/search') !== html.hasAttribute('data-rx-results')) toggleAttr('data-rx-results', location.pathname.startsWith('/search'));
      composeMarks();
      // Analytics is drawn with X's newer design system inside the old shell;
      // its rules are scoped to this mark (see "Analytics" in classic.css).
      const anPath = location.pathname.startsWith('/i/account_analytics');
      if (anPath !== html.hasAttribute('data-rx-an')) {
        toggleAttr('data-rx-an', anPath);
        syncSheets(); // the Analytics sheet follows the mark
      }
      const widePath = anPath || location.pathname.startsWith('/i/calls');
      if (widePath !== html.hasAttribute('data-rx-wide')) toggleAttr('data-rx-wide', widePath);
      const commPath = /^\/i\/communities\/\d/.test(location.pathname);
      if (commPath !== html.hasAttribute('data-rx-comm')) toggleAttr('data-rx-comm', commPath);
      if (next === 'media' || next === 'modal') {
        if (!underHref) underHref = href;
        href = location.href;
        if (!route) {
          // Opened directly: X draws the post (or home) underneath.
          route = next === 'media' ? 'status' : 'home';
          html.dataset.rxRoute = route;
          syncSheets();
        }
        if (next === 'media') {
          html.setAttribute('data-rx-layer', '');
          topViewer();
          ui?.route(location.pathname, 'media');
        }
        return true;
      }
      html.removeAttribute('data-rx-layer');
      if (underHref && location.href === underHref) {
        underHref = '';
        href = location.href;
        ui?.route(location.pathname, route);
        return true;
      }
      underHref = '';
      href = location.href;
      if (next !== 'home') {
        pendingFeed = null;
        activeHomeFeed = null;
        emptyPinnedSince = 0;
      }
      if (next === 'home' && route !== 'home' && !pendingFeed && Date.now() - lastPop > 800) homeOpened = false;
      route = next;
      html.dataset.rxRoute = route;
      syncSheets();
      html.removeAttribute('data-rx-reveal');
      for (const el of document.querySelectorAll('[data-rx-seen]')) el.removeAttribute('data-rx-seen');
      markedId = null;
      document.querySelector('[data-rx-header]')?.removeAttribute('data-rx-header');
      html.dataset.rxScroll = 'up';
      ui?.route(location.pathname, route);
      return true;
    }

    // ── Navigation, through X's own links so its router does the work ───────
    function nativeLink(path: string): HTMLAnchorElement | null {
      const col = document.querySelector('[data-rx-navcol]');
      const sel = `a[href="${CSS.escape(path)}"]`;
      return col?.querySelector<HTMLAnchorElement>(sel) ?? document.querySelector<HTMLAnchorElement>(sel);
    }

    function go(path: string) {
      const a = nativeLink(path);
      if (a) return a.click();
      history.pushState(history.state, '', path);
      dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
    }

    function write() {
      const a = nativeLink('/compose/post') ?? document.querySelector<HTMLElement>('[data-testid="SideNav_NewTweet_Button"]');
      if (a) a.click();
      else go('/compose/post');
    }

    function search(q: string) {
      go(`/search?q=${encodeURIComponent(q)}&src=typed_query&f=live`);
    }

    function reveal() {
      toggleAttr('data-rx-reveal', !html.hasAttribute('data-rx-reveal'));
    }

    // ── Counts and the signed-in handle, read from X's (hidden) nav ─────────
    let counts = { notifications: '', chat: '', me: '' };
    function readNav() {
      const col = document.querySelector('[data-rx-navcol]');
      if (!col) return;
      const badge = (a: Element | null) => a?.textContent?.match(/\d+\+?/)?.[0] ?? '';
      const me = [...col.querySelectorAll<HTMLAnchorElement>('a[href^="/"]')].find(
        (a) => a.dataset.testid === 'AppTabBar_Profile_Link' || /^profile$/i.test((a.getAttribute('aria-label') ?? a.textContent ?? '').trim()),
      );
      const next = {
        notifications: badge(col.querySelector('a[href="/notifications"]')),
        chat: badge(col.querySelector('a[href^="/i/chat"], a[href^="/messages"]')),
        // Only a handle as X allows them (it goes into the rail's links and a pattern): anything else is ignored.
        me: /^[A-Za-z0-9_]{1,15}$/.test(me?.getAttribute('href')?.slice(1) ?? '') ? me!.getAttribute('href')!.slice(1) : counts.me,
      };
      if (JSON.stringify(next) !== JSON.stringify(counts)) {
        counts = next;
        ui?.update(s);
      }
    }

    // ── The page, read as it renders ─────────────────────────────────────────
    function markShell() {
      if (app === 'classic' && !document.querySelector('[data-rx-colwrap]')) document.querySelector('[data-testid="primaryColumn"]')?.parentElement?.setAttribute('data-rx-colwrap', '');
      if (document.querySelector('[data-rx-navcol]')) return;
      if (app === 'classic') {
        document.querySelector('header[role="banner"]')?.setAttribute('data-rx-navcol', '');
        document.querySelector('[data-testid="primaryColumn"]')?.parentElement?.setAttribute('data-rx-colwrap', '');
        return;
      }
      const main = document.querySelector('main');
      const wrap = main?.parentElement;
      if (!wrap) return;
      wrap.setAttribute('data-rx-wrap', '');
      const col = wrap.previousElementSibling;
      if (col && !col.contains(main)) col.setAttribute('data-rx-navcol', '');
    }

    // X Chat is its own app inside a shadow root, where the page's sheets
    // don't reach. It reads the same --x-* tokens as the new app, so it gets
    // the same token map (from base.css) and a sheet of its own. Custom
    // properties and @font-face cross the shadow boundary; selectors don't.
    // The declarations between the two marker properties in base.css.
    const MAP = css.slice(css.indexOf('--rx-map-start'), css.indexOf('--rx-map-end'));
    // The chat app is mounted in a shadow root: as the chat page, and as the
    // "send via chat" dialog from a post's share menu. Both get the sheet.
    function chatSheet() {
      let waiting = false;
      for (const h of document.querySelectorAll<HTMLElement>('[data-testid="xchatEmbedRoute"], [data-testid="xchatEmbedShare"]')) {
        chatSheetFor(h);
        if (!h.shadowRoot?.querySelector('style#x-minimal-chat')) waiting = true;
      }
      // Calls is mounted the same way and gets its own small sheet.
      for (const h of document.querySelectorAll<HTMLElement>('[data-testid="xcallsRemoteHost"]')) {
        const root = h.shadowRoot;
        if (!root) waiting = true;
        else if (!root.querySelector('style#x-minimal-calls')) {
          // The first call can come before this module has finished setting
          // up (the token map below is not read yet): tried again shortly.
          let map: string;
          try {
            map = MAP;
          } catch {
            waiting = true;
            continue;
          }
          const el = document.createElement('style');
          el.id = 'x-minimal-calls';
          el.textContent = `[data-xcalls-root]:not(#rx), [data-xcalls-root]:not(#rx) [data-theme] {${map}}\n${callsCss}`;
          if (!s.enabled) el.setAttribute('media', 'not all');
          root.append(el);
        }
      }
      // X attaches the shadow root a moment after the host, where the page's
      // observer cannot see it happen: looked at again shortly, a few times.
      if (waiting && chatTries < 20) {
        chatTries++;
        window.setTimeout(chatSheet, 100);
      } else if (!waiting) chatTries = 0;
    }
    let chatTries = 0;
    function chatSheetFor(hostEl: HTMLElement) {
      const root = hostEl.shadowRoot;
      if (!root) return;
      if (hostEl.dataset.rxChat !== s.chat) hostEl.dataset.rxChat = s.chat;
      if (hostEl.dataset.rxBadges !== s.badges) hostEl.dataset.rxBadges = s.badges;
      let el = root.querySelector<HTMLStyleElement>('style#x-minimal-chat');
      if (!el) {
        el = document.createElement('style');
        el.id = 'x-minimal-chat';
        el.textContent = `[data-xchat-root]:not(#rx), [data-xchat-root]:not(#rx) [data-theme] {${MAP}}\n${chatCss}`;
        root.append(el);
        // "seen" under a message opens its "seen by" card when the pointer so
        // much as crosses it, so cards kept popping up while you moved about
        // a thread. Hover is kept from X there; a click opens the card (by
        // letting one hover through).
        let seenOpen = 0;
        const SEEN = '[data-testid="message-status-seen"], [data-testid="message-status-line"]';
        for (const type of ['pointerover', 'pointerenter', 'pointermove', 'mouseover', 'mouseenter', 'mousemove'] as const)
          root.addEventListener(
            type,
            (e) => {
              if (!s.enabled || performance.now() < seenOpen) return;
              if ((e.target as Element | null)?.closest?.(SEEN)) e.stopPropagation();
            },
            true,
          );
        root.addEventListener(
          'click',
          (e) => {
            const t = (e.target as Element | null)?.closest?.<HTMLElement>(SEEN);
            if (!t || !s.enabled) return;
            seenOpen = performance.now() + 400;
            const at = { bubbles: true, composed: true, clientX: (e as MouseEvent).clientX, clientY: (e as MouseEvent).clientY, pointerType: 'mouse' };
            const inner = (e.target as Element);
            inner.dispatchEvent(new PointerEvent('pointerover', at));
            inner.dispatchEvent(new PointerEvent('pointerenter', { ...at, bubbles: false }));
            inner.dispatchEvent(new MouseEvent('mouseover', at));
            inner.dispatchEvent(new PointerEvent('pointermove', at));
            inner.dispatchEvent(new MouseEvent('mousemove', at));
          },
          true,
        );
        // The page's own observer can't see inside a shadow root. This one
        // copies each message's sender and time (X writes them into hidden
        // spans for screen readers) onto the row, where the log layout draws
        // them as the name line. One pass per frame, only rows not yet read.
        let queued = false;
        const mark = () => {
          queued = false;
          // A system note that repeats the one before it ("you accepted this
          // message request", twice) is shown once.
          for (const item of root.querySelectorAll<HTMLElement>('[data-dm-item-key]:not([data-rx-sys])')) {
            if (item.querySelector('[data-dm-message-row]') || item.dataset.dmItemKey?.startsWith('dateBoundary') || item.dataset.dmItemKey === 'ConversationHeader') continue;
            const text = item.textContent?.trim() ?? '';
            if (!text) continue;
            const prev = item.previousElementSibling as HTMLElement | null;
            item.dataset.rxSys = prev?.dataset.rxSys !== undefined && prev.textContent?.trim() === text ? 'dup' : '';
          }
          // A row element can be handed a different message (a sent message
          // gets its final id; the list reuses rows): what was worked out for
          // the old one is dropped.
          for (const row of root.querySelectorAll<HTMLElement>('[data-dm-message-row][data-rx-for]')) {
            if (row.dataset.rxFor === row.dataset.dmMessageRow) continue;
            row.removeAttribute('data-rx-who');
            row.removeAttribute('data-rx-run');
          }
          for (const row of root.querySelectorAll<HTMLElement>('[data-dm-message-row]:not([data-rx-who])')) {
            row.dataset.rxFor = row.dataset.dmMessageRow ?? '';
            const [who, when] = row.querySelectorAll(':scope > span[hidden]');
            row.dataset.rxWho = who?.textContent?.trim() ?? '';
            row.dataset.rxWhen = when?.textContent?.trim() ?? '';
            // The face for the stacked layout: yours from the page, theirs from
            // the conversation header (a one-to-one thread; in a group the
            // header is the group's picture, so others get a plain disc).
            const mine = row.classList.contains('justify-end');
            const src = mine
              ? document.querySelector<HTMLImageElement>('[data-testid="SideNav_AccountSwitcher_Button"] img')?.src
              : root.querySelectorAll('[data-testid="dm-conversation-header"] img').length === 1
                ? root.querySelector<HTMLImageElement>('[data-testid="dm-conversation-header"] img')?.src
                : undefined;
            if (src && /^https:\/\/pbs\.twimg\.com\//.test(src)) row.style.setProperty('--rx-av', `url("${src}")`);
          }
          // Stacked layout: does this message open a run (face, name, time) or
          // continue one? Decided from the message before it and then kept by
          // message id. X keeps only nearby messages in the page, so asking the
          // stylesheet "is the row before me the same sender?" gave a different
          // answer every time that row scrolled in or out: headers came and
          // went, heights changed, and the thread shook while scrolling.
          for (const row of root.querySelectorAll<HTMLElement>('[data-dm-message-row]:not([data-rx-run]), [data-dm-message-row][data-rx-run-open]')) {
            const item = row.closest<HTMLElement>('[data-dm-item-key]');
            const key = item?.dataset.dmItemKey ?? '';
            let run = key ? chatRuns.get(key) : undefined;
            if (!run) {
              // "The message before it" is the item one index lower, not the
              // element before it: X's list places items by position and does
              // not keep them in order in the page, so a message just sent
              // could sit after an older one of the other person's and be
              // read as continuing their run (your line under their name).
              const idx = Number(item?.dataset.index ?? NaN);
              const prev = Number.isFinite(idx)
                ? idx > 0 ? item!.parentElement!.querySelector<HTMLElement>(`:scope > [data-index="${idx - 1}"]`) : null
                : (item?.previousElementSibling as HTMLElement | null);
              const prow = prev?.querySelector<HTMLElement>('[data-dm-message-row]');
              if (prow) run = prow.classList.contains('justify-end') === row.classList.contains('justify-end') && (!prow.dataset.rxWho || !row.dataset.rxWho || prow.dataset.rxWho === row.dataset.rxWho) ? 'cont' : 'first';
              else if (prev || idx === 0) run = 'first'; // after a date line or a system line, or the thread's first
              if (run && key) {
                chatRuns.set(key, run);
                if (chatRuns.size > 4000) chatRuns.delete(chatRuns.keys().next().value!);
              }
            }
            // Nothing before it in the page yet: shown as a run's first for
            // now, and looked at again when the message before it arrives.
            row.toggleAttribute('data-rx-run-open', !run);
            if (row.dataset.rxRun !== (run ?? 'first')) row.dataset.rxRun = run ?? 'first';
          }
        };
        new MutationObserver(() => {
          if (queued) return;
          queued = true;
          requestAnimationFrame(mark);
        }).observe(root, { childList: true, subtree: true });
        mark();
      }
      if (s.enabled) el.removeAttribute('media');
      else el.setAttribute('media', 'not all');
    }

    const dirty = new Set<Element>(); // posts whose insides changed since the last pass
    const ROW = 'li, [data-testid="cellInnerDiv"]';
    const TEXT = '[dir="auto"].whitespace-pre-wrap, [data-testid="tweetText"]';
    const NOISE =
      /^(who to follow|you might like|relevant people|creators for you|topics to follow|trending( now)?|what[’']s happening|subscribe to premium|get verified|discover more|more posts|related posts|spaces)$/i;
    // Small lines X adds around a post's text. They become mono meta lines.
    const META = /^(show translation|translate post|show original|translated from .+|replying to|made with ai|show more|show this thread|show replies|show more replies|show probable spam|relevant|recent|most liked|view quotes|view activity|view post activity)$/i;
    // Rows between posts that are only a link: "Show replies", "Show probable spam".
    const SHOWROW = /^show (replies|more replies|probable spam|additional replies.*|\d+ more repl(y|ies))$/i;

    // A second and a half after landing on another page, the parts are counted
    // again, so rules for what the last page had don't ride along forever.
    let partsPath = location.pathname;
    let recountAt = 0;
    let sweptAt = 0;
    function scan() {
      if (location.pathname !== partsPath) {
        partsPath = location.pathname;
        recountAt = performance.now() + 1500;
      } else if (recountAt && performance.now() > recountAt) {
        recountAt = 0;
        recountParts();
      } else if (performance.now() - sweptAt > 1000 && document.body) {
        sweptAt = performance.now();
        sweepMarks(document.body);
      }
      sheetsLast();
      detectApp();
      checkRoute();
      markShell();
      readNav();
      if (app === 'classic') classicTheme();
      watchLayers();
      if (app === 'classic') markAccent();
      if (route === 'chat' || document.querySelector('#layers [data-testid="xchatEmbedShare"]')) chatSheet();
      // Later, not now: the first apply() runs before chatSheet's own state exists.
      else if (location.pathname.startsWith('/i/calls')) window.setTimeout(chatSheet, 0);
      // The composer's rules load only while a composer is on the page and not hidden.
      const comp = !!document.querySelector('[data-testid="toolBar"]:not([data-rx-hide] *)');
      // The composer's marks go with the composer (see composeMarks).
      if (html.hasAttribute('data-rx-compose')) composeMarks();
      // Its rules: on at once; off only after it has been gone a while.
      if (comp) composerGone = 0;
      else if (composerOn && !composerGone) composerGone = performance.now();
      if (comp !== composerOn && (comp || performance.now() - composerGone > 2000)) {
        composerOn = comp;
        syncSheets();
      }
      timed('scan.markPosts', () => markPosts());
      if (html.hasAttribute('data-rx-layer')) markViewer();
      if (route === 'explore') hideTrendAds();

      timed('scan.metaLines', () => metaLines());
      timed('scan.watchTranslations', () => watchTranslations());
      timed('scan.signals', () => signals());
      // Classic's timeline is virtualized: restyling a row after X measured it
      // shifts every row below. Its link rows are styled by CSS alone.
      if (app !== 'classic') pills();
      else if (route === 'home') newPostsRow();
      timed('scan.markHeader', () => markHeader());
      for (const row of app === 'classic' ? [] : document.querySelectorAll<HTMLElement>(`main :is(${ROW}):not([data-rx-showrow])`)) {
        if (row.querySelector('article') || !row.textContent?.trim()) continue;
        row.setAttribute('data-rx-showrow', '');
        for (const el of row.querySelectorAll<HTMLElement>('span, div')) {
          if (el.childElementCount === 0 && SHOWROW.test(el.textContent?.trim() ?? '')) {
            (el.closest('button, [role="button"], a') ?? el).setAttribute('data-rx-meta', '');
            break;
          }
        }
      }
      if (app === 'classic') timed('scan.classicMarks', () => classicMarks());
      if (app === 'classic') timed('scan.tombstones', () => tombstones());
      timed('scan.ledger', () => ledger());
      timed('scan.code', () => codeText());
      moreMarks();
      if (route === 'status') {
        replyingRows();
        expandReply();
      }
      markNotifications();
      fillNames();
      // X's feature callouts in the page ("Try the new post filters": a
      // filled blue strip with a ✕ and a pointer): not shown. Known by shape,
      // not words, since X adds new ones: a short strip with a close button,
      // no post, picture or field in it, on a blue fill.
      for (const x of document.querySelectorAll<HTMLElement>('main :is(button, [role="button"])[aria-label="Close" i]:not([data-rx-co]), main :is(button, [role="button"])[aria-label="Dismiss" i]:not([data-rx-co])')) {
        x.setAttribute('data-rx-co', '');
        if (x.closest('article, form, [role="dialog"]')) continue;
        let box: HTMLElement | null = x.parentElement;
        for (let i = 0; i < 5 && box; i++, box = box.parentElement) {
          if (box.querySelector('article, img, video, input, textarea, [role="tab"], [data-testid="tweetText"]') || (box.textContent ?? '').length > 140) break;
          const m = getComputedStyle(box).backgroundColor.match(/[\d.]+/g)?.map(Number) ?? [];
          if (m.length < 3 || m[3] === 0) continue;
          if (m[2]! > m[0]! + 40 && m[2]! > m[1]! + 20) {
            // The pointer above it is drawn by a sibling or by the box's parent.
            const p = box.parentElement;
            const whole = p && !p.querySelector('article, [role="tab"], img') && (p.textContent ?? '') === (box.textContent ?? '') ? p : box;
            whole.setAttribute('data-rx-hide', 'callout');
          }
          break;
        }
      }
      // "Follows you" anywhere (profiles, hover cards): the same tag.
      for (const t of document.querySelectorAll('[data-testid="userFollowIndicator"]:not([data-rx-follows])')) t.setAttribute('data-rx-follows', '');
      ui?.modal(!!document.querySelector('[aria-modal="true"]'));
      timed('scan.hoverCards', () => {
        hoverCards();
        hoverCardParts();
      });
      // A hover card or menu that would open over the rail is nudged right,
      // to sit just clear of it. The rail itself never moves or fades.
      if (ui) {
        const floats = document.querySelectorAll<HTMLElement>('#layers :is([data-testid="HoverCard"], [role="menu"], [data-rx-popover])');
        if (floats.length) {
          const rail = ui.railRight();
          for (const f of floats) {
            if (f.dataset.rxNudged) continue;
            const r = f.getBoundingClientRect();
            if (!r.width) continue;
            f.dataset.rxNudged = '1';
            const dx = Math.ceil(rail + 16 - r.left);
            if (dx > 0) f.style.translate = `${dx}px 0`;
          }
        }
      }
      // Menu headings ("Sort replies"): text in a menu that isn't an item.
      for (const menu of document.querySelectorAll<HTMLElement>('[role="menu"]:not([data-rx-menu])')) {
        if (!menu.querySelector('[role^="menuitem"]')) continue;
        menu.setAttribute('data-rx-menu', '');
        // Destructive items go last, under a hairline, in a dim red.
        for (const it of menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')) {
          if (/^(delete|block @|report )/i.test(it.textContent?.trim() ?? '')) {
            it.setAttribute('data-rx-danger', '');
            it.parentElement?.setAttribute('data-rx-danger-list', '');
          }
        }
        for (const el of menu.querySelectorAll<HTMLElement>('span, div')) {
          if (el.childElementCount || !el.textContent?.trim() || el.closest('[role^="menuitem"]')) continue;
          let block: HTMLElement = el;
          while (block.parentElement && block.parentElement !== menu && !block.parentElement.querySelector(':scope > [role^="menuitem"]')) block = block.parentElement;
          block.setAttribute('data-rx-menu-head', '');
        }
      }
      // Tooltips that only repeat the word you are hovering.
      for (const t of document.querySelectorAll<HTMLElement>('[role="tooltip"]:not([data-rx-tip])')) {
        t.setAttribute('data-rx-tip', '');
        const tip = (t.textContent ?? '').trim().toLowerCase();
        // …or the visible words of the control under the pointer (a count after them is fine).
        const said = ((hoverEl?.closest('button, a, [role="button"], [role="link"], [role="tab"]') as HTMLElement | null)?.innerText ?? '').trim().toLowerCase().replace(/\s+[\d.,]+[kmb]?$/, '');
        if (/^(reply|repost|undo repost|like|unlike|bookmark|remove bookmark|share|share post|views?|more)$/.test(tip) || (tip && tip === said)) t.setAttribute('data-rx-hide', 'tip');
      }
      // Popovers X opens on hover ("About this account" …): find their box.
      for (const el of document.querySelectorAll<HTMLElement>('#layers span:not([data-rx-seen])')) {
        el.setAttribute('data-rx-seen', '');
        if (el.querySelector('span span') || !/^(about this account|verified account|.{0,24} account)$/i.test(el.textContent?.trim() ?? '') || el.closest('[role="menu"], [data-rx-hc-inner], [data-rx-pop-title], [aria-modal="true"], [role="tooltip"]')) continue;
        el.setAttribute('data-rx-pop-title', '');
        let box: HTMLElement | null = el;
        while (box && box.id !== 'layers' && parseFloat(getComputedStyle(box).borderTopLeftRadius) < 10) box = box.parentElement;
        if (box && box.id !== 'layers') box.setAttribute('data-rx-popover', '');
      }

      modules();

      // On classic, home's timeline is a virtualized list: anything that changes
      // a cell's height or hides its neighbors can make it fetch forever. Until
      // it is checked against a capture of the real page, classic home is CSS only.
      if (route === 'home' && app !== 'classic') home();
      if (route === 'home') syncHomeTabs();
      if (route === 'home' && s.home !== 'free') holdHomeTab(s.home);
      if (route === 'profile') profileMeta();
      highlightsTab();
      countAside();
    }

    // Per-post marks. Cheap (only posts not seen yet), so it also runs in the
    // same microtask X adds posts: they reach the screen already styled.
    function markPosts(only?: Iterable<HTMLElement>): HTMLElement[] {
      const fresh: HTMLElement[] = [];
      const focalId = route === 'status' ? location.pathname.match(/\/status\/(\d+)/)?.[1] : undefined;
      const opHandle = route === 'status' ? location.pathname.split('/')[1]?.toLowerCase() : undefined;

      for (const art of only ?? document.querySelectorAll<HTMLElement>('main article')) {
        if (!art.isConnected || art.parentElement?.closest('article')) continue; // a quote inside a post
        // X recycles post elements while you scroll: key the marks by post,
        // not by element, and redo them when an element shows another post.
        const pid =
          art.querySelector('time')?.closest('a')?.getAttribute('href') ??
          art.querySelector('[data-testid="User-Name"] a')?.getAttribute('href') ??
          '';
        if (art.hasAttribute('data-rx-seen') && art.dataset.rxPid === pid) {
          // …unless a quote has arrived inside it since (X adds some late: a
          // quoted video, replies opened from "show probable spam"), which
          // would otherwise stay as X drew it.
          const own = art.querySelector('[data-testid="User-Name"]');
          let late = false;
          for (const q of art.querySelectorAll('div[role="link"][tabindex="0"]:not([data-rx-quote])'))
            if (q.querySelector('[data-testid="User-Name"]') && !(own && q.contains(own))) {
              late = true;
              break;
            }
          if (!late) continue;
        }
        art.dataset.rxPid = pid;
        for (const a of ['data-rx-op', 'data-rx-pinned', 'data-rx-focal', 'data-rx-meta-done', 'data-rx-translated', 'data-rx-hastr']) art.removeAttribute(a);
        art.closest('[data-rx-focalcell]')?.removeAttribute('data-rx-focalcell');
        for (const box of art.querySelectorAll('[data-rx-trbox], [data-rx-codecopy]')) box.remove();
        for (const t of art.querySelectorAll('[data-rx-coded]')) t.removeAttribute('data-rx-coded');
        for (const l of art.querySelectorAll<HTMLElement>('[data-rx-stocklist]')) {
          l.style.marginInlineStart = '';
          l.removeAttribute('data-rx-stocklist');
        }
        const prevRow = art.closest(ROW);
        if (prevRow?.getAttribute('data-rx-hide') === 'ad') prevRow.removeAttribute('data-rx-hide');
        prevRow?.removeAttribute('data-rx-aside');
        art.setAttribute('data-rx-seen', '');
        fresh.push(art);
        for (const el of art.querySelectorAll('[data-rx-qav]')) el.removeAttribute('data-rx-qav');
        // A quote never holds the post's own author line (the first name in
        // the post): a box that does is the post itself, wrapped by X.
        const ownName = art.querySelector('[data-testid="User-Name"]');
        for (const q of art.querySelectorAll('[data-rx-quote]')) q.removeAttribute('data-rx-quote');
        for (const q of art.querySelectorAll('div[role="link"][tabindex="0"]')) {
          if (!q.querySelector('[data-testid="User-Name"]') || (ownName && q.contains(ownName))) continue;
          q.setAttribute('data-rx-quote', '');
          // A long post is quoted cut short (X ends it mid-sentence with no
          // sign). Only text near the cut length can be one; the page-world
          // script answers from X's own data and marks it (data-rx-longq).
          const qt = q.querySelector<HTMLElement>('[data-testid="tweetText"]');
          if (qt && !qt.hasAttribute('data-rx-longq') && (qt.textContent?.length ?? 0) >= 200) qt.dispatchEvent(new CustomEvent('rx:long', { bubbles: true }));
          // The quoted face goes: mark its largest wrapper that holds no text,
          // so its margin leaves with it.
          let av = q.querySelector<HTMLElement>('[data-testid^="UserAvatar-Container"]');
          while (av?.parentElement && av.parentElement !== q && !av.parentElement.textContent?.trim()) av = av.parentElement;
          av?.setAttribute('data-rx-qav', '');
          // Quoted media steps in to the text edges, clear of the rule. The
          // media block is the ancestor of the media that sits beside the
          // quote's name and words (X sometimes wraps all three in one box).
          q.removeAttribute('data-rx-qmedia');
          for (const el of q.querySelectorAll('[data-rx-qbox]')) el.removeAttribute('data-rx-qbox');
          for (const m of q.querySelectorAll('[data-testid="tweetPhoto"], [data-testid="videoPlayer"], [data-testid="card.wrapper"]')) {
            let box: Element = m;
            while (box.parentElement && box.parentElement !== q && !box.parentElement.querySelector(':scope > * [data-testid="User-Name"], :scope > * [data-testid="tweetText"]')) box = box.parentElement;
            if (box === q || box.hasAttribute('data-rx-qbox')) continue;
            box.setAttribute('data-rx-qbox', '');
            if (!box.nextElementSibling) q.setAttribute('data-rx-qmedia', '');
          }
        }
        // Affiliate badges (an org's face beside the name): the badge's own
        // box, never the name link around it (that grayed the whole name).
        for (const el of art.querySelectorAll('[data-rx-affbadge]')) el.removeAttribute('data-rx-affbadge');
        for (const img of art.querySelectorAll('[data-testid="User-Name"] img[src*="profile_images"]')) {
          (img.closest('div[role="link"]') ?? img.parentElement)?.setAttribute('data-rx-affbadge', '');
        }
        const row = art.closest(ROW);
        // The name row stretches so the time can sit at its right edge.
        const un = art.querySelector('[data-testid="User-Name"]');
        if (un) {
          const un2 = un.parentElement?.parentElement;
          // The @handle's box, named so no rule needs `div:nth-child(2)`: a
          // positional rule with descendants makes the browser revisit every
          // sibling's subtree whenever X adds or removes a row.
          un.children[1]?.setAttribute('data-rx-unh', '');
          un.parentElement?.setAttribute('data-rx-un1', '');
          un2?.setAttribute('data-rx-un2', '');
          un2?.parentElement?.setAttribute('data-rx-un3', '');
          un2?.nextElementSibling?.setAttribute('data-rx-caret', '');
          un.querySelector('a > time')?.parentElement?.parentElement?.setAttribute('data-rx-time', '');
        }
        const mg = art.querySelector('.x-middot-group');
        if (mg) {
          mg.parentElement?.setAttribute('data-rx-un3', '');
          mg.nextElementSibling?.setAttribute('data-rx-caret', '');
          mg.querySelector(':scope > span:last-child')?.setAttribute('data-rx-time', '');
        }
        const ctx = art.querySelector('[data-testid="socialContext"], article > .text-subtext2');
        // The glyph X draws beside that line (people, arrows, a rocket): the first
        // box of the row that holds the line, when it holds an svg and not the line.
        for (const el of art.querySelectorAll('[data-rx-ctxicon]')) el.removeAttribute('data-rx-ctxicon');
        if (ctx?.matches('[data-testid="socialContext"]')) {
          let up: Element | null = ctx.parentElement;
          for (let i = 0; up && up !== art && i < 6; i++, up = up.parentElement) {
            const first = up.firstElementChild;
            if (first && !first.contains(ctx) && first.tagName === 'DIV' && first.querySelector('svg')) {
              first.setAttribute('data-rx-ctxicon', '');
              break;
            }
          }
        }
        if (/^pinned$/i.test(ctx?.textContent?.trim() ?? '')) art.setAttribute('data-rx-pinned', '');
        // A repost gets a small repost glyph before its line, to scan a feed by.
        if (ctx?.matches('[data-testid="socialContext"]')) ctx.toggleAttribute('data-rx-rp', /\breposted$/i.test(ctx.textContent?.trim() ?? ''));

        if (row && isAd(art)) {
          row.setAttribute('data-rx-hide', 'ad');
          continue;
        }
        if (route !== 'status' || !focalId) continue;

        if (isFocal(art, focalId)) {
          art.setAttribute('data-rx-focal', '');
          art.closest('[data-navigation-stop]')?.setAttribute('data-rx-focal-row', '');
          // The date line and the box around the action row, for spacing.
          // (On an Article page that box also holds the whole article: left alone.)
          const box = art.querySelector('[role="group"]')?.parentElement?.parentElement;
          const actbox = box && !box.querySelector('[data-testid="twitterArticleRichTextView"], [data-testid="tweetText"]') ? box : undefined;
          actbox?.setAttribute('data-rx-actbox', '');
          // Its second row: sort · view quotes.
          const sortrow = actbox?.lastElementChild;
          if (sortrow && !sortrow.querySelector('[role="group"]')) sortrow.setAttribute('data-rx-sortrow', '');
          beforePaint(() => focalLines(art));
          let m: Element | null | undefined = art.querySelector('a > time');
          while (m?.parentElement && !m.parentElement.querySelector('[data-testid="tweetText"]')) m = m.parentElement;
          m?.setAttribute('data-rx-fmeta', '');
          art.closest('[data-testid="cellInnerDiv"]')?.setAttribute('data-rx-focalcell', '');
          if (s.views === 'off') hideViews(art);
          fullDate(art);
          continue;
        }

        const author = authorOf(art);
        if (author && author === opHandle) art.setAttribute('data-rx-op', '');
        else if (row) {
          const text = art.querySelector(TEXT)?.textContent?.trim() ?? '';
          if (s.asideGrok && /(^|\s)@grok\b/i.test(text) && text.length < 160) row.setAttribute('data-rx-aside', 'grok');
          else if (s.asideEmoji && text && isEmojiOnly(text) && !hasMedia(art)) row.setAttribute('data-rx-aside', 'emoji');
        }
      }

      return fresh;
    }

    function isFocal(art: HTMLElement, id: string) {
      if (app === 'classic') return !!art.querySelector(`a[href$="/status/${id}"] time`);
      const row = art.closest('[data-navigation-stop]');
      return !!row && !row.matches('[role="link"]') && !!art.querySelector(`a[href$="/status/${id}"]`);
    }

    // The opened post's timestamp with the month written out:
    // "2:39 AM · November 9, 2026". Drawn by CSS from an attribute, so X's own
    // text is untouched.
    function fullDate(art: HTMLElement) {
      const time = art.querySelector<HTMLElement>('a[href*="/status/"] time[datetime]');
      let when: Date | null = time ? new Date(time.getAttribute('datetime')!) : null;
      let el: HTMLElement | null = time;
      if (!when) {
        // New app: "8:32 PM · Nov 4, 2026" on the status link, no <time>.
        el = [...art.querySelectorAll<HTMLElement>('a[href*="/status/"]')].find((a) => /\d{4}$/.test(a.textContent?.trim() ?? '')) ?? null;
        const parsed = el ? new Date((el.textContent ?? '').replace('·', '')) : null;
        when = parsed && !isNaN(+parsed) ? parsed : null;
      }
      if (!el || !when || isNaN(+when)) return;
      const t = when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      const d = when.toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' });
      el.setAttribute('data-rx-date', `${t} · ${d}`);
    }

    // A paid row in the trends list ("Promoted by …"): hidden like any ad. So is
    // X's picture banner on the trending tab ("Global Trending · Explore").
    // Hiding a row in X's list leaves its height in place until X measures
    // again, a few frames later: the rows under it sat that far down, then
    // jumped up. They are lifted by the hidden row's height at once, and the
    // lift is dropped the moment X moves them itself.
    function collapseCell(cell: HTMLElement, why: string) {
      const h = cell.getBoundingClientRect().height;
      cell.setAttribute('data-rx-hide', why);
      const next = cell.nextElementSibling as HTMLElement | null;
      if (!h || !next) return;
      const lifted: HTMLElement[] = [];
      for (let c: Element | null = next; c; c = c.nextElementSibling) {
        const el = c as HTMLElement;
        const cur = parseFloat(el.style.translate.split(' ')[1] ?? '0') || 0;
        el.style.translate = `0 ${cur - h}px`;
        lifted.push(el);
      }
      const was = next.style.transform;
      const drop = () => {
        mo.disconnect();
        clearTimeout(timer);
        for (const el of lifted) el.style.translate = '';
      };
      const mo = new MutationObserver(() => next.style.transform !== was && drop());
      mo.observe(next, { attributes: true, attributeFilter: ['style'] });
      const timer = window.setTimeout(drop, 900);
    }
    function hideTrendAds() {
      for (const t of document.querySelectorAll<HTMLElement>('[data-testid="trend"]:not([data-rx-adseen])')) {
        t.setAttribute('data-rx-adseen', '');
        for (const sp of t.querySelectorAll('span'))
          if (!sp.childElementCount && /^Promoted( by .+)?$/.test(sp.textContent?.trim() ?? '')) {
            (t.closest<HTMLElement>('[data-testid="cellInnerDiv"]') ?? t).setAttribute('data-rx-hide', 'ad');
            break;
          }
      }
      // "Is this post relevant to your search?": X's survey between results.
      for (const g of document.querySelectorAll<HTMLElement>('main [data-testid="cellInnerDiv"] [role="group"]:not([data-rx-adseen]):not(article *)')) {
        g.setAttribute('data-rx-adseen', '');
        if (/^Is this post relevant to your search\?/.test(g.textContent?.trim() ?? '')) g.closest<HTMLElement>('[data-testid="cellInnerDiv"]')?.setAttribute('data-rx-hide', 'survey');
      }
      // A paid picture banner at the top of explore ("Promoted by …").
      for (const hero of document.querySelectorAll<HTMLElement>('main [data-testid="eventHero"]:not([data-rx-adseen])')) {
        if (!hero.textContent?.trim()) continue; // not filled in yet
        hero.setAttribute('data-rx-adseen', '');
        if (/Promoted by /.test(hero.textContent ?? '')) (hero.closest<HTMLElement>('[data-testid="cellInnerDiv"]') ?? hero).setAttribute('data-rx-hide', 'ad');
      }
      // The topic banner at the top of an explore tab. Its box arrives a frame
      // or two before its picture: a cell that is one wordless button with
      // nothing named inside is taken for it at once (and given back if
      // words turn up in it after all).
      if (route === 'explore') {
        for (const cell of document.querySelectorAll<HTMLElement>('main [data-testid="cellInnerDiv"]')) {
          const guess = cell.getAttribute('data-rx-hide') === 'promo?';
          const wordless = !cell.textContent?.trim();
          if (guess && !wordless) cell.removeAttribute('data-rx-hide');
          else if (!guess && !cell.hasAttribute('data-rx-hide') && wordless && cell.querySelector(':scope > div > div > div > [role="button"][tabindex]') && !cell.querySelector('[data-testid]')) collapseCell(cell, 'promo?');
        }
        // …and the bare divider cell X puts under a hidden banner, whenever it arrives.
        for (const cell of document.querySelectorAll<HTMLElement>('main [data-testid="cellInnerDiv"][data-rx-hide^="promo"]')) {
          const next = cell.nextElementSibling as HTMLElement | null;
          if (next?.matches('[data-testid="cellInnerDiv"]:not([data-rx-hide])') && !next.textContent?.trim() && !next.querySelector('img, svg, [role="button"]')) collapseCell(next, 'promo-rule');
        }
      }
      for (const img of document.querySelectorAll<HTMLElement>('main [role="button"] img[src*="/topics/topic/"]:not([data-rx-adseen])')) {
        img.setAttribute('data-rx-adseen', '');
        const cell = img.closest<HTMLElement>('[data-testid="cellInnerDiv"]') ?? img.closest<HTMLElement>('[role="button"]');
        cell?.setAttribute('data-rx-hide', 'promo');
        // …and the bare divider cell X puts under it.
        const next = cell?.nextElementSibling as HTMLElement | null;
        if (next?.matches('[data-testid="cellInnerDiv"]') && !next.textContent?.trim() && !next.querySelector('img, svg')) next.setAttribute('data-rx-hide', 'promo');
      }
    }
    // An account whose display name has nothing to see in it (a lone combining
    // mark, zero-width or blank characters): its name line was an orphaned
    // badge floating above the handle. The handle stands in as the name.
    const BLANK = /^[\p{M}\p{Z}\p{C}\u115F\u1160\u3164\uFFA0\u2800]*$/u;
    function fillNames(roots?: Iterable<ParentNode>) {
      // New posts as they arrive; the profile header and hover card on each pass.
      const list: HTMLElement[] = [];
      if (roots) for (const r of roots) list.push(...r.querySelectorAll<HTMLElement>('[data-testid="User-Name"]'));
      else list.push(...document.querySelectorAll<HTMLElement>('[data-testid="UserName"], [data-rx-hc-name]'));
      for (const un of list) {
        let leaf: HTMLElement | undefined;
        for (const sp of un.querySelectorAll<HTMLElement>('span')) {
          if (!sp.childElementCount) {
            leaf = sp;
            break;
          }
        }
        if (!leaf) continue;
        const text = leaf.textContent ?? '';
        if (text.startsWith('@') || !BLANK.test(text)) {
          // (X reuses the element for another post: a real name needs no stand-in.)
          if (leaf.hasAttribute('data-rx-noname')) leaf.removeAttribute('data-rx-noname');
          continue;
        }
        const handle = /@([A-Za-z0-9_]{1,15})/.exec(un.textContent ?? '')?.[1];
        if (handle && leaf.getAttribute('data-rx-noname') !== handle) leaf.setAttribute('data-rx-noname', handle);
      }
    }
    // ── Creator Studio and X's other "jetfuel" pages (/i/jf/…) ──
    // These are built by a different system: no test ids, and class names
    // that are scrambled per build. Each piece is told apart by how X itself
    // draws it (size, weight, color, corner radius), read once before the
    // x–minimal touches it, and marked with what it is: title, head (a section
    // label), text, sub (the gray line), display (a big headline), link, and
    // on boxes tag (a small gray pill), chip / chip on (filter pills), tab /
    // tab on, bar (a tab's underline), cta (the big white button), card.
    function jfMarks() {
      const root = document.querySelector('[data-testid="primaryColumn"] .jetfuel-style-root');
      if (!root) return;
      const rgb = (v: string) => (v.match(/[\d.]+/g) ?? []).map(Number);
      // The secondary color: a mid gray (dark theme) or a slate (light theme).
      const gray = (v: string) => {
        const [r, g, b] = rgb(v);
        if (r === undefined) return false;
        const hi = Math.max(r, g!, b!);
        const lo = Math.min(r, g!, b!);
        return hi - lo < 45 && (r + g! + b!) / 3 > 70 && (r + g! + b!) / 3 < 170;
      };
      const blueish = (v: string) => {
        const [r, , b, a] = rgb(v);
        return r !== undefined && (a === undefined || a > 0.3) && b! > 180 && b! - r > 60;
      };
      for (const p of root.querySelectorAll<HTMLElement>('p:not([data-rx-jf])')) {
        if (p.closest('article')) {
          p.setAttribute('data-rx-jf', '');
          continue;
        }
        const cs = getComputedStyle(p);
        const size = parseFloat(cs.fontSize);
        const weight = parseFloat(cs.fontWeight);
        let kind = 'text';
        if (size >= 20) kind = 'display';
        else if (weight >= 700 && size >= 16.5 && !p.closest('button, a')) kind = 'title';
        else if (weight >= 700 && size >= 14.5 && !p.closest('button, a')) kind = 'head';
        else if (blueish(cs.color)) kind = 'link';
        else if (gray(cs.color)) kind = 'sub';
        p.setAttribute('data-rx-jf', kind);
        // The box around it: a pill or the big button.
        for (let box = p.parentElement, i = 0; box && box !== root && i < 4; box = box.parentElement, i++) {
          if (box.hasAttribute('data-rx-jf')) break;
          const b = getComputedStyle(box);
          const round = parseFloat(b.borderTopLeftRadius);
          if (round < 20) continue;
          const h = box.getBoundingClientRect().height;
          const filled = b.backgroundColor !== 'rgba(0, 0, 0, 0)';
          const [r, g, bl] = rgb(b.backgroundColor);
          const white = filled && r! > 235 && g! > 235 && bl! > 235;
          const bordered = parseFloat(b.borderTopWidth) > 0;
          if (h >= 44 && filled) box.setAttribute('data-rx-jf', 'cta');
          else if (h <= 26 && !bordered) box.setAttribute('data-rx-jf', 'tag');
          else if (h <= 44) box.setAttribute('data-rx-jf', (filled && !white && blueish(b.backgroundColor)) || white ? 'chip on' : 'chip');
          break;
        }
      }
      // Which filter pill is the chosen one changes as you press them: read
      // again each time from X's own fill (the stylesheet covers that fill
      // with a layer of its own rather than replacing it, so it stays readable).
      for (const box of root.querySelectorAll<HTMLElement>('[data-rx-jf^="chip"]')) {
        const bg = getComputedStyle(box).backgroundColor;
        const [r, g, bl] = rgb(bg);
        const want = bg !== 'rgba(0, 0, 0, 0)' && (blueish(bg) || (r! > 235 && g! > 235 && bl! > 235)) ? 'chip on' : 'chip';
        if (box.getAttribute('data-rx-jf') !== want) box.setAttribute('data-rx-jf', want);
      }
      // Tabs: a button holding a word, the chosen one with a short colored bar under it.
      for (const bar of root.querySelectorAll<HTMLElement>('button > div:not([data-rx-jf]), button div:empty:not([data-rx-jf])')) {
        if (bar.childElementCount || bar.textContent) continue;
        const r = bar.getBoundingClientRect();
        if (r.height > 0 && r.height <= 5 && r.width > 20 && getComputedStyle(bar).backgroundColor !== 'rgba(0, 0, 0, 0)') {
          bar.setAttribute('data-rx-jf', 'bar');
          bar.closest('button')?.setAttribute('data-rx-jf', 'tab on');
        }
      }
      for (const on of root.querySelectorAll<HTMLElement>('button[data-rx-jf="tab on"]'))
        for (const sib of on.parentElement?.children ?? []) if (sib !== on && sib.tagName === 'BUTTON' && !sib.hasAttribute('data-rx-jf')) sib.setAttribute('data-rx-jf', 'tab');
      // A chosen tab that lost its bar (another was pressed) goes back to plain.
      for (const on of root.querySelectorAll<HTMLElement>('button[data-rx-jf="tab on"]')) if (!on.querySelector('[data-rx-jf="bar"]')) on.setAttribute('data-rx-jf', 'tab');
      // Outlined boxes with a wide corner: cards.
      for (const box of root.querySelectorAll<HTMLElement>('div:not([data-rx-jf]):has(> p[data-rx-jf])')) {
        const b = getComputedStyle(box);
        if (parseFloat(b.borderTopWidth) > 0 && parseFloat(b.borderTopLeftRadius) >= 12 && box.getBoundingClientRect().height > 60) box.setAttribute('data-rx-jf', 'card');
      }
    }

    function markNotifications() {
      // X's tips at the top of a notifications tab ("Control which conversations
      // you're mentioned in", with a picture): not a notification. The row goes.
      for (const cell of route === 'notifications' ? document.querySelectorAll<HTMLElement>('main [data-testid="cellInnerDiv"]:not([data-rx-tipseen])') : []) {
        if (!cell.textContent?.trim()) continue; // not filled in yet: looked at again
        cell.setAttribute('data-rx-tipseen', '');
        if (cell.querySelector('article')) continue;
        if (cell.querySelector('[data-testid="inlinePrompt"]') || /^Control which conversations/i.test(cell.querySelector('h1, h2, [role="heading"]')?.textContent?.trim() ?? '')) cell.setAttribute('data-rx-hide', 'tip');
      }
      for (const n of document.querySelectorAll<HTMLElement>('article[data-testid="notification"]:not([data-rx-kind])')) {
        const t = n.textContent ?? '';
        if (!t.trim()) continue;
        // The faces row (for its spacing).
        n.querySelector('ul[role="list"]')?.parentElement?.setAttribute('data-rx-faces', '');
        // The post's thumbnail: the row's third column.
        const nrow = n.firstElementChild;
        if (nrow && nrow.childElementCount === 3) nrow.lastElementChild!.setAttribute('data-rx-nthumb', '');
        n.dataset.rxKind = /\bliked\b/.test(t) ? 'like' : /\bfollowed you\b/.test(t) ? 'follow' : /\breposted\b/.test(t) ? 'repost' : 'other';
      }
    }
    // "Suggested": the who-to-follow strip X opens under a profile's head the
    // moment you follow someone. A suggestion module like the others: gone.
    // (Only account rows that sit above the profile's tabs; lists of
    // followers come after their tabs and are left alone.)
    function hideSuggested() {
      const col = document.querySelector('[data-testid="primaryColumn"]');
      const tabs = col?.querySelector('nav [role="tablist"]');
      if (!col || !tabs) return;
      for (const cell of col.querySelectorAll<HTMLElement>('[data-testid="UserCell"]')) {
        if (!(cell.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING) || cell.closest('[data-rx-hide]')) continue;
        let block: HTMLElement = cell;
        while (block.parentElement && !block.parentElement.querySelector('[data-testid="UserName"], [role="tablist"]')) block = block.parentElement;
        block.setAttribute('data-rx-hide', 'suggested');
      }
    }
    // "You aren't verified yet": X's Premium pitch on your own profile. The
    // colored box around it goes.
    function hideUpsell(top: Element | null) {
      const headWrap = top?.parentElement?.parentElement ?? null;
      if (!headWrap || headWrap.querySelector('[data-rx-hide="upsell"]')) return;
      for (const sp of headWrap.querySelectorAll<HTMLElement>('span')) {
        if (sp.childElementCount || !/^You aren.t verified yet$/i.test(sp.textContent?.trim() ?? '')) continue;
        let box: HTMLElement | null = sp;
        while (box && box !== headWrap && getComputedStyle(box).backgroundColor === 'rgba(0, 0, 0, 0)') box = box.parentElement;
        if (box && box !== headWrap) box.setAttribute('data-rx-hide', 'upsell');
        break;
      }
    }
    function isAd(art: HTMLElement) {
      if (art.querySelector('[data-ad-disclosure], [data-testid="placementTracking"] [data-testid="top-impression-pixel"]')) return true;
      for (const el of art.querySelectorAll('span, a, div')) {
        if (el.childElementCount !== 0) continue;
        const t = el.textContent?.trim() ?? '';
        if ((t === 'Ad' || t === 'Promoted') && !el.closest(TEXT)) return true;
        // "Boosted": a post someone paid to push. Hidden like an ad by default
        // (tune → boosted posts); shown, its label becomes one small gray word.
        if (t === 'Boosted' && !el.closest(TEXT)) {
          if (s.boosted === 'hide') return true;
          el.parentElement?.parentElement?.parentElement?.setAttribute('data-rx-boosted', '');
        }
      }
      return false;
    }

    function authorOf(art: HTMLElement) {
      const a = art.querySelector<HTMLAnchorElement>(
        '[data-post-avatar] a[href^="/"], [data-testid="Tweet-User-Avatar"] a[href^="/"], [data-testid="User-Name"] a[href^="/"]',
      );
      return a?.getAttribute('href')?.slice(1).split('/')[0]?.toLowerCase();
    }

    function isEmojiOnly(t: string) {
      return t.replace(/[\p{Extended_Pictographic}\p{Emoji_Component}\p{Emoji_Modifier}\s‍️!?.,]/gu, '') === '';
    }

    function hasMedia(art: HTMLElement) {
      return !!art.querySelector('video, [data-testid="tweetPhoto"], img:not([data-post-avatar] img):not(.x-avatar img):not([data-testid="Tweet-User-Avatar"] img)');
    }

    // "204.7K Views" next to a post's timestamp: a number about the platform,
    // not the post. The row's own counts stay.
    function hideViews(art: HTMLElement) {
      for (const a of art.querySelectorAll('a[href$="/analytics"]')) a.setAttribute('data-rx-hide', 'views');
      for (const el of art.querySelectorAll('div, span')) {
        if (el.childElementCount === 0 && el.textContent?.trim() === 'Views') {
          const a = el.closest('a');
          if (!a) continue;
          a.setAttribute('data-rx-hide', 'views');
          const sep = a.previousElementSibling;
          if (sep?.textContent?.trim() === '·') sep.setAttribute('data-rx-hide', 'views');
        }
      }
    }

    // Translation, "Replying to", "Made with AI", "Show more": the line around
    // the text becomes one mono line, its Grok mark gone. These appear
    // after a click too, so every post is looked at on every pass.
    // Work that reads the layout and then changes how something looks (lines
    // taken off an opened post, a strip moved to the text edge, a tombstone's
    // box) runs before the frame is painted, not after it: done a frame late,
    // each of these was a small flicker of X's own drawing. Two microtasks
    // deep, so rules that load when a mark is first seen are already in.
    const soon = new Set<() => void>();
    let soonQueued = false;
    function beforePaint(fn: () => void) {
      soon.add(fn);
      if (soonQueued) return;
      soonQueued = true;
      // A frame callback runs before that frame is styled and painted, and
      // only once however many batches of changes X made in between.
      requestAnimationFrame(() => {
        soonQueued = false;
        const fns = [...soon];
        soon.clear();
        for (const f of fns) timed(`pre.${f.name}`, f);
      });
    }
    const strips = new Set<Element>();
    function clipStrips() {
      // Measure every strip first, then write: a write between two reads
      // made the browser lay the page out again for each strip.
      const jobs: { strip: HTMLElement; l: number; r: number }[] = [];
      for (const art of strips) {
        strips.delete(art);
        if (!art.isConnected) continue;
        for (const list of art.querySelectorAll('[data-testid="ScrollSnap-SwipeableList"]')) {
          const strip = list.closest<HTMLElement>('nav') ?? list.parentElement;
          const name = art.querySelector('[data-testid="User-Name"], [data-testid="tweetText"]');
          // The action row, not the photo carousel (X marks both as a group).
          const bar = art.querySelector('[role="group"]:not([aria-roledescription])');
          if (!strip || !name) continue;
          const sr = strip.getBoundingClientRect();
          if (!sr.width) continue;
          // On an opened post the text runs from the column's gutter, so the strip does too.
          const edge = (art.hasAttribute('data-rx-focal') && art.querySelector('[data-testid="tweetText"]')) || name;
          const l = Math.max(0, Math.round(edge.getBoundingClientRect().left - sr.left));
          // Right edge: the action row in the feed; on an opened post that row
          // is only as wide as its words, so the column's own gutter is used.
          const right = art.hasAttribute('data-rx-focal') || !bar ? art.getBoundingClientRect().right - 16 : bar.getBoundingClientRect().right;
          jobs.push({ strip, l, r: Math.max(0, Math.round(sr.right - right)) });
        }
      }
      for (const { strip, l, r } of jobs) {
        strip.style.setProperty('--rx-cl', `${l}px`);
        strip.style.setProperty('--rx-cr', `${r}px`);
        if (!strip.hasAttribute('data-rx-strip')) strip.setAttribute('data-rx-strip', '');
      }
    }
    // Sites whose small card thumbnail is the thing itself.
    const VIDEO = /^(youtube\.com|youtu\.be|m\.youtube\.com|vimeo\.com|twitch\.tv|loom\.com|tiktok\.com|instagram\.com|dribbble\.com|behance\.net|are\.na|open\.spotify\.com|soundcloud\.com)$/;
    // Sites whose large card image is a generated picture of the title.
    const TEXTCARD = /^(github\.com|gist\.github\.com|gitlab\.com|npmjs\.com|pypi\.org|crates\.io)$/i;
    // "GitHub - owner/repo: …", "Title | The Verge", "Title - YouTube": the
    // site's own name at either end goes; the citation already names it.
    function cleanTitle(t: string, domain: string): string {
      const base = domain.split('.').slice(-2, -1)[0]?.toLowerCase() ?? '';
      if (!base) return t;
      const squash = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, '');
      const lead = t.match(/^(.{1,24}?)\s+[|–—·-]\s+(.+)$/);
      if (lead?.[1] && lead[2] && squash(lead[1]).includes(base)) return lead[2];
      const end = t.match(/^(.+)\s+[|–—·-]\s+(.{1,24})$/);
      if (end?.[1] && end[2] && squash(end[2]).includes(base)) return end[1];
      return t;
    }

    function metaLines() {
      const todo = new Set<Element>(dirty);
      dirty.clear();
      for (const el of document.querySelectorAll('main article:not([data-rx-meta-done]), [aria-modal="true"] [role="dialog"]:not([data-rx-meta-done])')) todo.add(el);
      // Composers ("Replying to @…" sits just above the editor), inline or modal.
      // Every composer has a Reply/Post button; the box that holds both the
      // editor and that button is the composer.
      for (const box of document.querySelectorAll('[data-testid^="tweetTextarea_"]:not([data-testid$="_label"]), .public-DraftEditor-content')) {
        let el: Element | null = box;
        while (el && el !== document.body && !el.querySelector('[data-testid^="tweetButton"], [data-testid="toolBar"]')) el = el.parentElement;
        if (!el || el === document.body) continue;
        el.setAttribute('data-rx-composer', '');
        // A new post's sheet (not a reply): your face is drawn small in the
        // middle of the top bar, from the picture X put beside the editor.
        // The bar is the ✕'s outermost box that does not hold the editor.
        const sheet = el.closest<HTMLElement>('#layers [aria-modal="true"][role="dialog"]');
        if (sheet && !sheet.querySelector('[data-rx-cbar]') && !sheet.querySelector('article')) {
          const face = sheet.querySelector<HTMLImageElement>('[data-testid^="UserAvatar-Container"] img')?.src ?? '';
          let bar: Element | null = sheet.querySelector('[data-testid="app-bar-close"]');
          while (bar?.parentElement && !bar.parentElement.contains(el)) bar = bar.parentElement;
          if (bar && /^https:\/\/pbs\.twimg\.com\/[\w\-./%]+$/.test(face)) {
            sheet.style.setProperty('--rx-me', `url("${face}")`);
            bar.setAttribute('data-rx-cbar', '');
            sheet.setAttribute('data-rx-sheet', '');
          }
        }
        // "Replying to @…" sits a level or two above the editor.
        let area: Element = el;
        for (let i = 0; i < 3 && area.parentElement && !/replying to/i.test(area.textContent ?? ''); i++) area = area.parentElement;
        area.removeAttribute('data-rx-meta-done');
        todo.add(area);
      }
      beforePaint(clipStrips);
      for (const art of todo) {
        if (!art.isConnected) continue;
        art.setAttribute('data-rx-meta-done', '');
        // Large link cards become citations: the label X gives the link
        // ("youtube.com London Session Live: …") split into source and title.
        for (const a of art.querySelectorAll<HTMLElement>('[data-testid="card.layoutLarge.media"] a[aria-label]:not([data-rx-domain])')) {
          const l = a.getAttribute('aria-label')!.trim();
          const sp = l.indexOf(' ');
          const first = sp > 0 ? l.slice(0, sp) : l;
          const isDomain = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(first);
          const domain = isDomain ? first.replace(/^www\./i, '') : '';
          a.dataset.rxDomain = domain;
          a.dataset.rxTitle = cleanTitle(isDomain ? l.slice(sp + 1) : l, domain);
          // Images that only repeat the title: the citation alone.
          if (TEXTCARD.test(domain)) {
            a.setAttribute('data-rx-textcard', '');
            // "owner/repo: what it is": the name is the title, the rest is
            // the card's one line of description.
            const m = a.dataset.rxTitle.match(/^(\S{1,80}):\s+(.+)$/);
            if (m) a.dataset.rxTitle = m[1]!;
            a.firstElementChild?.setAttribute('data-rx-carddesc', m ? m[2]!.replace(/^(:[a-z0-9_+-]+:\s*)+/i, '') : '');
          }
        }
        // X Articles: the card becomes a citation like a link card. Its parts
        // are found by their words: the "Article" badge, the title (first
        // line), the excerpt (the rest).
        for (const a of art.querySelectorAll<HTMLElement>('a[href*="/article/"]:not([data-rx-xart])')) {
          const texts = [...a.querySelectorAll<HTMLElement>('span, div')].filter((e) => !e.childElementCount && e.textContent?.trim());
          if (!texts.length) continue;
          a.setAttribute('data-rx-xart', '');
          const badge = texts.find((e) => /^article$/i.test(e.textContent!.trim()));
          let b: Element | null | undefined = badge;
          while (b?.parentElement && b.parentElement !== a && !b.parentElement.querySelector('svg ~ *, * ~ svg')) b = b.parentElement;
          (b?.parentElement && b.parentElement !== a ? b.parentElement : b)?.setAttribute('data-rx-xart-badge', '');
          const rest = texts.filter((e) => e !== badge);
          rest[0]?.setAttribute('data-rx-xart-title', '');
          rest[1]?.setAttribute('data-rx-xart-text', '');
        }
        // Stock cards ($NVDA): X's boxed widget becomes one line.
        for (const a of art.querySelectorAll<HTMLElement>('a[href^="/search"]:not([data-rx-stock])')) {
          // Known by its chart, or (the chart arrives a moment after the card)
          // by being a cashtag search link in a card strip.
          if (!a.querySelector('.recharts-responsive-container') && !(/(%24|\$)[A-Za-z]/.test(a.getAttribute('href') ?? '') && a.closest('[data-testid="ScrollSnap-List"]'))) continue;
          a.setAttribute('data-rx-stock', '');
          const texts = [...a.querySelectorAll<HTMLElement>('span')].filter((e) => !e.childElementCount && e.textContent?.trim());
          texts[0]?.closest('[class*="css-146c3p1"]')?.setAttribute('data-rx-stock-name', '');
          const tick = texts[1]?.closest('[class*="css-146c3p1"]')?.parentElement;
          tick?.setAttribute('data-rx-stock-row', '');
          tick?.children[1]?.setAttribute('data-rx-stock-px', ''); // the price: named, so no rule needs `:nth-child(2)`
          a.querySelector('img')?.closest('[class*="r-bnwqim"]')?.setAttribute('data-rx-stock-logo', '');
          // X's ticker strip starts its first card past the text edge (its
          // box hid that): measured and moved onto the edge. In a microtask,
          // so the card's own rules are in (they load when its mark is first
          // seen) but nothing has been painted yet; done after paint, the
          // strip was drawn once in the wrong place and then slid over.
          queueMicrotask(() => queueMicrotask(() => {
            const list = a.closest<HTMLElement>('[data-testid="ScrollSnap-List"]');
            const edge = art.querySelector('[data-testid="tweetText"], [data-testid="User-Name"]');
            if (!list || !edge || !a.isConnected) return;
            const dx = Math.round(a.getBoundingClientRect().left - edge.getBoundingClientRect().left);
            if (Math.abs(dx) > 1) {
              list.style.marginInlineStart = `${(parseFloat(list.style.marginInlineStart) || 0) - dx}px`;
              list.setAttribute('data-rx-stocklist', '');
            }
          }));
        }
        // Small cards from video sites: the thumbnail is the content, so the
        // card becomes a figure (picture, then title and source) like a large one.
        for (const d of art.querySelectorAll<HTMLElement>('[data-testid="card.layoutSmall.detail"]')) {
          const src = d.firstElementChild?.textContent?.trim().toLowerCase().replace(/^www\./, '') ?? '';
          d.firstElementChild?.setAttribute('data-rx-cardsrc', '');
          d.children[1]?.setAttribute('data-rx-cardtitle', '');
          d.children[2]?.setAttribute('data-rx-cardtext', '');
          const w = d.closest('[data-testid="card.wrapper"]');
          const media = w?.querySelector('[data-testid="card.layoutSmall.media"]');
          const video = VIDEO.test(src) && !!media?.querySelector('img');
          w?.toggleAttribute('data-rx-videocard', video);
          media?.parentElement?.toggleAttribute('data-rx-videorow', video);
        }
        // Media carousels scroll inside the text column, not out to the
        // post's edges: clip the strip to where the words and actions sit.
        // Measured after the frame paints, never inside X's insert: reading
        // a rect mid-insert forced a full layout (an 80ms stall).
        if (art.querySelector('[data-testid="ScrollSnap-SwipeableList"]')) strips.add(art);
        const trLine = (line: Element) => {
          let row: Element = line;
          // (On an opened post the words sit one box deeper than in the feed.)
          const WORDS = ':scope > [data-testid="tweetText"], :scope > div > [data-testid="tweetText"]';
          for (let i = 0; i < 4 && row.parentElement && !row.parentElement.querySelector(WORDS); i++) row = row.parentElement;
          if (row.parentElement?.querySelector(WORDS)) {
            row.setAttribute('data-rx-trline', '');
            row.closest('article')?.querySelector('[role="group"] > [data-rx-tr]')?.remove();
            // "grok" at the end of the line: presses the post's own Grok button
            // (explain this post), so a translation and its context sit together.
            if (!row.querySelector('[data-rx-askgrok]')) {
              const b = document.createElement('button');
              b.type = 'button';
              b.setAttribute('data-rx-askgrok', '');
              b.setAttribute('aria-label', 'Explain this post with Grok');
              b.textContent = 'grok';
              b.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                row.closest('article')?.querySelector<HTMLElement>('[aria-label="Grok actions"]')?.click();
              });
              row.append(b);
            }
          }
        };
        // A line marked before the translated words were in place (X swaps
        // them in a moment later) is looked at again.
        for (const m of art.querySelectorAll('[data-rx-meta]')) if (!m.closest('[data-rx-trline]') && /^(translated from |show original)/i.test((m.textContent ?? '').trim())) trLine(m);
        for (const el of art.querySelectorAll<HTMLElement>('span, a, button, div')) {
          // "Replying to" is a text node with the @link beside it, in one element.
          if (el.childElementCount && el.firstChild?.nodeType === 3 && /^\s*replying to\s*$/i.test(el.firstChild.textContent ?? '') && !el.closest('[data-rx-meta]')) {
            el.setAttribute('data-rx-meta', '');
            el.setAttribute('data-rx-replying', '');
            // Under the opened post it only names the post you're on: the
            // row goes (it also kept an empty avatar column's indent).
            if (el.closest('[data-testid="inline_reply_offscreen"]')) {
              let row: Element = el;
              while (row.parentElement && !row.parentElement.querySelector('.DraftEditor-root, [data-testid^="tweetTextarea_"]')) row = row.parentElement;
              row.setAttribute('data-rx-hide', 'replying');
            }
            el.parentElement?.setAttribute('data-rx-meta-row', '');
            continue;
          }
          if (el.childElementCount !== 0 || el.closest('[data-rx-meta]')) continue;
          const t = el.textContent?.trim() ?? '';
          // The replies sort control ("Relevant ⌄"): labelled, not a stray link.
          if (/^(relevant|recent|likes|most liked)$/i.test(t)) {
            const btn = el.closest('button[aria-haspopup="menu"], [role="button"][aria-haspopup="menu"]');
            if (btn) {
              btn.setAttribute('data-rx-sort', '');
              continue;
            }
          }
          // "Rate this translation: 👍 👎" under a translated post: X's survey.
          if (/^rate this translation:?$/i.test(t)) {
            let row: Element = el;
            while (row.parentElement && row.parentElement !== art && !row.parentElement.querySelector('[data-testid="tweetText"]')) row = row.parentElement;
            row.setAttribute('data-rx-hide', 'rate');
            continue;
          }
          // "Boost" (paid promotion) on your own posts.
          if (/^(boost|promote)$/i.test(t) && el.closest('button, [role="button"], a')) {
            el.closest('button, [role="button"], a')!.setAttribute('data-rx-hide', 'boost');
            continue;
          }
          if (/^edit image$/i.test(t)) {
            (el.closest('button, [role="button"], a') ?? el).setAttribute('data-rx-hide', 'edit-image');
            continue;
          }
          if (!t || t.length > 48 || !META.test(t) || el.closest(TEXT)) continue;
          const line = /^show (more|this thread|replies|more replies|probable spam)$/i.test(t)
            ? (el.closest('a, button, [role="button"]') ?? el)
            : (el.closest('a, button, [role="button"]') ?? el).parentElement ?? el;
          line.setAttribute('data-rx-meta', '');
          // "Replying to" in the reply field under an opened post: the row
          // goes, focused or not (focusing re-renders it in another shape).
          if (/^replying to$/i.test(t) && line.closest('[data-testid="inline_reply_offscreen"]')) {
            let row: Element = line;
            while (row.parentElement && !row.parentElement.querySelector('.DraftEditor-root, [data-testid^="tweetTextarea_"]')) row = row.parentElement;
            row.setAttribute('data-rx-hide', 'replying');
          }
          if (/^show more$/i.test(t)) line.setAttribute('data-rx-more', '');
          line.parentElement?.setAttribute('data-rx-meta-row', '');
          line.previousElementSibling?.setAttribute('data-rx-meta-prev', '');
          // X's translation note sits between the name and the words; it moves
          // under the words (same height, only the order changes).
          if (/^(translated from .+|show original)$/i.test(t)) trLine(line);
          // Drop the icon with the box that holds it, or its width and margin
          // stay behind and push the line off the text's left edge.
          for (const svg of line.querySelectorAll('svg')) {
            let n: Element = svg;
            while (n.parentElement && n.parentElement !== line && !(n.parentElement.textContent ?? '').trim()) n = n.parentElement;
            n.setAttribute('data-rx-hide', 'icon');
          }
        }
      }
    }

    // Classic: what used to be :has() rules, marked once in JS. :has() on
    // timeline cells is re-checked on every hover, which made hovering laggy.
    // `only`: the posts X just touched (from the observer). Per-post work then
    // looks at those alone; the periodic scan passes nothing and sweeps all.
    function classicMarks(only?: Iterable<HTMLElement>) {
      // Profile header: icon-only buttons other than "…" and message are the
      // money and Grok ones. Each button is read once.
      if (route === 'profile') {
        for (const b of document.querySelectorAll<HTMLElement>('[data-testid="primaryColumn"] :is(button, a)[aria-label]:not([data-testid]):not([data-rx-hide]):not([data-rx-lbl])')) {
          b.setAttribute('data-rx-lbl', '');
          const label = b.getAttribute('aria-label') ?? '';
          if (/grok|money|tip|subscribe|profile summary/i.test(label)) b.setAttribute('data-rx-hide', 'profile-extra');
        }
        const name = document.querySelector('[data-testid="primaryColumn"] [data-testid="UserName"]');
        const top = name?.parentElement;
        // The banner box sits just above the header, photo or not (no photo
        // is a plain gray slab X still draws).
        const bannerBox = top?.previousElementSibling;
        if (bannerBox && !bannerBox.hasAttribute('data-rx-banner-box') && !bannerBox.querySelector('[data-testid="UserName"]')) bannerBox.setAttribute('data-rx-banner-box', '');
        if (top && !top.hasAttribute('data-rx-profile-head')) {
          top.setAttribute('data-rx-profile-head', '');
          top.firstElementChild?.setAttribute('data-rx-profile-top', '');
        }
        // The rows under the name, numbered for their spacing (bio, facts, the
        // rest). The stylesheet used to count them itself with `name + * + *`
        // and `~ *`; a sibling rule that ends in `*` makes the browser watch
        // every element's siblings, and each batch of posts X added then
        // restyled the whole page.
        if (top && name) {
          let i = 0;
          for (let c = name.nextElementSibling; c; c = c.nextElementSibling, i++) {
            const v = i === 0 ? '1' : i === 1 ? '2' : 'n';
            if (c.getAttribute('data-rx-phrow') !== v) c.setAttribute('data-rx-phrow', v);
          }
        }
        hideUpsell(top ?? null);
        hideSuggested();
        // A protected account's counts are buttons, not links: same marks as the links get.
        if (top)
          for (const b of top.querySelectorAll<HTMLElement>('button[dir="ltr"]:not([data-rx-fcount]):not([data-testid])'))
            if (/^[\d.,]+[KMB]?\s+(Following|Followers?)$/i.test(b.textContent?.trim() ?? '')) b.setAttribute('data-rx-fcount', '');
        // A name too long for its place beside the buttons drops to its own
        // full-width line under the avatar row. Measured once per profile,
        // after paint, and never undone there (undoing would flip it back).
        // Keyed by the person, not the address: /you, /you/media and
        // /you/with_replies are one header, measured once.
        const who = location.pathname.split('/')[1]?.toLowerCase() ?? '';
        if (top && top.dataset.rxNameFor !== who) {
          top.dataset.rxNameFor = who;
          top.removeAttribute('data-rx-namewrap');
          beforePaint(() => {
            const n = top.querySelector<HTMLElement>('[data-testid="UserName"] > div > div > div > div:first-child [dir]');
            if (!n) return;
            const lh = parseFloat(getComputedStyle(n).lineHeight) || 30;
            if (n.getBoundingClientRect().height > lh * 1.5) top.setAttribute('data-rx-namewrap', '');
          });
        }
      }
      // The search field: the rounded box around X's search input.
      const input = document.querySelector('input[data-testid="SearchBox_Search_Input"]:not([data-rx-seen])');
      if (input) {
        input.setAttribute('data-rx-seen', '');
        let el = input.parentElement;
        for (let i = 0; el && i < 8; i++, el = el.parentElement) {
          if (parseFloat(getComputedStyle(el).borderTopLeftRadius) > 14) {
            el.setAttribute('data-rx-searchbox', '');
            break;
          }
        }
      }
      for (const cell of document.querySelectorAll<HTMLElement>('[data-testid="primaryColumn"] [data-testid="cellInnerDiv"]:not([data-rx-cell])')) {
        if (cell.querySelector('article')) {
          cell.setAttribute('data-rx-cell', '');
          continue;
        }
        const suggestion = cell.querySelector('[data-testid="UserCell"], a[href^="/i/connect_people"], [data-testid="trend"]');
        // A row X hasn't filled yet is looked at again on the next pass;
        // marking it done while empty let "who to follow" rows slip through.
        if (!suggestion && !cell.textContent?.trim() && !cell.querySelector('img, video')) {
          // X's empty spacer rows (one follows every hidden suggestions block)
          // draw no line; the mark goes if the row fills in later.
          if (!cell.hasAttribute('data-rx-emptycell')) cell.setAttribute('data-rx-emptycell', '');
          continue;
        }
        cell.removeAttribute('data-rx-emptycell');
        cell.setAttribute('data-rx-cell', '');
        // Suggestions dropped into timelines go; people lists (followers,
        // following, list members) are made of the same rows and stay.
        const peopleList = /\/(followers|following|verified_followers|followers_you_follow|members|subscribers)\b/.test(location.pathname);
        if (suggestion && (route === 'home' || route === 'status' || (route === 'profile' && !peopleList))) cell.setAttribute('data-rx-hide', 'module');
      }
      // Per post: keep · share at the right edge of the action row, the
      // "translate" offer, view counts out of the row.
      const roots: ParentNode[] = only ? [...only] : [document];
      for (const root of roots) {
        for (const b of root.querySelectorAll('[role="group"] :is([data-testid="bookmark"], [data-testid="removeBookmark"])')) {
          let w: Element | null = b;
          while (w && w.parentElement && w.parentElement.getAttribute('role') !== 'group') w = w.parentElement;
          if (w && !w.hasAttribute('data-rx-right')) w.setAttribute('data-rx-right', '');
        }
        for (const a of root.querySelectorAll('[role="group"] a[href$="/analytics"]:not([data-rx-views])')) {
          a.setAttribute('data-rx-views', '');
          a.parentElement?.setAttribute('data-rx-hide', 'views');
        }
      }
      for (const art of only ?? document.querySelectorAll<HTMLElement>('main article[data-rx-pid]')) {
        if (!art.dataset.rxPid || art.dataset.rxTrFor === art.dataset.rxPid || !art.closest('main')) continue;
        if (offerTranslate(art)) art.dataset.rxTrFor = art.dataset.rxPid;
      }
      if (route === 'home' && !document.querySelector('[data-rx-hide="composer"]')) {
        const bar = document.querySelector('[aria-label="Home timeline"] [data-testid="toolBar"]');
        let el = bar;
        while (el && el.parentElement?.getAttribute('aria-label') !== 'Home timeline') el = el.parentElement;
        if (el && !el.querySelector('[data-testid="cellInnerDiv"], [role="tablist"][data-testid="ScrollSnap-List"]:not([data-testid="toolBar"] *)')) el.setAttribute('data-rx-hide', 'composer');
      }
    }

    // The profile card that opens on hovering a name: name in serif, handle in
    // mono, the Grok "Profile Summary" button gone.
    // The compact card's parts, re-read on every pass: X fills the card in
    // over a few frames ("followed by" comes last), so a one-time read missed
    // whatever arrived after it.
    function hoverCardParts() {
      for (const card of document.querySelectorAll<HTMLElement>('[data-testid="HoverCard"][data-rx-card]')) {
        const handle = card.querySelector('[data-rx-handle]');
        const av = card.querySelector('[data-testid^="UserAvatar-Container"]');
        const top = av?.parentElement;
        const inner = top?.parentElement;
        if (!handle || !av || !top || !inner) continue;
        // The top row (face · button) opens into the grid; the name block
        // takes the middle; bio, counts and "followed by" run full width.
        if (!inner.hasAttribute('data-rx-hc-inner')) inner.setAttribute('data-rx-hc-inner', '');
        if (!top.hasAttribute('data-rx-hc-top')) top.setAttribute('data-rx-hc-top', '');
        if (!av.hasAttribute('data-rx-hc-av')) av.setAttribute('data-rx-hc-av', '');
        for (const c of top.children) {
          if (c === av) continue;
          const want = c.querySelector('button, [role="button"]') ? 'data-rx-hc-btn' : 'data-rx-hc-sr';
          for (const a of ['data-rx-hc-btn', 'data-rx-hc-sr']) if (c.hasAttribute(a) !== (a === want)) c.toggleAttribute(a, a === want);
        }
        for (const c of inner.children) {
          if (c === top) continue;
          const want = c.contains(handle)
            ? 'data-rx-hc-name'
            : c.querySelector('a[href$="/following"], a[href$="/followers"], a[href$="/verified_followers"]')
              ? 'data-rx-hc-counts'
              : c.querySelector('a[href$="/followers_you_follow"]')
                ? 'data-rx-hc-known'
                : !c.querySelector('[data-rx-hide]') && c.textContent?.trim()
                  ? 'data-rx-hc-bio'
                  : '';
          for (const a of ['data-rx-hc-name', 'data-rx-hc-counts', 'data-rx-hc-known', 'data-rx-hc-bio']) if (c.hasAttribute(a) !== (a === want)) c.toggleAttribute(a, a === want);
        }
      }
    }

    function hoverCards() {
      for (const card of document.querySelectorAll<HTMLElement>('[data-testid="HoverCard"]:not([data-rx-card])')) {
        const leaves = [...card.querySelectorAll<HTMLElement>('span, div')].filter((e) => e.childElementCount === 0 && e.textContent?.trim());
        const at = leaves.findIndex((e) => /^@\w{1,15}$/.test(e.textContent!.trim()));
        if (at < 0) continue; // still loading
        card.setAttribute('data-rx-card', '');
        leaves[at]!.setAttribute('data-rx-handle', '');
        if (at > 0) leaves[at - 1]!.setAttribute('data-rx-name', '');
        for (const b of card.querySelectorAll<HTMLElement>('button, [role="button"], a')) {
          const t = b.textContent?.trim() ?? '';
          if (/^(profile summary|explain this profile)$/i.test(t)) b.setAttribute('data-rx-hide', 'grok');
          // The only icon-only button on the card is the money one.
          else if (!t && b.querySelector('svg') && !b.querySelector('img')) b.setAttribute('data-rx-hide', 'money');
        }
        for (const el of leaves) {
          if (/^Not followed by anyone you/.test(el.textContent!.trim())) (el.closest('a') ?? el).setAttribute('data-rx-hide', 'not-followed');
          else if (/^Followed by /.test(el.textContent!.trim())) el.setAttribute('data-rx-meta', '');
        }
      }
    }

    // "Show 70 posts": new posts waiting above the timeline.
    function pills() {
      for (const b of document.querySelectorAll<HTMLElement>('main :is(button, [role="button"]):not([data-rx-pill])')) {
        if (/^show [\d,.]+[km]? (new )?posts?$/i.test(b.textContent?.trim() ?? '')) b.setAttribute('data-rx-pill', '');
      }
    }

    // Classic's "Show 35 posts" row: the count goes on the button so CSS can
    // set it as one line on the text edge. Kept in step as the count
    // grows, and dropped if X reuses the button for something else.
    function newPostsRow() {
      for (const b of document.querySelectorAll<HTMLElement>('main [data-testid="cellInnerDiv"] button[role="button"]:not([data-testid])')) {
        if (b.closest('article')) continue;
        const m = (b.textContent?.trim() ?? '').match(/^show ([\d,.]+[km]?) (?:new )?posts?$/i);
        const n = m?.[1] ?? null;
        if (n === null) b.removeAttribute('data-rx-newposts');
        else if (b.getAttribute('data-rx-newposts') !== n) b.setAttribute('data-rx-newposts', n);
      }
    }

    // Profile tabs: no posts menu (posts · highlights); highlights, if wanted,
    // is a plain tab of its own at the end of the row.
    function highlightsTab() {
      const list = document.querySelector<HTMLElement>('[data-testid="primaryColumn"] nav [role="tablist"]');
      const mine = list?.querySelector<HTMLAnchorElement>('a[data-rx-hltab]');
      const who = location.pathname.split('/')[1] ?? '';
      if (!list || !s.highlights || route !== 'profile' || !who) {
        mine?.remove();
        return;
      }
      const path = `/${who}/highlights`;
      const on = location.pathname.toLowerCase() === path.toLowerCase();
      if (mine && mine.getAttribute('href') === path) {
        mine.toggleAttribute('data-rx-on', on);
        return;
      }
      mine?.remove();
      const a = document.createElement('a');
      a.href = path;
      a.textContent = 'highlights';
      a.setAttribute('data-rx-hltab', '');
      a.toggleAttribute('data-rx-on', on);
      a.addEventListener('click', (e) => {
        e.preventDefault();
        go(path);
      });
      list.append(a);
    }

    // "Followed by …" / "Not followed by anyone you're following".
    function profileMeta() {
      const head =
        document.querySelector('main [class*="[--profile-avatar-size:"]') ??
        document.querySelector('[data-testid="UserProfileHeader_Items"]')?.parentElement?.parentElement;
      if (!head) return;
      // Creator subscriptions ("1 Subscription", "12 Subscribers"): not shown.
      for (const a of head.querySelectorAll('a[href*="/creator-subscriptions"]:not([data-rx-subs])')) {
        a.setAttribute('data-rx-subs', '');
        a.parentElement?.setAttribute('data-rx-hide', 'subscriptions');
      }
      // The counts row (following · followers · affiliates): one baseline.
      const row = head.querySelector('a[href$="/following"]')?.parentElement?.parentElement;
      if (row && !row.hasAttribute('data-rx-countsrow')) row.setAttribute('data-rx-countsrow', '');
      // "14 Affiliates" is a button, not a link like following/followers:
      // mark it so it takes the same number-ink, word-gray style.
      for (const el of head.querySelectorAll<HTMLElement>('span')) {
        if (el.childElementCount || !/^affiliates?$/i.test(el.textContent?.trim() ?? '')) continue;
        const unit = el.closest<HTMLElement>('a, button, [role="button"], [role="link"]') ?? el.parentElement?.parentElement;
        unit?.setAttribute('data-rx-affil', '');
        for (const n of unit?.querySelectorAll<HTMLElement>('span') ?? []) {
          if (!n.childElementCount && /^[\d.,]+[KMkm]?$/.test(n.textContent?.trim() ?? '')) n.setAttribute('data-rx-affil-n', '');
        }
      }
      // "Follows you": a tag beside the handle, marked by its words so it
      // holds whatever X wraps it in.
      for (const el of head.querySelectorAll<HTMLElement>('span, div')) {
        if (el.childElementCount || !/^follows you$/i.test(el.textContent?.trim() ?? '')) continue;
        const tag = el.closest<HTMLElement>('[data-testid="userFollowIndicator"]') ?? el.parentElement ?? el;
        tag.setAttribute('data-rx-follows', '');
      }
      const re = /^(Not followed by anyone you|Followed by )/;
      for (const el of head.querySelectorAll<HTMLElement>('div, span, a')) {
        if (el.hasAttribute('data-rx-meta')) continue;
        const t = el.textContent?.trim() ?? '';
        if (re.test(t) && ![...el.children].some((c) => re.test(c.textContent?.trim() ?? ''))) {
          // Only worth saying when someone you follow does follow them.
          if (/^Not followed/.test(t)) {
            // The whole block goes, not just its words: its box kept a
            // line's height and margin of empty space above the tabs.
            let block: HTMLElement = el;
            while (block.parentElement && block.parentElement !== head && head.contains(block.parentElement)) block = block.parentElement;
            block.setAttribute('data-rx-hide', 'not-followed');
            continue;
          }
          el.setAttribute('data-rx-meta', '');
          el.parentElement?.setAttribute('data-rx-meta-row', '');
          el.previousElementSibling?.setAttribute('data-rx-meta-prev', '');
        }
      }
    }

    let asideCount = { grok: 0, emoji: 0 };
    function countAside() {
      const next = { grok: 0, emoji: 0 };
      for (const row of document.querySelectorAll<HTMLElement>('[data-rx-aside]')) next[row.dataset.rxAside as 'grok' | 'emoji']++;
      if (next.grok !== asideCount.grok || next.emoji !== asideCount.emoji) {
        asideCount = next;
        ui?.aside(next, html.hasAttribute('data-rx-reveal'));
      }
    }

    // ── Home: Following first, and a line where you left off ────────────────
    let markedId: string | null = null;
    const seenStart = readSeen(); // frozen for this page load
    let seenMax = seenStart;
    let seenTimer = 0;
    const io = new IntersectionObserver(
      (entries) => {
        if (!followingActive()) return;
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const id = postId(e.target as HTMLElement);
          if (id && !isRepost(e.target as HTMLElement) && (!seenMax || BigInt(id) > BigInt(seenMax.id))) {
            seenMax = { id, at: Date.now() };
            clearTimeout(seenTimer);
            seenTimer = window.setTimeout(() => void browser.storage.local.set({ 'rx:seen': seenMax }), 1500);
          }
        }
      },
      { threshold: 0.6 },
    );

    type HomeTabEntry = { feed: HomeFeed; el: HTMLElement; label: string; id: string; selected: boolean };

    function tabLabel(tab: Element): string {
      return (tab.textContent ?? '').replace(/\s+/g, ' ').trim();
    }
    function isForYouTab(tab: HTMLElement): boolean {
      return tab.dataset.pinnedTimeline === 'for-you' || /^for you$/i.test(tabLabel(tab));
    }
    function isFollowingTab(tab: HTMLElement): boolean {
      return tab.dataset.pinnedTimeline === 'following' || /^following$/i.test(tabLabel(tab));
    }
    function homeTablist(): HTMLElement | null {
      if (route !== 'home') return null;
      const nextList = document.querySelector<HTMLElement>('main [role="tablist"]:has([data-pinned-timeline])');
      if (nextList) return nextList;
      const candidates = document.querySelectorAll<HTMLElement>(
        '[aria-label="Home timeline"] [role="tablist"], [data-testid="primaryColumn"] [role="tablist"], main [role="tablist"]',
      );
      for (const list of candidates) {
        if (list.closest('article, [data-testid="toolBar"], [role="dialog"], [data-rx-hide="composer"]')) continue;
        const tabs = [...list.querySelectorAll<HTMLElement>('[role="tab"]')];
        if (tabs.some((t) => isFollowingTab(t) || isForYouTab(t))) return list;
      }
      return null;
    }
    function homeTabs(): HomeTabEntry[] {
      const list = homeTablist();
      if (!list) return [];
      const out: HomeTabEntry[] = [];
      const seenIds = new Set<string>();
      for (const el of list.querySelectorAll<HTMLElement>('[role="tab"]')) {
        const label = tabLabel(el);
        const selected = el.getAttribute('aria-selected') === 'true';
        if (isFollowingTab(el)) {
          out.push({ feed: 'following', el, label, id: 'following', selected });
        } else if (isForYouTab(el)) {
          out.push({ feed: 'for-you', el, label, id: 'for-you', selected });
        } else if (label) {
          const baseId = el.dataset.pinnedTimeline || label;
          let id = baseId;
          let n = 2;
          while (seenIds.has(id)) id = `${baseId}#${n++}`;
          seenIds.add(id);
          out.push({ feed: `list:${id}`, el, label, id, selected });
        }
      }
      return out;
    }

    function syncHomeTabs() {
      if (route !== 'home') {
        if (activeHomeFeed !== null && !pendingFeed) {
          activeHomeFeed = null;
          ui?.update(s);
        }
        return;
      }
      const tabs = homeTabs();
      if (!tabs.length) return;
      livePinnedSeen = true;

      const nextPinned: PinnedList[] = tabs
        .filter((t) => t.feed.startsWith('list:'))
        .map((t) => ({ id: t.id, label: t.label }));
      let changed = false;
      if (nextPinned.length > 0) {
        emptyPinnedSince = 0;
        if (JSON.stringify(nextPinned) !== JSON.stringify(pinnedLists)) {
          pinnedLists = nextPinned;
          writePinnedMirror(pinnedLists);
          void browser.storage.local.set({ [PINNED_KEY]: pinnedLists });
          changed = true;
        }
      } else if (pinnedLists.length > 0) {
        if (!emptyPinnedSince) emptyPinnedSince = performance.now();
        else if (performance.now() - emptyPinnedSince > 2500) {
          emptyPinnedSince = 0;
          pinnedLists = [];
          writePinnedMirror(pinnedLists);
          void browser.storage.local.set({ [PINNED_KEY]: pinnedLists });
          changed = true;
        }
      }

      if (pendingFeed) {
        if (Date.now() - pendingFeedAt > 8000) {
          pendingFeed = null;
        } else {
          const target = tabs.find((t) => t.feed === pendingFeed);
          if (target) {
            if (target.selected) {
              pendingFeed = null;
              homeOpened = true;
            } else if (Date.now() - lastFeedClick >= 400) {
              lastFeedClick = Date.now();
              homeOpened = true;
              target.el.click();
              requestAnimationFrame(() => syncHomeTabs());
            }
          }
        }
      }

      const sel = tabs.find((t) => t.selected)?.feed ?? null;
      const shownActive = pendingFeed ?? sel;
      if (shownActive !== activeHomeFeed) {
        activeHomeFeed = shownActive;
        changed = true;
      }
      if (changed) ui?.update(s);
    }

    function goFeed(feed: HomeFeed) {
      homeOpened = true;
      if (route === 'home') {
        const target = homeTabs().find((t) => t.feed === feed);
        if (target) {
          if (target.selected) {
            pendingFeed = null;
            if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'smooth' });
            else target.el.click();
          } else {
            pendingFeed = feed;
            pendingFeedAt = Date.now();
            lastFeedClick = Date.now();
            target.el.click();
            activeHomeFeed = feed;
            ui?.update(s);
            requestAnimationFrame(() => syncHomeTabs());
            window.setTimeout(syncHomeTabs, 160);
          }
          return;
        }
      }
      pendingFeed = feed;
      pendingFeedAt = Date.now();
      lastFeedClick = 0;
      activeHomeFeed = feed;
      if (route !== 'home') go('/home');
      else {
        ui?.update(s);
        syncHomeTabs();
      }
    }

    function followingTab(): HTMLElement | null {
      return homeTabs().find((t) => t.feed === 'following')?.el ?? null;
    }
    function followingActive() {
      return followingTab()?.getAttribute('aria-selected') === 'true';
    }

    function postId(el: HTMLElement) {
      const href =
        el.querySelector<HTMLElement>('[data-href*="/status/"]')?.dataset.href ??
        (el.matches('[data-href]') ? el.dataset.href : undefined) ??
        // (The first <time> can belong to a quoted post, which is not a link:
        // take the first one that is.)
        el.querySelector('a[href*="/status/"] time')?.closest('a')?.getAttribute('href') ??
        el.dataset.rxPid ??
        undefined;
      return href?.match(/\/status\/(\d+)/)?.[1];
    }
    function isRepost(el: HTMLElement) {
      const ctx = el.querySelector('[data-testid="socialContext"], article > .text-subtext2');
      return /repost/i.test(ctx?.textContent ?? '');
    }

    // Home opens on one timeline: when home is opened on the other tab (X's
    // memory), switch once. After that the tabs are the reader's: a click on
    // "for you" stays on for you (it used to be switched straight back), and
    // coming back to home with the back button keeps the tab that was open.
    let lastHold = 0;
    window.addEventListener('popstate', () => {
      lastPop = Date.now();
      requestAnimationFrame(() => syncHomeTabs());
    });
    document.addEventListener('click', (e) => {
      if (e.isTrusted && route === 'home' && (e.target as Element | null)?.closest?.('main [role="tab"]')) {
        homeOpened = true;
        pendingFeed = null;
        requestAnimationFrame(() => syncHomeTabs());
        window.setTimeout(syncHomeTabs, 160);
      }
    }, true);
    function holdHomeTab(which: 'for you' | 'following') {
      if (homeOpened || pendingFeed) return;
      const tab =
        which === 'following'
          ? followingTab()
          : (homeTabs().find((t) => t.feed === 'for-you')?.el ?? null);
      if (!tab) return;
      if (tab.getAttribute('aria-selected') === 'true') return void (homeOpened = true);
      if (Date.now() - lastHold < 1500) return;
      lastHold = Date.now();
      tab.click();
      requestAnimationFrame(() => syncHomeTabs());
      window.setTimeout(syncHomeTabs, 160);
    }

    function home() {
      hideComposer();
      if (!followingActive()) return;

      const rows = [...document.querySelectorAll<HTMLElement>(`main :is(${ROW}):has(article)`)];
      rows.forEach((row, i) => {
        const id = postId(row);
        if (!id) return;
        if (row.dataset.rxObserved !== id) {
          row.dataset.rxObserved = id; // classic recycles cells, so key by post
          io.observe(row);
        }
        if (!markedId && s.marker && seenStart && i > 0 && !isRepost(row) && BigInt(id) <= BigInt(seenStart.id)) markedId = id;
        if (markedId === id) row.setAttribute('data-rx-mark', `you were here · ${clock(seenStart!.at)}`);
        else row.removeAttribute('data-rx-mark');
      });
    }

    // The inline "What's happening?" box: the reading room has a write key.
    function hideComposer() {
      const main = document.querySelector('main');
      if (!main || main.querySelector('[data-rx-hide="composer"]')) return;
      const box = main.querySelector('[contenteditable="true"], textarea');
      if (!box || box.closest('[role="dialog"]')) return;
      let el: Element = box;
      while (el.parentElement && el.parentElement !== main) {
        const p: Element = el.parentElement;
        if ([...p.children].some((c) => c !== el && c.querySelector(`section, article, [role="tablist"], ${ROW}`))) break;
        el = p;
      }
      if (el !== main && !el.querySelector('article, [role="tablist"]')) el.setAttribute('data-rx-hide', 'composer');
    }

    function readSeen(): { id: string; at: number } | null {
      try {
        const v = JSON.parse(localStorage.getItem('rx:seen') ?? 'null');
        return v && /^\d+$/.test(v.id) ? v : null;
      } catch {
        return null;
      }
    }
    void browser.storage.local.get('rx:seen').then((got) => {
      const v = got['rx:seen'] as { id?: string } | undefined;
      if (v?.id && /^\d+$/.test(v.id)) {
        try {
          localStorage.setItem('rx:seen', JSON.stringify(v));
        } catch {}
      }
    });
    addEventListener('pagehide', () => {
      if (seenMax) {
        try {
          localStorage.setItem('rx:seen', JSON.stringify(seenMax));
        } catch {}
      }
    });

    // ── ✦ High-signal posts ──────────────────────────────────────────────────
    // Numbers come from X's own label on the action row ("3 replies, 1 repost,
    // 48 likes, 11 bookmarks, 2712 views"), age from the post id (a snowflake).
    // Saves weigh most: a bookmark means "worth keeping", a like is applause.
    // A post is marked when it sits in the top 5% of what you've scrolled past.
    const sigSeen: number[] = (() => {
      try {
        const v = JSON.parse(localStorage.getItem('rx:sig') ?? '[]');
        return Array.isArray(v) ? v.filter((n) => typeof n === 'number').slice(-500) : [];
      } catch {
        return [];
      }
    })();
    addEventListener('pagehide', () => {
      try {
        localStorage.setItem('rx:sig', JSON.stringify(sigSeen.slice(-500)));
      } catch {}
    });

    function metric(label: string, word: string) {
      const m = label.match(new RegExp(`([\\d,.]+)\\s*${word}`, 'i'));
      return m ? Number(m[1]!.replace(/,/g, '')) || 0 : 0;
    }

    function signals() {
      if (!s.signal) return;
      for (const art of document.querySelectorAll<HTMLElement>('main article')) {
        if (art.parentElement?.closest('article')) continue;
        const href =
          art.querySelector('time')?.closest('a')?.getAttribute('href') ??
          art.closest<HTMLElement>('[data-href]')?.dataset.href;
        const id = href?.match(/\/status\/(\d+)/)?.[1];
        if (!id || art.dataset.rxSigId === id) continue;
        const label = art.querySelector('[role="group"][aria-label]')?.getAttribute('aria-label') ?? '';
        if (!label) continue; // counts not rendered yet
        art.dataset.rxSigId = id;
        art.removeAttribute('data-rx-signal');
        const replies = metric(label, 'repl');
        const reposts = metric(label, 'repost');
        const likes = metric(label, 'like');
        const saves = metric(label, 'bookmark');
        const views = metric(label, 'view');
        const posted = Number((BigInt(id) >> 22n) + 1288834974657n);
        const hours = Math.max(0, (Date.now() - posted) / 3.6e6);
        const velocity = (likes + 2 * reposts + 4 * saves) / Math.pow(hours + 2, 1.5);
        const saveRate = views ? saves / views : 0;
        const score = velocity * (1 + Math.min(saveRate * 100, 5));
        sigSeen.push(score);
        if (sigSeen.length > 500) sigSeen.shift();
        if (replies > likes && likes > 20) continue; // argued with, not valued
        let top = false;
        let pct = 0;
        if (sigSeen.length >= 30) {
          const sorted = [...sigSeen].sort((a, b) => a - b);
          const rank = sorted.findIndex((v) => v >= score);
          pct = Math.max(1, Math.round((1 - rank / sorted.length) * 100));
          top = score >= (sorted[Math.floor(sorted.length * 0.95)] ?? Infinity) && score > 0;
        } else {
          top = saveRate >= 0.015 && likes >= 100;
        }
        if (!top) continue;
        art.setAttribute('data-rx-signal', '');
        const why = [pct ? `top ${pct}%` : 'standout', saveRate ? `${(saveRate * 100).toFixed(saveRate < 0.01 ? 2 : 1)}% saved` : ''].filter(Boolean).join(' · ');
        art.querySelector('[data-rx-time]')?.setAttribute('data-rx-why', why);
      }
    }

    // ── Auto-translate: X's own ─────────────────────────────────────────────
    // When X offers "Show translation", it is clicked as the post comes up
    // from just below the fold (600px ahead), so the added height lands off
    // screen and the list never jumps under what you're reading.
    const trIo = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          trIo.unobserve(e.target);
          translatePost(e.target as HTMLElement);
        }
      },
      { rootMargin: '0px 0px 600px 0px' },
    );

    function watchTranslations() {
      if (!s.enabled || !s.translate) return;
      for (const art of document.querySelectorAll<HTMLElement>('main article, [aria-modal="true"] article')) {
        const id = postId(art) ?? '';
        if (art.dataset.rxTrId === id) continue;
        art.dataset.rxTrId = id; // classic recycles post elements: key by post
        trIo.observe(art);
      }
    }

    // ── Ledger: under a post, one gray line of what happened
    // ("2.9K likes · 158 reposts · 12 replies"); the verbs wait for a hover.
    // Your own marks (liked, kept, reposted) stay, in the accent.
    // Modules that are not posts: suggestions, trends, "Discover more".
    function modules() {
        for (const h of document.querySelectorAll<HTMLElement>(`main :is(${ROW}) :is(h2, h3, [role="heading"]):not([data-rx-seen])`)) {
          h.setAttribute('data-rx-seen', '');
          const row = h.closest(ROW);
          if (!row || row.querySelector('article')) continue;
          const t = h.textContent?.trim() ?? '';
          if (NOISE.test(t)) {
            row.setAttribute('data-rx-hide', 'module');
            if (/discover more|more posts|related posts/i.test(t)) row.setAttribute('data-rx-discover', '');
          }
        }
        for (const d of document.querySelectorAll('[data-rx-discover]')) {
          for (let n = d.nextElementSibling; n; n = n.nextElementSibling) if (n.getAttribute('data-rx-hide') !== 'discover') n.setAttribute('data-rx-hide', 'discover');
        }
    }

    function ledger(only?: Iterable<Element>) {
      if (app !== 'classic') return;
      const n = (g: Element, sel: string) => g.querySelector(sel)?.querySelector('[data-testid="app-text-transition-container"]')?.textContent?.trim() ?? '';
      const say = (v: string, one: string, many: string) => (v && v !== '0' ? `${v} ${v === '1' ? one : many}` : '');
      const groups: HTMLElement[] = only
        ? [...only].flatMap((a) => (a.matches('[data-rx-focal]') ? [] : [...a.querySelectorAll<HTMLElement>('[role="group"]')]))
        : [...document.querySelectorAll<HTMLElement>('main article:not([data-rx-focal]) [role="group"]')];
      for (const g of groups) {
        const like = n(g, '[data-testid="like"], [data-testid="unlike"]');
        const rt = n(g, '[data-testid="retweet"], [data-testid="unretweet"]');
        const re = n(g, '[data-testid="reply"]');
        const line = [say(like, 'like', 'likes'), say(rt, 'repost', 'reposts'), say(re, 'reply', 'replies')].filter(Boolean).join(' · ');
        const kept = !!g.querySelector('[data-testid="removeBookmark"]');
        const liked = !!g.querySelector('[data-testid="unlike"]');
        const state = [
          kept ? (s.keep ? 'kept' : 'saved') : '',
          liked && !(kept && s.keep) ? 'liked' : '',
          g.querySelector('[data-testid="unretweet"]') ? 'reposted' : '',
        ].filter(Boolean).join(' · ');
        if (g.dataset.rxLedger !== line) g.dataset.rxLedger = line;
        // A word with no number gets no room for one (X keeps 4px), so the row's gaps stay even.
        for (const b of g.querySelectorAll<HTMLElement>('button, a')) {
          const none = !b.querySelector('[data-testid="app-text-transition-container"]')?.textContent?.trim();
          if (none !== b.hasAttribute('data-rx-n0')) b.toggleAttribute('data-rx-n0', none);
        }
        if (state) {
          if (g.dataset.rxState !== state) g.dataset.rxState = state;
        } else if (g.hasAttribute('data-rx-state')) g.removeAttribute('data-rx-state');
      }
    }

    // X's own button: "Show translation" in feeds, "Translate post" on a
    // post's page. It can render a beat after the post, so look a few times.
    function translatePost(art: HTMLElement, tries = 4) {
      if (!art.isConnected) return;
      for (const el of art.querySelectorAll<HTMLElement>('span, button, [role="button"]')) {
        // Only X's own control: never words inside a post, a quoted post, a name or a link, which anyone can
        // write ("Show translation" as a display name or a reply would otherwise be clicked, and open it).
        if (el.closest(`${TEXT}, [data-testid="User-Name"], a[href]`)) continue;
        if (el.childElementCount === 0 && /^(show translation|translate post)$/i.test(el.textContent?.trim() ?? '')) {
          (el.closest('button, [role="button"]') as HTMLElement | null ?? el).click();
          return;
        }
      }
      if (tries > 0 && art.querySelector('[data-testid="tweetText"][lang]:not([lang^="en"])')) window.setTimeout(() => translatePost(art, tries - 1), 500);
    }

    // Feeds only offer X's translation for some languages. A post in another
    // language with no offer gets a plain "translate" in its action row; it
    // opens the post, where X's "Translate post" is clicked for you.
    const myLang = (html.lang || navigator.language || 'en').slice(0, 2).toLowerCase();
    function offerTranslate(art: Element): boolean {
      // (An opened post too: X does not offer its own translation for every
      // language there. If X's line does turn up, this word is taken away.)
      if (art.parentElement?.closest('article')) return true;
      const lang = art.querySelector('[data-testid="tweetText"][lang]')?.getAttribute('lang')?.toLowerCase() ?? '';
      const has = art.querySelector('[data-rx-tr]');
      // X's language guess is shaky on short posts ("jensen huangs mating
      // song" comes back as something else), so the text has to agree: other
      // scripts count; Latin-script text only when there's enough of it.
      const text = art.querySelector('[data-testid="tweetText"]')?.textContent ?? '';
      const letters = text.replace(/[\s\d\p{P}\p{S}]/gu, '');
      const nonLatin = letters.replace(/[\p{Script=Latin}]/gu, '').length;
      const sure = letters.length > 0 && (nonLatin / letters.length > 0.3 || (myLang !== 'en' ? letters.length > 20 : letters.length > 60 && /[^\x00-\x7f]/.test(letters)));
      const foreign = sure && !!lang && !/^(und|zxx|q)/.test(lang) && lang.slice(0, 2) !== myLang;
      const offered = [...art.querySelectorAll('[data-rx-meta]')].some((m) => /translat|show original/i.test(m.textContent ?? ''));
      if (!foreign || offered) {
        has?.remove();
        return !!art.querySelector('[role="group"]');
      }
      if (has) return true;
      const right = art.querySelector('[role="group"] > [data-rx-right]');
      if (!right) return false;
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('data-rx-tr', '');
      b.textContent = 'translate';
      right.before(b);
      return true;
    }

    // The page's scroll position is read once per scroll event, in one place
    // (the chrome listener below), and handed on.
    let noteY: (y: number) => void = () => {};

    // ── Back between a profile's tabs (replies → posts with the arrow) ──
    // X, on its own, scrolls the page down to the first post for one frame
    // and then back to the top: the whole profile flashes. If you left the
    // tab you are returning to at its top, the page is held there while X
    // makes that detour, so only the tab changes.
    {
      const TAB = /^\/([^/]+)(?:\/(?:with_replies|reposts|media|highlights|articles|likes|superfollows))?\/?$/;
      let seenY = 0;
      let seenPath = location.pathname;
      const left = new Map<string, number>(); // where each page was when it was left
      let holdUntil = 0;
      const moved = () => {
        const p = location.pathname;
        if (p === seenPath) return;
        left.set(seenPath, seenY);
        seenPath = p;
      };
      addEventListener(
        'scroll',
        () => {
          moved();
          // Position is only read here during the short hold after a back.
          if (holdUntil && performance.now() < holdUntil) {
            if (scrollY > 40) window.scrollTo({ top: 0, behavior: 'instant' });
          } else holdUntil = 0;
        },
        { passive: true, capture: true },
      );
      noteY = (y) => {
        if (location.pathname === seenPath && !holdUntil) seenY = y;
      };
      addEventListener('popstate', () => {
        const from = TAB.exec(seenPath);
        const to = TAB.exec(location.pathname);
        moved();
        if (s.enabled && from && to && from[1] === to[1] && (left.get(location.pathname) ?? 0) < 5) holdUntil = performance.now() + 450;
      });
    }

    // ── Chrome that steps back: the page header slides away while you read
    // down and returns the moment you scroll up; the rail dims meanwhile.
    let lastY = 0;
    let idle = 0;
    addEventListener(
      'scroll',
      () => {
        const y = scrollY;
        noteY(y);
        const dir = y > lastY + 4 ? 'down' : y < lastY - 4 ? 'up' : null;
        // Only on a real change: rewriting <html>'s attribute every 4px of
        // scroll made the browser re-check every rule keyed to it.
        const want = dir && (y < 140 ? 'up' : dir);
        if (want && html.dataset.rxScroll !== want) html.dataset.rxScroll = want;
        // At the very top there is nothing sliding under the header: no fade.
        if ((y > 8) !== html.hasAttribute('data-rx-scrolled')) toggleAttr('data-rx-scrolled', y > 8);
        // Past the profile's own name: the header may carry it.
        if ((y > 300) !== html.hasAttribute('data-rx-past')) toggleAttr('data-rx-past', y > 300);
        lastY = y;
        ui?.scrolling(true);
        clearTimeout(idle);
        idle = window.setTimeout(() => ui?.scrolling(false), 700);
      },
      { passive: true },
    );

    function markHeader() {
      if (document.querySelector('[data-rx-header]')) return;
      const main = document.querySelector('[data-testid="primaryColumn"], main');
      if (!main) return;
      // The first sticky element near the top of the column is the page header.
      const walk = (el: Element, depth: number): Element | null => {
        if (depth > 5) return null;
        for (const c of el.children) {
          if (getComputedStyle(c).position === 'sticky') return c;
          const found = walk(c, depth + 1);
          if (found) return found;
        }
        return null;
      };
      walk(main, 0)?.setAttribute('data-rx-header', '');
    }

    // An opened post with nothing above it belongs at the very top. X places
    // it by a header height it assumes rather than reads, which with this
    // header's extra air left the page 20px down for a few frames before X
    // corrected itself: a visible hop. For a second and a half after the
    // address changes, and only until the reader scrolls, such a small
    // offset is put back before it is painted.
    {
      let guardHref = '';
      let guardUntil = 0;
      let inputAt = 0;
      const input = () => (inputAt = performance.now());
      for (const ev of ['wheel', 'touchstart', 'keydown'] as const) addEventListener(ev, input, { passive: true, capture: true });
      addEventListener(
        'scroll',
        () => {
          if (!s.enabled || route !== 'status') return;
          const now = performance.now();
          if (location.href !== guardHref) {
            guardHref = location.href;
            guardUntil = now + 1500;
          }
          if (now > guardUntil || inputAt > guardUntil - 1500 || scrollY <= 0 || scrollY > 40) return;
          const first = document.querySelector<HTMLElement>('main article');
          const id = location.pathname.match(/\/status\/(\d+)/)?.[1];
          if (first && id && (first.hasAttribute('data-rx-focal') || first.querySelector(`a[href*="/status/${id}"] time`) || !first.querySelector('a time'))) window.scrollTo({ top: 0, behavior: 'instant' });
        },
        { passive: true },
      );
    }

    // Pointer on an action row: tooltips there only repeat the word.
    addEventListener(
      'mouseover',
      (e) => {
        hoverEl = e.target as Element;
        const on = !!(e.target as Element).closest?.('article [role="group"], [aria-modal="true"] [role="group"]');
        if (on !== html.hasAttribute('data-rx-on-actions')) toggleAttr('data-rx-on-actions', on);
      },
      { passive: true },
    );

    // "↑ posted": one smooth scroll to the top, then the new posts.
    // X's own click scrolled while it inserted posts, and the two fought. Now
    // the click is held; the page glides up on its own easing (a long way up
    // is a quick dip and a jump to the last screen and a half, so the list
    // never has to render everything in between); only at the top does X's
    // pill get its click, and the posts that arrive fade in.
    let flying = false;
    let passing = false;
    let abortFly = false;
    const stopFly = () => flying && (abortFly = true);
    addEventListener('wheel', stopFly, { passive: true });
    addEventListener('touchstart', stopFly, { passive: true });
    addEventListener('keydown', stopFly);
    const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
    const frame = () => new Promise<number>((r) => requestAnimationFrame(r));
    const wait = (ms: number) => new Promise((r) => window.setTimeout(r, ms));
    async function glideTop() {
      flying = true;
      abortFly = false;
      html.dataset.rxScroll = 'up';
      const far = innerHeight * 1.5;
      if (scrollY > far) {
        html.setAttribute('data-rx-dip', '');
        await wait(140);
        window.scrollTo({ top: far, behavior: 'instant' });
        await frame();
        html.removeAttribute('data-rx-dip');
      }
      const from = scrollY;
      const dur = Math.min(620, 320 + from * 0.18);
      const t0 = await frame();
      for (let now = t0; !abortFly; now = await frame()) {
        const t = Math.min(1, (now - t0) / dur);
        window.scrollTo({ top: Math.round(from * (1 - ease(t))), behavior: 'instant' });
        if (t === 1) break;
      }
      flying = false;
      return !abortFly;
    }
    document.addEventListener(
      'click',
      (e) => {
        if (!s.enabled || passing) return;
        const pill = (e.target as Element).closest?.<HTMLElement>('button:has([data-testid="pillLabel"])');
        if (!pill) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (flying) return;
        void glideTop().then((ok) => {
          if (!ok) return;
          for (const c of document.querySelectorAll('main [data-testid="cellInnerDiv"]')) c.setAttribute('data-rx-old', '');
          html.setAttribute('data-rx-fresh', '');
          const target =
            (pill.isConnected ? pill : null) ??
            document.querySelector<HTMLElement>('button:has([data-testid="pillLabel"])') ??
            [...document.querySelectorAll<HTMLElement>('main [data-testid="cellInnerDiv"] [role="button"], main [data-testid="cellInnerDiv"] button')].find((b) =>
              /^show [\d,.]+k? posts?$/i.test(b.textContent?.trim() ?? ''),
            );
          passing = true;
          target?.click();
          passing = false;
          window.setTimeout(() => {
            html.removeAttribute('data-rx-fresh');
            for (const c of document.querySelectorAll('[data-rx-old]')) c.removeAttribute('data-rx-old');
          }, 1200);
        });
      },
      true,
    );

    // A cut post opens where you read it: tapping its text (not a link in it)
    // clicks X's hidden "Show more" instead of opening the post's page.
    document.addEventListener(
      'click',
      (e) => {
        if (!s.enabled) return;
        const t = e.target as Element;
        const text = t.closest?.('[data-testid="tweetText"], [dir="auto"].whitespace-pre-wrap');
        if (!text || text.closest('[role="link"]') || t.closest('a')) return;
        const more = text.closest('article')?.querySelector<HTMLElement>('[data-testid="tweet-text-show-more-link"], [data-rx-more]');
        if (!more) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        (more.closest('button, [role="button"], a') as HTMLElement | null ?? more).click();
      },
      true,
    );

    // "read more": the full text unveils top-down from where the cut was,
    // instead of snapping in. Only a mask animates; the height is X's.
    document.addEventListener(
      'click',
      (e) => {
        if (!s.enabled) return;
        const more = (e.target as Element).closest?.('[data-rx-more], [data-testid="tweet-text-show-more-link"]');
        const art = more?.closest('article');
        const text = art?.querySelector<HTMLElement>('[data-testid="tweetText"], [dir="auto"].whitespace-pre-wrap');
        if (!art || !text) return;
        art.style.setProperty('--rx-h0', `${Math.round(text.getBoundingClientRect().height)}px`);
        art.removeAttribute('data-rx-unveil');
        requestAnimationFrame(() => art.setAttribute('data-rx-unveil', ''));
        window.setTimeout(() => art.removeAttribute('data-rx-unveil'), 900);
      },
      true,
    );

    // The selected "posts" tab opens a menu (posts · highlights) when clicked
    // again: on profiles that click does nothing now.
    document.addEventListener(
      'click',
      (e) => {
        if (!s.enabled || route !== 'profile') return;
        const tab = (e.target as Element).closest?.('[data-testid="primaryColumn"] [role="tab"][aria-haspopup="menu"]');
        // (Not the media tab: its menu is how you get from videos to photos.)
        if (tab && tab.getAttribute('aria-selected') === 'true' && !/\/media\/?$/.test(tab.getAttribute('href') ?? '')) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
      true,
    );

    // Links carry their full address as a title, which the browser shows as
    // its own (unstyleable) tooltip. The link text and the browser's status
    // corner already say where it goes: the title goes the moment you point.
    document.addEventListener(
      'mouseover',
      (e) => {
        if (!s.enabled) return;
        const a = (e.target as Element).closest?.('a[title]');
        if (a && a.closest('#react-root, #layers')) a.removeAttribute('title');
      },
      { capture: true, passive: true },
    );

    // A post cut short ("… more" after its last line): marked on the post, so
    // the CSS needs no :has() over every article.
    function moreMarks(only?: Iterable<HTMLElement>) {
      for (const art of only ?? document.querySelectorAll<HTMLElement>('main article, [aria-modal="true"] article')) {
        if (art.dataset.testid === 'notification') {
          const faces = art.querySelector('ul[role="list"]')?.parentElement;
          if (faces && !faces.hasAttribute('data-rx-faces')) faces.setAttribute('data-rx-faces', '');
          continue;
        }
        const more = !!art.querySelector('[data-testid="tweet-text-show-more-link"], [data-rx-more]');
        if (more !== art.hasAttribute('data-rx-hasmore')) art.toggleAttribute('data-rx-hasmore', more);
      }
    }

    // The opened post draws no lines of its own (X boxes its date row, its
    // action row and its reply field): every visible border inside it and
    // its reply field is switched off, found by looking, whatever element X
    // uses. The one line left is the row's divider, before the replies.
    function focalLines(art: HTMLElement) {
      if (!art.isConnected) return;
      const cell = art.closest('[data-testid="cellInnerDiv"]') ?? art;
      for (const el of cell.querySelectorAll<HTMLElement>('div, nav, section')) {
        if (el.hasAttribute('data-rx-noline') || el.closest('[data-rx-quote], [data-testid="card.wrapper"], [data-testid="tweetPhoto"]')) continue;
        const cs = getComputedStyle(el);
        if ((parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none') || (parseFloat(cs.borderBottomWidth) > 0 && cs.borderBottomStyle !== 'none')) {
          if (el === cell.firstElementChild) continue; // the row's own divider
          el.setAttribute('data-rx-noline', '');
        }
      }
    }

    // "Replying to @…" in the reply field under an opened post: a button with
    // the words and a span of names. Its row goes, focused or not.
    function replyingRows() {
      // The reply field's outer box (editor + button), for its filled style.
      const field = document.querySelector('[data-testid="inline_reply_offscreen"] [data-rx-composer]');
      if (field && !field.hasAttribute('data-rx-replyfield')) field.setAttribute('data-rx-replyfield', '');
      for (const b of document.querySelectorAll<HTMLElement>('[data-testid="inline_reply_offscreen"] :is(button, [role="button"]):not([data-rx-rt])')) {
        b.setAttribute('data-rx-rt', '');
        if (!/^replying to\b/i.test(b.textContent?.trim() ?? '')) continue;
        let row: Element = b;
        while (row.parentElement && !row.parentElement.querySelector('.DraftEditor-root, [data-testid^="tweetTextarea_"]')) row = row.parentElement;
        row.setAttribute('data-rx-hide', 'replying');
      }
    }
    let focalLinesQueued = false;

    // The reply field under an opened post opens expanded (its tools shown):
    // X builds the toolbar only once the field has had focus, and keeps it.
    // Focused for a moment without scrolling, then let go, once per post.
    let expandedFor = '';
    let expandedAt = 0;
    function expandReply() {
      if (route !== 'status') return;
      const box = document.querySelector('[data-testid="inline_reply_offscreen"]');
      const ed = box?.querySelector<HTMLElement>('.public-DraftEditor-content, [data-testid="tweetTextarea_0"]');
      if (!box || !ed) return;
      // Once per post page, and again whenever X folds the box back up (it
      // does after you send a reply, which left a tall empty gap where the
      // tools had been): at most one try a second.
      const now = performance.now();
      if (expandedFor === location.pathname && (box.querySelector('[data-testid="toolBar"]') || now - expandedAt < 1000)) return;
      expandedAt = now;
      expandedFor = location.pathname;
      if (box.querySelector('[data-testid="toolBar"]')) return;
      const active = document.activeElement as HTMLElement | null;
      ed.focus({ preventScroll: true });
      requestAnimationFrame(() => {
        ed.blur();
        if (active && active !== document.body && active.isConnected) active.focus({ preventScroll: true });
      });
    }

    // ── Code in posts ───────────────────────────────────────────────────────
    // X has no code formatting, so people type it: ``` fences and `inline`.
    // A post with backticks is shown as a formatted copy (fences become a mono
    // block, inline code a mono run, the backticks gone); X's own text stays,
    // hidden, so its re-renders never fight ours. Links in the copy hand their
    // click to X's original link. Re-done when X's text changes (show more).
    const CODE = /```|`[^`\n]+`/;
    const codeLinks = new WeakMap<Element, HTMLElement>();
    function codeText(only?: Iterable<HTMLElement>) {
      const arts = only ?? document.querySelectorAll<HTMLElement>('main article, [aria-modal="true"] article');
      for (const art of arts) {
        if (!art.isConnected) continue;
        for (const t of art.querySelectorAll<HTMLElement>('[data-testid="tweetText"]:not([data-rx-codecopy])')) {
          const text = t.textContent ?? '';
          const sig = `${text.length}:${text.slice(0, 40)}`;
          if (t.dataset.rxCoded === sig) continue;
          const next = t.nextElementSibling;
          if (next?.hasAttribute('data-rx-codecopy')) next.remove();
          if (!CODE.test(text)) {
            t.removeAttribute('data-rx-coded');
            continue;
          }
          t.after(codeCopy(t));
          t.dataset.rxCoded = sig;
        }
      }
    }
    function codeCopy(t: HTMLElement): HTMLElement {
      // X's text as a flat run of strings and leaf elements (links, emoji).
      type Tok = string | Element;
      const toks: Tok[] = [];
      const walk = (n: Node) => {
        for (const c of n.childNodes) {
          if (c.nodeType === 3) toks.push(c.textContent ?? '');
          else if (c.nodeType === 1) {
            const el = c as Element;
            if (el.tagName === 'A' || el.tagName === 'IMG') {
              const k = el.cloneNode(true) as Element;
              if (el.tagName === 'A') codeLinks.set(k, el as HTMLElement);
              toks.push(k);
            } else walk(el);
          }
        }
      };
      walk(t);
      // Into lines.
      const lines: Tok[][] = [[]];
      for (const tok of toks) {
        if (typeof tok !== 'string') {
          lines[lines.length - 1]!.push(tok);
          continue;
        }
        tok.split('\n').forEach((part, i) => {
          if (i > 0) lines.push([]);
          if (part) lines[lines.length - 1]!.push(part);
        });
      }
      const out = t.cloneNode(false) as HTMLElement;
      out.removeAttribute('id');
      out.removeAttribute('data-rx-coded');
      out.setAttribute('data-rx-codecopy', '');
      const inline = (str: string, into: Node) => {
        let last = 0;
        for (const m of str.matchAll(/`([^`\n]+)`/g)) {
          if (m.index! > last) into.appendChild(document.createTextNode(str.slice(last, m.index)));
          const c = document.createElement('code');
          c.textContent = m[1]!;
          into.appendChild(c);
          last = m.index! + m[0].length;
        }
        if (last < str.length) into.appendChild(document.createTextNode(str.slice(last)));
      };
      let pre: HTMLElement | null = null;
      let afterBlock = false;
      const trimTail = () => {
        let n = out.lastChild;
        while (n && n.nodeType === 3 && !n.textContent!.trim()) {
          out.removeChild(n);
          n = out.lastChild;
        }
        if (n?.nodeType === 3) n.textContent = n.textContent!.replace(/\s+$/, '');
      };
      lines.forEach((line) => {
        const plain = line.every((x) => typeof x === 'string');
        const lt = line.map((x) => (typeof x === 'string' ? x : x.textContent ?? '')).join('');
        if (plain && /^\s*```[\w+-]*\s*$/.test(lt)) {
          if (pre) {
            pre = null;
            afterBlock = true;
          } else {
            trimTail();
            pre = document.createElement('pre');
            pre.setAttribute('data-rx-pre', '');
            out.appendChild(pre);
          }
          return;
        }
        if (pre) {
          if (pre.childNodes.length) pre.appendChild(document.createTextNode('\n'));
          for (const x of line) pre.appendChild(typeof x === 'string' ? document.createTextNode(x) : x);
          return;
        }
        if (afterBlock && !lt.trim()) return; // blank lines right after a block
        if (out.childNodes.length && !afterBlock) out.appendChild(document.createTextNode('\n'));
        afterBlock = false;
        for (const x of line) {
          if (typeof x === 'string') inline(x, out);
          else out.appendChild(x);
        }
      });
      return out;
    }
    document.addEventListener(
      'click',
      (e) => {
        const a = (e.target as Element).closest?.('[data-rx-codecopy] a');
        const orig = a && codeLinks.get(a);
        if (!orig?.isConnected) return;
        e.preventDefault();
        e.stopPropagation();
        orig.click();
      },
      true,
    );

    // ── Translate in place ──────────────────────────────────────────────────
    // "translate" asks X's own translation service (what its "Translate post"
    // button calls) and sets the result under the name, in place of the
    // words, with "translated from … · show original" beneath. Read-only.
    // If the request fails for any reason, it falls back to opening the post,
    // where X's own button is pressed for you.
    // BEARER is not a secret: it is the public token x.com's own web app sends with every API request (it
    // ships in X's page script), sent here with your session exactly as X's page sends it.
    const BEARER = 'AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';
    const trCache = new Map<string, { text: string; from: string }>();
    async function fetchTranslation(id: string): Promise<{ text: string; from: string } | null> {
      const hit = trCache.get(id);
      if (hit) return hit;
      const ct0 = document.cookie.match(/(?:^|;\s*)ct0=([^;]+)/)?.[1];
      if (!ct0) return null;
      const url = `/i/api/1.1/strato/column/None/tweetId=${id},destinationLanguage=None,translationSource=Some(Google),feature=None,timeout=None,onlyCached=None/translation/service/translateTweet`;
      const f: typeof fetch = (globalThis as { content?: { fetch?: typeof fetch } }).content?.fetch ?? fetch;
      try {
        const r = await f(url, {
          credentials: 'include',
          headers: {
            authorization: `Bearer ${BEARER}`,
            'x-csrf-token': ct0,
            'x-twitter-active-user': 'yes',
            'x-twitter-auth-type': 'OAuth2Session',
            'x-twitter-client-language': myLang,
          },
        });
        if (__E2E__) html.dataset.rxTrDebug = String(r.status);
        if (!r.ok) return null;
        const j = (await r.json()) as Record<string, unknown>;
        if (__E2E__) html.dataset.rxTrDebug += ' ' + Object.keys(j).join(',');
        const text = typeof j.translation === 'string' ? j.translation : typeof j.translatedText === 'string' ? j.translatedText : '';
        if (!text.trim()) return null;
        const from = typeof j.localizedSourceLanguage === 'string' ? j.localizedSourceLanguage : typeof j.sourceLanguage === 'string' ? j.sourceLanguage : '';
        const out = { text, from };
        trCache.set(id, out);
        return out;
      } catch (e) {
        if (__E2E__) html.dataset.rxTrDebug = 'threw ' + String(e);
        return null;
      }
    }
    // People for the palette: the lookup X's own search box makes as you
    // type, in X's order (the people you follow come first). Asked only while
    // the palette is open and something is typed.
    const peopleCache = new Map<string, Person[]>();
    async function findPeople(q: string): Promise<Person[]> {
      const hit = peopleCache.get(q);
      if (hit) return hit;
      const ct0 = document.cookie.match(/(?:^|;\s*)ct0=([^;]+)/)?.[1];
      if (!ct0) return [];
      const f: typeof fetch = (globalThis as { content?: { fetch?: typeof fetch } }).content?.fetch ?? fetch;
      try {
        const r = await f(`/i/api/1.1/search/typeahead.json?include_ext_is_blue_verified=1&include_ext_verified_type=1&q=${encodeURIComponent(q)}&src=search_box&result_type=users`, {
          credentials: 'include',
          headers: { authorization: `Bearer ${BEARER}`, 'x-csrf-token': ct0, 'x-twitter-active-user': 'yes', 'x-twitter-auth-type': 'OAuth2Session' },
        });
        if (!r.ok) return [];
        const j = (await r.json()) as { users?: Record<string, unknown>[] };
        const out: Person[] = (j.users ?? []).slice(0, 8).flatMap((u) => {
          const handle = typeof u.screen_name === 'string' ? u.screen_name : '';
          if (!/^\w{1,20}$/.test(handle)) return [];
          const sc = (u.social_context ?? {}) as { following?: boolean; followed_by?: boolean };
          // X's own line for the row ("You follow each other", "Following"), when it gives one.
          const rc = (u.result_context ?? {}) as { display_string?: unknown };
          const said = typeof rc.display_string === 'string' ? rc.display_string.toLowerCase().slice(0, 40) : '';
          const avatar = typeof u.profile_image_url_https === 'string' && u.profile_image_url_https.startsWith('https://pbs.twimg.com/') ? u.profile_image_url_https : '';
          return [{ handle, name: typeof u.name === 'string' ? u.name : handle, avatar, verified: !!(u.ext_is_blue_verified || u.verified), note: said || (sc.following && sc.followed_by ? 'you follow each other' : sc.following ? 'following' : sc.followed_by ? 'follows you' : '') }];
        });
        if (peopleCache.size > 60) peopleCache.clear();
        peopleCache.set(q, out);
        return out;
      } catch {
        return [];
      }
    }
    function showTranslation(art: HTMLElement, on: boolean) {
      art.toggleAttribute('data-rx-translated', on);
      const note = art.querySelector('[data-rx-trnote] button');
      if (note) note.textContent = on ? 'show original' : 'show translation';
    }

    document.addEventListener(
      'click',
      (e) => {
        const t = e.target as Element;
        const toggle = t.closest?.('[data-rx-trnote] button');
        if (toggle) {
          e.preventDefault();
          e.stopPropagation();
          const art = toggle.closest<HTMLElement>('article');
          if (art) showTranslation(art, !art.hasAttribute('data-rx-translated'));
          return;
        }
        const b = t.closest?.<HTMLElement>('[data-rx-tr]');
        if (!b) return;
        e.preventDefault();
        e.stopPropagation();
        const art = b.closest<HTMLElement>('article');
        const id = art && postId(art);
        const textEl = art?.querySelector<HTMLElement>('[data-testid="tweetText"]');
        const open = () => art?.querySelector<HTMLElement>('a:has(> time)')?.click();
        if (!art || !id || !textEl) return open();
        if (b.hasAttribute('data-rx-busy')) return;
        b.setAttribute('data-rx-busy', '');
        b.textContent = 'translating…';
        void fetchTranslation(id).then((tr) => {
          b.removeAttribute('data-rx-busy');
          b.textContent = 'translate';
          // The post may have scrolled away and been reused for another.
          if (!tr || !art.isConnected || postId(art) !== id) return tr ? undefined : open();
          art.querySelector('[data-rx-trbox]')?.remove();
          const box = document.createElement('div');
          box.setAttribute('data-rx-trbox', '');
          box.dataset.rxFor = id;
          const body = document.createElement('div');
          body.setAttribute('data-rx-trbody', '');
          body.textContent = tr.text;
          const note = document.createElement('div');
          note.setAttribute('data-rx-trnote', '');
          note.textContent = tr.from ? `translated from ${tr.from.toLowerCase()} · ` : 'translated · ';
          const tog = document.createElement('button');
          tog.type = 'button';
          note.append(tog);
          box.append(body, note);
          textEl.after(box);
          art.setAttribute('data-rx-hastr', '');
          showTranslation(art, true);
        });
      },
      true,
    );

    // ── keep: one button for like + save ────────────────────────────────────
    // The save button keeps its native job (bookmark) and, a beat later, the
    // post's like follows it: keeping likes it, un-keeping unlikes it.
    document.addEventListener(
      'click',
      (e) => {
        if (!s.enabled || !s.keep) return;
        const btn = (e.target as Element).closest?.('[data-testid="bookmark"], [data-testid="removeBookmark"], [data-engagement-action="bookmark"] button');
        const art = btn?.closest('article') ?? btn?.closest('[role="group"]');
        if (!btn || !art) return;
        const adding = btn.matches('[data-testid="bookmark"]') || btn.getAttribute('aria-pressed') === 'false';
        window.setTimeout(() => {
          const like = art.querySelector<HTMLElement>(
            adding
              ? '[data-testid="like"], [data-engagement-action="like"] button[aria-pressed="false"]'
              : '[data-testid="unlike"], [data-engagement-action="like"] button[aria-pressed="true"]',
          );
          like?.click();
          if (adding) {
            ui?.toast('kept', {
              label: 'undo',
              run: () => art.querySelector<HTMLElement>('[data-testid="removeBookmark"], [data-engagement-action="bookmark"] button[aria-pressed="true"]')?.click(),
            });
          }
        }, 80);
      },
      true,
    );

    // ── Loop ─────────────────────────────────────────────────────────────────
    // At most ~8 passes a second, and only posts that changed are re-read:
    // X rewrites nodes on every hover, and a pass per frame made hovering lag.
    let timer = 0;
    let last = 0;
    const run = () => {
      timer = 0;
      last = performance.now();
      if (!document.body) return;
      startUi();
      // On pages left as X draws them (broadcasts, spaces) the rail and
      // palette stand down too: X's own navigation is back.
      const uiEl = document.querySelector<HTMLElement>('x-minimal-ui');
      if (uiEl && (uiEl.style.display === 'none') !== bare) uiEl.style.display = bare ? 'none' : '';
      if (s.enabled && !bare) {
        timed('scan (all)', scan);
        if (!html.hasAttribute('data-rx-ready') && document.querySelector('main article, main [data-testid="cellInnerDiv"]')) markReady();
      } else {
        detectApp();
        checkRoute();
      }
    };
    // "This Post is from a suspended account. Learn more": X draws a gray box.
    // Here it's one line on the text edge, marked as soon as it lands.
    const TOMB = /^(this post is (from a suspended account|unavailable|from an account that no longer exists)|this post was deleted|you're unable to view this post)/i;
    function tombstones() {
      for (const cell of document.querySelectorAll<HTMLElement>('main [data-testid="cellInnerDiv"]:not([data-rx-tomb-seen])')) {
        cell.setAttribute('data-rx-tomb-seen', '');
        if (cell.querySelector('article')) continue;
        const t = cell.textContent?.trim() ?? '';
        if (!t || t.length > 220 || !TOMB.test(t)) continue;
        let box: HTMLElement | null = [...cell.querySelectorAll<HTMLElement>('span')].find((sp) => TOMB.test(sp.textContent?.trim() ?? '')) ?? null;
        while (box && box !== cell && parseFloat(getComputedStyle(box).borderTopLeftRadius) < 8) box = box.parentElement;
        if (!box || box === cell) continue;
        box.setAttribute('data-rx-tomb', '');
        const text = document.querySelector('main article:not([data-rx-focal]) [data-testid="tweetText"]');
        const inset = text ? Math.round(text.getBoundingClientRect().left - box.getBoundingClientRect().left) : 0;
        if (inset > 0 && inset < 120) box.style.setProperty('--rx-inset', `${inset}px`);
      }
    }
    const QUIET = '[data-testid="videoPlayer"], [data-testid="videoComponent"], [role="tooltip"], [role="progressbar"]';
    const schedule = () => {
      if (timer) return;
      timer = window.setTimeout(() => requestAnimationFrame(run), Math.max(0, 120 - (performance.now() - last)));
    };
    new MutationObserver((records) => timed('observer', () => onMutations(records))).observe(html, { childList: true, subtree: true });
    // X swaps a test id in place (like → unlike, follow → unfollow): the stamp follows.
    // (Re)started whenever the sheets are read: the list of names to watch
    // comes from them, and the classic sheet is often read after this point.
    // Watching the short first list, marks set on later pages went unnoticed
    // until the next recount, and their rules arrived up to a second late:
    // X's own layout showed, then everything jumped.
    const attrObs = new MutationObserver((records) => {
      for (const r of records) {
        const t = r.target as Element;
        if (!r.attributeName!.startsWith('data-rx-')) stamp(t, r.attributeName, r.oldValue);
        else if (t !== html && t.hasAttribute(r.attributeName!)) seen(r.attributeName!);
      }
    });
    watchAttrs = () => {
      attrObs.disconnect();
      attrObs.observe(html, { attributes: true, attributeFilter: [...ALIAS_NAMES, ...OWN_MARKS], attributeOldValue: true, subtree: true });
      recountParts();
    };
    watchAttrs();
    recountParts();
    window.setTimeout(recountParts, 2500);
    // (Tooltips and menus carry no key caps: tried, and they crowded both.)
    function watchLayers() {}

    // X paints its accent inline (buttons, switches); the label inside those is
    // styled off a mark, set here, rather than off the inline style (see classic.css).
    const ACCENT = ['29, 155, 240', '255, 212, 0', '249, 24, 128', '120, 86, 255', '255, 122, 0', '0, 186, 124'].map((c) => `[style*="background-color: rgb(${c})"]`).join(',');
    // (With X's hover shades of the same two fills: without them a button
    // lost its mark, and its restyle, for as long as the pointer was on it.)
    const PILL = ':is(button, [role="button"]):is([style*="background-color: rgb(239, 243, 244)"], [style*="background-color: rgb(215, 219, 220)"], [style*="background-color: rgb(15, 20, 25)"], [style*="background-color: rgb(39, 44, 48)"])';
    function markAccent() {
      const roots = [document.getElementById('layers'), route === 'settings' ? document.querySelector('main') : null];
      for (const root of roots) {
        if (!root?.firstElementChild) continue;
        for (const el of root.querySelectorAll('[data-rx-accent]')) if (!el.matches(ACCENT)) el.removeAttribute('data-rx-accent');
        for (const el of root.querySelectorAll(ACCENT)) if (!el.hasAttribute('data-rx-accent') && !el.closest('[aria-label="Color options"]')) el.setAttribute('data-rx-accent', '');
        if (root.id !== 'layers') continue;
        for (const el of root.querySelectorAll('[data-rx-okbtn]')) if (!el.matches(PILL)) el.removeAttribute('data-rx-okbtn');
        for (const el of root.querySelectorAll(`[aria-modal="true"] ${PILL}:not([data-rx-okbtn])`)) el.setAttribute('data-rx-okbtn', '');
        // The panel inside a bordered dialog: X rounds it more than our border,
        // which left dark slivers in the corners (see "The composer" in classic.css).
        for (const el of root.querySelectorAll('[aria-labelledby="modal-header"] > div:not([data-rx-dpanel])')) el.setAttribute('data-rx-dpanel', '');
      }
    }
    // The photo/video viewer's side column: X opens it scrolled a little way
    // down (28px on stock, more once the post above is restyled), which cuts
    // the author's line off at the top. For the first eight seconds (X does it late, as replies load) it is held
    // at the top, unless the reader scrolls it themselves.
    function topViewer() {
      let touched = false;
      const stop = () => (touched = true);
      for (const ev of ['wheel', 'touchstart', 'keydown'] as const) window.addEventListener(ev, stop, { once: true, capture: true, passive: true });
      const t0 = performance.now();
      const tick = () => {
        if (touched || !html.hasAttribute('data-rx-layer') || performance.now() - t0 > 8000) return;
        const art = document.querySelector<HTMLElement>('#layers [aria-modal="true"] article');
        let sc: HTMLElement | null = art;
        while (sc && !(sc.scrollHeight > sc.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
        if (sc && sc.scrollTop > 0 && sc.scrollTop < 400) sc.scrollTop = 0;
        window.setTimeout(tick, 150);
      };
      window.setTimeout(tick, 150);
    }
    // The viewer's side column is a second copy of the post page, outside
    // main: its sort · view quotes row gets the same marks as the page's.
    function markViewer() {
      // The post the viewer is showing: the first one in its side column.
      const firstArt = document.querySelector<HTMLElement>('#layers [aria-modal="true"] article');
      if (firstArt && !firstArt.hasAttribute('data-rx-vfocal')) firstArt.setAttribute('data-rx-vfocal', '');
      for (const un of document.querySelectorAll<HTMLElement>('#layers [aria-modal="true"] article [data-testid="User-Name"]')) {
        const h = un.children[1];
        if (h && !h.hasAttribute('data-rx-unh')) h.setAttribute('data-rx-unh', '');
      }
      const btn = [...document.querySelectorAll<HTMLElement>('#layers [aria-modal="true"] button[aria-haspopup="menu"]:not([data-rx-sort]):not([data-testid])')].find((b) =>
        /^(relevant|recent|likes|most liked)$/i.test(b.textContent?.trim() ?? ''),
      );
      if (!btn) return;
      // The row is the box holding the sort button and, when the post has
      // quotes, "view quotes": the last ancestor before the one that also
      // holds the action row.
      let row: HTMLElement | null = btn.parentElement;
      while (row?.parentElement && !row.parentElement.querySelector('[role="group"], article')) row = row.parentElement;
      const quotes = row?.querySelector<HTMLElement>('a[href$="/quotes"]');
      if (!row || row.querySelector('[role="group"], article')) return;
      btn.setAttribute('data-rx-sort', '');
      quotes?.setAttribute('data-rx-meta', '');
      row.setAttribute('data-rx-sortrow', '');
    }
    function onMutations(records: MutationRecord[]) {
      // Route first, synchronously: page-type rules (data-rx-route) then apply
      // in the same frame X renders the new page, never a beat later.
      if (location.href !== href && document.body) {
        detectApp();
        checkRoute();
      }
      // Only what changed is looked at. A playing video ticks its clock every
      // second and X re-renders the action row on every hover: neither is news.
      let relevant = false;
      let inLayers = false;
      const layersEl = document.getElementById('layers');
      const posts = new Set<HTMLElement>();
      const rows = new Set<HTMLElement>(); // posts whose action row re-rendered
      let newComposer = false;
      let newRow = false;
      let rowCell: HTMLElement | null = null;
      const addedCells = new Set<Node>(); // home: cells that arrived in this batch
      let folded = false;
      let upsell = false;
      let suggested = false;
      for (const r of records) {
        // The reply box under a post losing its tools (X folds it after a reply is sent).
        if (!folded && route === 'status' && r.removedNodes.length)
          for (const n of r.removedNodes) if (n.nodeType === 1 && ((n as Element).matches('[data-testid="toolBar"]') || (n as Element).querySelector('[data-testid="toolBar"]'))) folded = true;
        for (const n of r.addedNodes) {
          // (X often fills a box's words in after the box: text nodes count.)
          if (!upsell && route === 'profile' && (n.textContent ?? '').includes('verified yet')) upsell = true;
          if (!suggested && route === 'profile' && n.nodeType === 1 && ((n as Element).matches('[data-testid="UserCell"]') || (n as Element).querySelector('[data-testid="UserCell"]'))) suggested = true;
          // (The row's words can land after the row itself.)
          if (!newRow && n.nodeType === 3 && route === 'home' && /^show /i.test(n.textContent ?? '') && !n.parentElement?.closest('article')) newRow = true;
          if (n.nodeType !== 1) continue;
          stampTree(n as Element);
          // A tab's first loader (notifications): its box has no height, so
          // the dots landed on the tab bar's rule. The box is marked and
          // given its height in CSS (a :has() there was tried on every div).
          if (route === 'notifications') {
            const pb = (n as Element).getAttribute('role') === 'progressbar' ? (n as Element) : (n as Element).querySelector('[role="progressbar"]');
            if (pb && !pb.hasAttribute('aria-valuenow') && !pb.closest('[data-testid="cellInnerDiv"]')) pb.parentElement?.setAttribute('data-rx-loadbox', '');
          }
          // A composer arriving (the reply box under a post, the post dialog).
          // The "show N posts" row at the top of home, arriving.
          if (route === 'home' && (n as Element).matches('[data-testid="cellInnerDiv"]') && !(n as Element).querySelector('article') && (n as Element).querySelector('button[role="button"]')) {
            newRow = true;
            rowCell = n as HTMLElement;
          } else if (route === 'home' && (n as Element).hasAttribute('data-testid')) addedCells.add(n);
          if (!newComposer && (route === 'status' || PRESENT.has('data-rxt-toolbar'))) newComposer = !!(n as Element).querySelector('[data-testid="toolBar"], [data-testid^="tweetTextarea_"], .public-DraftEditor-content') || (n as Element).matches('[data-testid="toolBar"]');
        }
        const t = r.target as Element;
        if (t.nodeName === 'X-MINIMAL-UI' || t.closest?.(QUIET)) continue;
        relevant = true;
        if (!inLayers && layersEl?.contains(t)) inLayers = true;
        // The action row re-renders on hover: the pass runs (keep/share marks),
        // but the post's words aren't re-read.
        if (t.closest?.('[role="group"]')) {
          const ra = t.closest('article');
          if (ra) rows.add(ra as HTMLElement);
          continue;
        }
        const art = t.closest?.('article, [role="dialog"]');
        if (art) dirty.add(art);
        if (art?.tagName === 'ARTICLE') posts.add(art as HTMLElement);
        for (const n of r.addedNodes) {
          if (n.nodeType !== 1 || art) continue;
          const el = n as HTMLElement;
          if (el.tagName === 'ARTICLE') posts.add(el);
          else if (el.firstElementChild) for (const a of el.getElementsByTagName('article')) posts.add(a as HTMLElement);
        }
      }
      if (!relevant) return;
      if (s.enabled && app === 'classic') {
        if (inLayers || route === 'settings') markAccent();
        beforePaint(tombstones);
        const pill = document.querySelector('[data-testid="pillLabel"]')?.closest('button');
        if (pill && !pill.hasAttribute('data-rx-pillbtn')) {
          pill.setAttribute('data-rx-pillbtn', '');
          pill.parentElement?.setAttribute('data-rx-pillwrap', '');
        }
        if (route === 'profile') {
          const t = document.querySelector('[data-testid="primaryColumn"] > div > div:first-child h2[role="heading"]')?.parentElement;
          if (t && !t.hasAttribute('data-rx-ptitle')) t.setAttribute('data-rx-ptitle', '');
        }
      }
      // A profile's header redrawn by X (switching posts · replies · media,
      // closing the avatar or banner viewer) is marked again before it is
      // painted; left to the next pass, stock X showed through for a moment
      // and the header jumped.
      // Rows and boxes that are marked or hidden by their words get that
      // before they are painted too: a notification's thumbnail column (it
      // slid 24px when marked a pass later), the verified pitch on your own
      // profile (it showed, then everything under it jumped up 66px).
      if (s.enabled && app === 'classic') {
        if (route === 'notifications') markNotifications();
        if (location.pathname.startsWith('/i/jf/')) jfMarks();
        // …and "show 35 posts" becomes "● 35 new posts" in the frame it appears,
        // not a beat later (X's centered link showed first, then changed).
        if (newRow) newPostsRow();
        // X puts the row in at the top and moves every post down by its height
        // in one step. Each post is started that far up and eased into its
        // place (on `translate`, which leaves X's own transform alone), and
        // the row fades in over the space as it opens, so the feed is not
        // knocked down under your eyes. Not when the row comes back with its
        // neighbors (the page loading, scrolling back up): nothing moved.
        if (rowCell?.querySelector('[data-rx-newposts]') && !rowCell.previousElementSibling && rowCell.nextElementSibling && !addedCells.has(rowCell.nextElementSibling) && window.scrollY < 600 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
          const h = rowCell.getBoundingClientRect().height;
          if (h > 0 && h < 120) {
            const timing = { duration: 260, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' };
            for (let c: Element | null = rowCell.nextElementSibling; c; c = c.nextElementSibling) c.animate({ translate: [`0 ${-h}px`, '0 0'] }, timing);
            rowCell.animate({ opacity: [0, 0, 1], offset: [0, 0.5, 1] }, timing);
          }
        }
        if (suggested) hideSuggested();
        // Explore's paid rows and banners go in the frame they arrive, not a
        // pass later (the list under them jumped up when they went).
        if (route === 'explore') hideTrendAds();
        if (upsell) hideUpsell(document.querySelector('[data-rx-profile-head]') ?? document.querySelector('[data-testid="primaryColumn"] [data-testid="UserName"]')?.parentElement ?? null);
      }
      // The same for the page header (the sticky bar with the title or the
      // tabs): X swaps it on every tab change, and without its mark it sat
      // 20px higher for a few frames.
      if (s.enabled && app === 'classic' && !document.querySelector('[data-rx-header]')) markHeader();
      if (s.enabled && app === 'classic' && route === 'profile') {
        const un = document.querySelector('[data-testid="primaryColumn"] [data-testid="UserName"]');
        if (un && !un.parentElement?.hasAttribute('data-rx-profile-head')) timed('obs.profile', scan);
      }
      // Folded reply box: opened again at once, so the height it is held at
      // is never an empty gap (waiting for the next pass took seconds on a
      // quiet page).
      if (s.enabled && folded) {
        // (X rebuilds the editor over the next few hundred ms: tried a few times.)
        for (const ms of [0, 120, 300, 600, 1100])
          window.setTimeout(() => {
            if (document.querySelector('[data-testid="inline_reply_offscreen"] [data-testid="toolBar"]')) return;
            expandedAt = 0;
            expandReply();
          }, ms);
      }
      // A composer's rules and marks go on before it is first drawn. Left to
      // the next pass (up to an eighth of a second later), X's own reply box,
      // with your face and its blue button, showed for a moment first.
      if (s.enabled && app && newComposer) {
        if (!composerOn) {
          composerOn = true;
          syncSheets();
        }
        timed('obs.composer', () => metaLines());
      }
      // New posts are marked before the browser paints them.
      if (s.enabled && app && posts.size) {
        const fresh = timed('obs.markPosts', () => markPosts(posts));
        if (fresh.length) {
          for (const f of fresh) dirty.add(f);
          timed('obs.metaLines', () => metaLines());
        }
        // The count line goes on before the post is first drawn, not a pass
        // later (X's raw action row used to flash, then switch).
        fillNames(posts);
        timed('obs.ledger', () => ledger(posts));
        timed('obs.code', () => codeText(posts));
        moreMarks(posts);
      }
      // Everything that changes how a new row looks or how tall it is happens
      // here, before the browser paints it: modules hidden, keep/share placed.
      if (s.enabled && app) {
        timed('obs.modules', () => modules());
        if (app === 'classic') timed('obs.classicMarks', () => classicMarks([...posts, ...rows]));
        // The profile header's marks go on before the frame is drawn: on a
        // tab switch X re-renders parts of it, and marking them a pass later
        // made it jump.
        if (route === 'profile') profileMeta();
        // The opened post: the reply field re-renders when focused, with lines
        // of its own; they're looked for again after the frame.
        if (route === 'status') {
          replyingRows();
          const focal = document.querySelector<HTMLElement>('main article[data-rx-focal]');
          const cell = focal?.closest('[data-testid="cellInnerDiv"]');
          if (focal && cell && !focalLinesQueued && records.some((r) => cell.contains(r.target))) {
            focalLinesQueued = true;
            beforePaint(() => {
              focalLinesQueued = false;
              focalLines(focal);
            });
          }
        }
        // Hover cards are styled as they arrive, not a pass later.
        if (document.querySelector('#layers [data-testid="HoverCard"]')) {
          hoverCards();
          hoverCardParts();
        }
      }
      schedule();
    }
    setInterval(() => {
      if (location.href !== href) schedule();
    }, 400);
    kick = () => {
      // Everything the observer does for new posts, for all of them.
      if (timer) {
        clearTimeout(timer);
        timer = 0;
      }
      requestAnimationFrame(run);
    };
    schedule();
    // Never stay hidden: the column shows after 1.5s even if no post appeared.
    window.setTimeout(() => html.hasAttribute('data-rx-ready') || markReady(), 1500);

    // The like or save dot pops only for a press of yours: the row is marked
    // for the length of the pop.
    document.addEventListener(
      'click',
      (e) => {
        const b = (e.target as Element).closest?.('[role="group"] :is([data-testid="like"], [data-testid="bookmark"])');
        const g = b?.closest('[role="group"]');
        if (!g) return;
        g.setAttribute('data-rx-popnow', '');
        window.setTimeout(() => g.removeAttribute('data-rx-popnow'), 900);
      },
      { capture: true, passive: true },
    );
  },
});

// ── helpers ─────────────────────────────────────────────────────────────────

// Splits a stylesheet into runs of consecutive rules that belong to the same
// group, keeping source order (so the cascade is unchanged when every run is
// on). A rule joins a group only if every selector in its list does:
//   r:<route>  starts with html[data-rx-route='<route>']
//   composer   only about the post composer
//   next       only about the new app's markup (no classic hooks in it)
// Everything else, and every at-rule, is base.
const NEXT = /\.x-[a-z]|\[data-engagement|\[data-slot|\[data-post-avatar|\[data-navigation-stop|\[data-pinned-timeline|\.text-(secondary|tertiary|primary|subtext|headline|body)|\[data-who-to-follow|\[data-ad-disclosure|\.sticky\b|\[data-icon|\.whitespace-pre|\[data-grok-composer|\[data-subscription|\[data-claim|\[data-spaces-dock|\.shadow-popup/;
const CLASSIC = /data-testid|aria-label|role=|#layers|\.r-[a-z0-9]{5,}|data-rx-(?!route|app)|href|#react-root|\[dir/;
const COMPOSER = /inline_reply|DraftEditor|toolBar|tweetTextarea|tweetButton|attachments|Add photos|Add a GIF/;
const NOT_ONLY_COMPOSER = /\barticle\b|#layers :not|primaryColumn\] \[role='tab/;
function groupOfSelector(sel: string): string {
  const m = /^html\[data-rx-route=['"]?([\w-]+)['"]?\]/.exec(sel);
  if (m) return `r:${m[1]}`;
  // Analytics: ~40 rules of the form `nav ~ div …`, which cost every timeline a whole-page restyle per added post
  // while they sat in the base sheet (see tests/siblint.ts). Off everywhere but the Analytics pages.
  if (sel.includes('[data-rx-an]')) return 'c:an';
  if (COMPOSER.test(sel) && !NOT_ONLY_COMPOSER.test(sel)) return 'composer';
  // Parts that only exist on some pages.
  if (/data-testid=['"]?(trend|news_)/.test(sel)) return 'c:explore';
  if (/data-testid=['"]?(listCell|inlinePrompt|cellThumbnail)/.test(sel)) return 'c:lists';
  if (/data-testid=['"]?notification/.test(sel)) return 'r:notifications';
  if (/UserProfileHeader|data-rx-profile|data-rx-banner|data-rx-affil|data-rx-ptitle|data-testid=['"]?(UserName|UserJoinDate|UserUrl|UserLocation|userActions|editProfileButton)/.test(sel) && !/HoverCard|data-rx-hc/.test(sel)) return 'r:profile';
  if (NEXT.test(sel) && !CLASSIC.test(sel)) return 'next';
  return 'base';
}
function splitTop(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === sep && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out;
}
// Selectors are rewritten on the way in, so the source can stay written for
// people while the browser gets rules it can discard cheaply:
//  · on the classic app, alternatives that need the new app's classes are
//    dropped (they can never match there, but were still tried on every element);
//  · a selector that is one :is(a, b, c) list, or ends in one, is spread into
//    a, b, c so each lands in its own lookup bucket instead of "any element";
//  · rules for things that only live in X's #layers (toasts, menus, hover
//    cards, tooltips) say so, which lets everything outside #layers skip them
//    without walking up the tree.
// The element under the pointer, for tooltips that only repeat its words.
let hoverEl: Element | null = null;
const LAYER_ONLY = /data-testid=['"]?(toast|HoverCard|sheetDialog|mask)|role=['"]?(menu|menuitem|tooltip)|data-rx-popover/;
const NOT_LAYER_ONLY = /\barticle\b|\bmain\b|primaryColumn|UserDescription|data-rx-hc|#layers|aria-modal|form\[role/;
function firstTopIs(sel: string): [number, number] | null {
  let depth = 0;
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i];
    if (depth === 0 && sel.startsWith(':is(', i)) {
      let d = 0;
      for (let j = i + 3; j < sel.length; j++) {
        if (sel[j] === '(' || sel[j] === '[') d++;
        else if (sel[j] === ')' || sel[j] === ']') {
          if (--d === 0) return [i, j];
        }
      }
      return null;
    }
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
  }
  return null;
}
function rewrite(sel: string, app: App | null): string[] {
  let out = [sel.trim()];
  if (app === 'classic') {
    out = out.flatMap((x) => {
      // (Analytics is the new design system inside the classic shell: its rules stay.)
      if (!NEXT.test(x) || x.includes('[data-rx-an]') || /:not\([^)]*(\.x-|\.text-|data-slot|data-engagement)/.test(x)) return [x];
      const at = firstTopIs(x);
      if (!at) return [];
      const args = splitTop(x.slice(at[0] + 4, at[1]), ',').map((a) => a.trim()).filter((a) => !NEXT.test(a));
      if (!args.length) return [];
      const y = `${x.slice(0, at[0])}:is(${args.join(',')})${x.slice(at[1] + 1)}`;
      return NEXT.test(y.replace(`:is(${args.join(',')})`, '')) ? [] : [y];
    });
  }
  // Spread a leading or trailing :is() list (never one followed by a pseudo-element).
  out = out.flatMap((x) => {
    const at = firstTopIs(x);
    if (!at) return [x];
    const before = x.slice(0, at[0]);
    const after = x.slice(at[1] + 1);
    const leading = before === '' && !after.startsWith('::');
    const trailing = after === '' && /[\s>+~]$/.test(before);
    if (!leading && !trailing) return [x];
    return splitTop(x.slice(at[0] + 4, at[1]), ',').map((a) => `${before}${a.trim()}${after}`);
  });
  // Spread a list in the middle too when every alternative is a plain tag or
  // one attribute test, e.g. `… :is(button, a) > div` → `… button > div`,
  // `… a > div`. A named ancestor tag lets the browser discard the rule for
  // every element that has no such ancestor without walking the tree. Each
  // alternative keeps the list's specificity (padded with :not(#_) terms that
  // always match), so the cascade is unchanged.
  // On its own this bought nothing while the ancestors were X's shared
  // `data-testid`; with each test id given its own attribute name (below) the
  // browser can now reject on them. rx:exp=plain turns both off for the A/B test.
  if (EXP !== 'plain') {
    for (let pass = 0; pass < 2; pass++) {
      out = out.flatMap((x) => {
        if (out.length > 12) return [x];
        const at = firstTopIs(x);
        if (!at) return [x];
        const before = x.slice(0, at[0]);
        const after = x.slice(at[1] + 1);
        if (after.startsWith('::') || (before === '' ) || after === '') return [x];
        const args = splitTop(x.slice(at[0] + 4, at[1]), ',').map((a) => a.trim());
        if (args.length > 4 || !args.every((a) => /^([a-z][a-z0-9]*|\[[^\]]+\]|[a-z][a-z0-9]*\[[^\]]+\])$/.test(a))) return [x];
        const spec = (a: string) => (/\[/.test(a) ? 10 : 0) + (/^[a-z]/.test(a) ? 1 : 0);
        const max = Math.max(...args.map(spec));
        return args.map((a) => {
          let pad = '';
          const d = max - spec(a);
          if (d >= 9) pad += ':not([_])';
          if ((d % 10 + 10) % 10 === 1 || d === -9) pad += '';
          return `${before}${a}${pad}${after}`;
        });
      });
    }
  }
  // `div:nth-child(2)` → `:first-child + div`: the same element at the same
  // specificity, but an adjacent-sibling rule is rechecked for one neighbor
  // when a row is added, where a positional one is rechecked for all of them.
  if (EXP !== 'plain') out = out.map((x) => x.replace(/(^|[\s>])(div|span|\*)?:nth-child\(2\)/g, (_m, pre: string, tag?: string) => `${pre}:first-child + ${tag ?? '*'}`));
  out = out.map((x) => {
    if (!LAYER_ONLY.test(x) || NOT_LAYER_ONLY.test(x)) return x;
    const m = /^(html\S*\s+)?(.*)$/.exec(x)!;
    return `${m[1] ?? ''}#layers ${m[2]}`;
  });
  return out;
}
let EXP = (() => {
  try {
    return localStorage.getItem('rx:exp') ?? '';
  } catch {
    return '';
  }
})();
// ── Unique names for X's test ids ────────────────────────────────────────────
// Nearly every rule here hangs off one of X's hooks: `[data-testid='cardPoll'] div`.
// The browser can throw a rule out early when an element has no ancestor
// carrying the attribute the rule names, but every element on X sits under
// some `data-testid`, so that shortcut never fired and each such rule was
// walked up the tree for every div on the page. Measured: 0.1–0.9µs a try,
// against 0.02µs for a rule that names an attribute of our own.
// So each test id (and each role) the sheets mention gets an attribute of its
// own (`data-rxt-cardpoll`, `data-rxr-group`), stamped on the element as X adds it, and the rules
// are rewritten at load to name that instead. Same specificity, same meaning.
const ALIAS = new Map<string, string>(); // "attr=value" (exact) → our attribute
const ALIAS_PAT: { name: string; op: string; v: string; attr: string }[] = []; // ^= $= *=
const ALIAS_NAMES = ['data-testid', 'role', 'aria-modal', 'aria-label'];
const ALIAS_PREFIX: Record<string, string> = { 'data-testid': 'data-rxt-', role: 'data-rxr-', 'aria-modal': 'data-rxm-', 'aria-label': 'data-rxl-' };
const ALIAS_RE = /\[(data-testid|role|aria-modal|aria-label)([\^$*]?)=(['"]?)([^'"\]]+)\3\]/g;
const ALIASED = '[data-testid], [role], [aria-modal], [aria-label]';
function aliasTestids(sel: string): string {
  return sel.replace(ALIAS_RE, (_m, name: string, op: string, _q: string, raw: string) => {
    const v = raw.replace(/\\(.)/g, '$1'); // the minifier writes card.wrapper as card\.wrapper
    const attr = `${ALIAS_PREFIX[name]}${v.toLowerCase().replace(/[^a-z0-9]+/g, '-')}${op === '^' ? '-pre' : op === '$' ? '-suf' : op === '*' ? '-has' : ''}`;
    if (!op) ALIAS.set(`${name}=${v}`, attr);
    else if (!ALIAS_PAT.some((p) => p.attr === attr)) ALIAS_PAT.push({ name, op, v, attr });
    return `[${attr}]`;
  });
}
// ── Only the parts on the page ──────────────────────────────────────────────
// Half of what the sheets still cost was rules for things that weren't there:
// a rule ending in `div` is tried against every div, even to be thrown out.
// Each stamped name seen on the page is kept here, and a rule joins its sheet
// only when every name it requires has been seen (a rule for polls waits for
// the first poll). Names are added as elements arrive, before they are
// painted, and counted afresh after each move to another page.
type Part = { text: string; need: string[] };
const PRESENT = new Set<string>();
let onNewPart: () => void = () => {};
let partsDirty = false;
// Marks of ours the sheets wait on that have not been seen yet, as one selector.
let missing: string | null = null;
function missingMarks(): string {
  if (missing === null) missing = [...OWN_MARKS].filter((m) => !PRESENT.has(m)).map((m) => `[${m}]`).join(',');
  return missing;
}
// A safety net under the observers: anything on the page carrying a mark that
// was somehow not noticed (set while its element was detached, say).
function sweepMarks(root: ParentNode) {
  const sel = missingMarks();
  if (!sel) return;
  for (const el of root.querySelectorAll(sel)) for (const a of el.attributes) if (a.name.startsWith('data-rx-')) seen(a.name);
}
function seen(attr: string) {
  if (PRESENT.has(attr)) return;
  PRESENT.add(attr);
  missing = null;
  if (partsDirty) return;
  partsDirty = true;
  queueMicrotask(() => {
    partsDirty = false;
    onNewPart();
  });
}
// The stamped names a selector cannot match without: those outside any
// :not(), :is(), :has() or :where().
function needOf(sel: string): string[] {
  let flat = sel;
  for (let prev = ''; prev !== flat; ) {
    prev = flat;
    flat = flat.replace(/\([^()]*\)/g, '');
  }
  // Marks on <html> are settings and routes, not parts.
  flat = flat.trim().replace(/^(html|:root)\S*/, '');
  const out = new Set<string>();
  for (const m of flat.matchAll(/\[(data-rx[trml]?-[a-z0-9-]+)/g)) {
    out.add(m[1]!);
    if (m[1]!.startsWith('data-rx-')) OWN_MARKS.add(m[1]!);
  }
  return [...out];
}
const OWN_MARKS = new Set<string>();
function recountParts() {
  const now = new Set<string>();
  for (const el of document.body?.querySelectorAll('*') ?? []) for (const a of el.attributes) if (a.name.startsWith('data-rx')) now.add(a.name);
  let changed = now.size !== PRESENT.size;
  for (const a of now) if (!PRESENT.has(a)) changed = true;
  PRESENT.clear();
  for (const a of now) PRESENT.add(a);
  missing = null;
  if (changed) onNewPart();
}
function aliasesOf(name: string, val: string): string[] {
  const out: string[] = [];
  const exact = ALIAS.get(`${name}=${val}`);
  if (exact) out.push(exact);
  for (const p of ALIAS_PAT) if (p.name === name && (p.op === '^' ? val.startsWith(p.v) : p.op === '$' ? val.endsWith(p.v) : val.includes(p.v))) out.push(p.attr);
  return out;
}
function stamp(el: Element, name?: string | null, old?: string | null) {
  if (name && old) for (const a of aliasesOf(name, old)) el.removeAttribute(a);
  for (const n of name ? [name] : ALIAS_NAMES) {
    const v = el.getAttribute(n);
    if (v)
      for (const a of aliasesOf(n, v)) {
        seen(a);
        if (!el.hasAttribute(a)) el.setAttribute(a, '');
      }
  }
}
function stampTree(root: Element) {
  // Marks of our own that arrive already on a new element (things the script
  // builds and inserts): marks put on X's elements are seen by the observer.
  if (root !== document.documentElement) for (const a of root.attributes) if (a.name.startsWith('data-rx-')) seen(a.name);
  if (root.firstElementChild) sweepMarks(root);
  if (root.matches(ALIASED)) stamp(root);
  if (root.firstElementChild) for (const el of root.querySelectorAll(ALIASED)) stamp(el);
}
function groupRules(text: string, app: App | null): [string, Part[]][] {
  let expOrd = 0; // test builds: rule ordinal, for rx:exp=keep:<from>-<to>
  const src = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const runs: [string, Part[]][] = [];
  const push = (group: string, rule: string, need: string[] = []) => {
    const last = runs[runs.length - 1];
    const parts = last && last[0] === group ? last[1] : (runs[runs.length] = [group, []])[1];
    const tail = parts[parts.length - 1];
    if (tail && tail.need.join() === need.join()) tail.text += `\n${rule}`;
    else parts.push({ text: rule, need });
  };
  let depth = 0;
  let start = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '{') depth++;
    else if (c === '}' && --depth <= 0) {
      // A stray closing brace (left behind by an edit) ends nothing: skip it, as a browser would.
      if (depth < 0) {
        depth = 0;
        start = i + 1;
        continue;
      }
      let rule = src.slice(start, i + 1).trim();
      start = i + 1;
      if (!rule) continue;
      const brace = rule.indexOf('{');
      const prelude = rule.slice(0, brace).trim();
      let group = 'base';
      // Plain style rules only: at-rules and rules with nested rules pass through untouched.
      if (!prelude.startsWith('@') && rule.indexOf('{', brace + 1) === -1) {
        let sels = splitTop(prelude, ',').flatMap((x) => rewrite(x, app));
        // Experiment (test builds only): rx:exp=nogeneric drops selectors that end in a bare tag or *.
        if (__E2E__ && EXP === 'nogeneric') sels = sels.filter((x) => !/(^|[\s>+~])(div|span|\*|a|button|svg)(:[\w-]+(\([^)]*\))?)*(::[\w-]+)?$/.test(x.trim()));
        if (__E2E__ && EXP.startsWith('drop:')) {
          const re = new RegExp(EXP.slice(5));
          sels = sels.filter((x) => !re.test(x));
        }
        if (__E2E__ && EXP.startsWith('omit:')) {
          const n = expOrd++;
          if (EXP.slice(5).split(',').some((r) => n >= Number(r.split('-')[0]) && n < Number(r.split('-')[1]))) continue;
        }
        if (__E2E__ && EXP.startsWith('keep:')) {
          const [from, to] = EXP.slice(5).split('-').map(Number);
          const n = expOrd++;
          if (n < from! || n >= to!) continue;
          document.documentElement.dataset.rxKept = `${document.documentElement.dataset.rxKept ?? ''}${n}: ${prelude.replace(/\s+/g, ' ').slice(0, 200)}\n`;
        }
        if (!sels.length) continue;
        // A rule whose selectors belong to different groups is split into one
        // rule per group, side by side: same declarations, same place in the
        // cascade, but a settings-only selector no longer rides along on home.
        const body = rule.slice(brace);
        const by = new Map<string, { g: string; need: string[]; xs: string[] }>();
        for (const x of sels) {
          const g = groupOfSelector(x);
          const y = EXP !== 'plain' ? aliasTestids(x) : x;
          const need = EXP !== 'plain' && EXP !== 'nogate' ? needOf(y).sort() : [];
          const k = `${g}|${need.join()}`;
          (by.get(k) ?? by.set(k, { g, need, xs: [] }).get(k)!).xs.push(y);
        }
        for (const { g, need, xs } of by.values()) push(g, `${xs.join(',')}${body}`, need);
        continue;
      }
      push(group, rule);
    }
  }
  return runs;
}

function sanitizePinned(raw: unknown): PinnedList[] {
  if (!Array.isArray(raw)) return [];
  const out: PinnedList[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === 'string' ? r.id.trim() : '';
    const label = typeof r.label === 'string' ? r.label.trim() : '';
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label });
  }
  return out;
}

function readPinnedMirror(): PinnedList[] {
  try {
    return sanitizePinned(JSON.parse(localStorage.getItem(PINNED_KEY) ?? 'null'));
  } catch {
    return [];
  }
}

function writePinnedMirror(lists: PinnedList[]) {
  try {
    localStorage.setItem(PINNED_KEY, JSON.stringify(lists));
  } catch {}
}

function readMirror(): Settings {
  try {
    return sanitize(JSON.parse(localStorage.getItem(KEY) ?? 'null') ?? DEFAULTS);
  } catch {
    return { ...DEFAULTS };
  }
}

function writeMirror(s: Settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {}
}


function clock(at: number) {
  const d = new Date(at);
  const today = new Date().toDateString() === d.toDateString();
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  return today ? hm : `${d.toLocaleDateString([], { weekday: 'short' }).toLowerCase()} ${hm}`;
}
