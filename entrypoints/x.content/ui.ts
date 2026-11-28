import { CHOICES, DEFAULTS, type Settings } from '../../lib/settings';

// The build's version, for the palette's last line.
const VERSION = (() => {
  try {
    return `v${browser.runtime.getManifest().version}`;
  } catch {
    return '';
  }
})();

// The rail (a text index where X's icon sidebar was) and the ⌘K palette.
// Both live in one shadow root hung off <html>, outside React's tree, so X can
// neither restyle nor re-render them. Colors come from the page's --rx-* tokens,
// which inherit through the shadow boundary.

type Counts = { notifications: string; chat: string; me: string };
export type PinnedList = { id: string; label: string };
export type HomeFeed = 'following' | 'for-you' | `list:${string}`;
export type Person = { handle: string; name: string; avatar: string; verified: boolean; note: string };
type Deps = {
  settings: () => Settings;
  save: (s: Partial<Settings>) => void;
  go: (path: string) => void;
  goFeed: (feed: HomeFeed) => void;
  write: () => void;
  search: (q: string) => void;
  people: (q: string) => Promise<Person[]>;
  reveal: () => void;
  counts: () => Counts;
  feeds: () => { pinned: PinnedList[]; active: HomeFeed | null };
  capture: (mode: 'copy' | 'send' | 'report') => Promise<string>;
  check: () => Promise<string>;
  captureNext: (mode: 'copy' | 'send' | 'report') => Promise<string>;
  report: (kind: 'page' | 'popup') => Promise<string>;
  measure: () => Promise<string>;
};
export type Ui = {
  update: (s: Settings) => void;
  route: (path: string, route: string) => void;
  aside: (n: { grok: number; emoji: number }, shown: boolean) => void;
  modal: (open: boolean) => void;
  railRight: () => number;
  toast: (msg: string, action?: { label: string; run: () => void }) => void;
  scrolling: (on: boolean) => void;
};

type Cmd = {
  group: 'go' | 'do' | 'people' | 'tune' | 'debug';
  /** People only: the face and @handle shown with the name. */
  person?: Person;
  label: string;
  hint?: string;
  run?: () => void;
  key?: keyof Settings;
  options?: readonly string[];
  note?: string;
  /** Tune only: the sub-heading it sits under, and on-screen names for options. */
  section?: string;
  show?: Record<string, string>;
};

// Tune, in the order you would go through it: how the page looks, then posts,
// replies, home, profiles, chat, and the master switch. `show` is what an
// option is called on screen where the stored word alone would not say it.
type Tune = { section: string; key: keyof Settings; label: string; options: readonly string[]; note: string; show?: Record<string, string> };
const ONOFF = ['on', 'off'] as const;
// X's verified mark, as X draws it.
const VERIFIED =
  'M22.25 12c0-1.43-.88-2.67-2.19-3.34.46-1.39.2-2.9-.81-3.91s-2.52-1.27-3.91-.81c-.66-1.31-1.91-2.19-3.34-2.19s-2.67.88-3.33 2.19c-1.4-.46-2.91-.2-3.92.81s-1.26 2.52-.8 3.91c-1.31.67-2.2 1.91-2.2 3.34s.89 2.67 2.2 3.34c-.46 1.39-.21 2.9.8 3.91s2.52 1.26 3.91.81c.67 1.31 1.91 2.19 3.34 2.19s2.68-.88 3.34-2.19c1.39.45 2.9.2 3.91-.81s1.27-2.52.81-3.91c1.31-.67 2.19-1.91 2.19-3.34zm-11.71 4.2L6.8 12.46l1.41-1.42 2.26 2.26 4.8-5.23 1.47 1.36-6.2 6.77z';
const TUNE: Tune[] = [
  { section: 'look', key: 'ground', label: 'theme', options: CHOICES.ground, show: { ink: 'dark', paper: 'light' }, note: 'dark or light; auto follows your system' },
  { section: 'look', key: 'face', label: 'post font', options: CHOICES.face, show: { x: 'x default' }, note: 'your system’s sans, its mono, or x’s own font' },
  { section: 'look', key: 'readSize', label: 'post text size', options: CHOICES.readSize, note: 'in px' },
  { section: 'look', key: 'system', label: 'details font', options: CHOICES.system, note: 'handles, times, counts, tabs and menus' },
  { section: 'look', key: 'case', label: 'labels', options: CHOICES.case, show: { lower: 'lowercase', x: 'as x writes' }, note: 'menus, tabs and buttons; names and posts never change' },
  { section: 'look', key: 'density', label: 'spacing', options: CHOICES.density, note: 'room between posts' },

  { section: 'posts', key: 'counts', label: 'counts in the feed', options: CHOICES.counts, show: { hover: 'on hover', on: 'always' }, note: 'reply, repost and like numbers under posts' },
  { section: 'posts', key: 'views', label: 'view counts', options: CHOICES.views, show: { post: 'opened post' }, note: 'on an opened post’s date line, or nowhere' },
  { section: 'posts', key: 'avatars', label: 'avatars', options: CHOICES.avatars, show: { color: 'color', mono: 'gray' }, note: 'in color, gray until you point at them, or none' },
  { section: 'posts', key: 'badges', label: 'verified badges', options: CHOICES.badges, show: { ink: 'plain' }, note: 'the check beside names: text color, x’s blue, or hidden' },
  { section: 'posts', key: 'grok', label: 'grok button', options: CHOICES.grok, note: 'on each post and at the end of a translation line' },
  { section: 'posts', key: 'translate', label: 'auto-translate', options: ONOFF, note: 'translates posts in other languages as they come up' },
  { section: 'posts', key: 'signal', label: 'mark standout posts', options: ONOFF, note: 'a small ✦ on posts being saved unusually fast' },
  { section: 'posts', key: 'keep', label: 'like what you save', options: ONOFF, note: 'bookmarking a post likes it too; undo takes back both' },
  { section: 'posts', key: 'links', label: 'link cards', options: CHOICES.links, note: 'links with no picture: an outlined card, or two plain lines' },
  { section: 'posts', key: 'boosted', label: 'boosted posts', options: CHOICES.boosted, note: 'posts someone paid to push into your feed' },

  { section: 'replies', key: 'asideGrok', label: 'fold @grok replies', options: ONOFF, note: '“@grok is this true” replies go behind one “show” line' },
  { section: 'replies', key: 'asideEmoji', label: 'fold emoji-only replies', options: ONOFF, note: 'replies that are only emoji go behind the same line' },

  { section: 'home', key: 'home', label: 'home feed', options: CHOICES.home, show: { free: 'x decides' }, note: 'the feed home opens on; you can still switch tabs' },
  { section: 'home', key: 'homeTabs', label: 'feed tabs', options: CHOICES.homeTabs, note: 'the for you · following bar at the top of home' },
  { section: 'home', key: 'marker', label: 'left-off line', options: ONOFF, note: 'in following, a line where you stopped reading last time' },
  { section: 'home', key: 'railLists', label: 'lists link', options: ONOFF, note: 'lists in the left rail, under bookmarks' },

  { section: 'profiles', key: 'banner', label: 'banners', options: CHOICES.banner, note: 'the photo across the top of a profile' },
  { section: 'profiles', key: 'highlights', label: 'highlights tab', options: ONOFF, note: 'a highlights tab at the end of a profile’s tabs' },

  { section: 'chat', key: 'chat', label: 'message layout', options: CHOICES.chat, note: 'stacked under each sender’s name, or bubbles on two sides' },

  { section: 'general', key: 'enabled', label: 'x–minimal', options: ONOFF, note: 'off is stock x (also ⌥⇧r or the toolbar icon)' },
];

// x–minimal's own mark (brand/mark-small.svg without its tile), for the foot of the palette.
const MARK = '<svg viewBox="9 15 46 34" aria-hidden="true"><polygon points="17,15 24,15 47,49 40,49"/><polygon points="40,15 47,15 24,49 17,49"/><rect x="9" y="29.1" width="46" height="5.8"/></svg>';

// X's own mark, as X draws it.
const X_LOGO =
  'M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z';

export function mountUi(d: Deps): Ui {
  const host = document.createElement('x-minimal-ui');
  host.style.cssText = 'all:initial;position:fixed;inset:0 auto auto 0;z-index:2147483000;';
  const root = host.attachShadow({ mode: __E2E__ ? 'open' : 'closed' });
  root.innerHTML = `<style>${STYLE}</style>
    <nav class="rail" aria-label="x–minimal">
      <a class="mark" href="/home" data-go="/home" aria-label="X, home"><svg class="x" viewBox="0 0 24 24" aria-hidden="true"><path d="${X_LOGO}"/></svg><span class="crumb">/ home</span></a>
      <div class="items"></div>
      <div class="gap"></div>
      <a href="#" data-act="write">write <kbd>n</kbd></a>
      <a href="#" data-act="search">search <kbd>/</kbd></a>
      <a href="#" data-act="tune">tune <kbd>${navigator.platform.includes('Mac') ? '⌘' : 'ctrl '}k</kbd></a>
      <div class="aside" hidden></div>
    </nav>
    <div class="toast" hidden></div>
    <div class="scrim" hidden>
      <div class="pal" role="dialog" aria-label="x–minimal palette">
        <label class="bar"><kbd>${navigator.platform.includes('Mac') ? '⌘' : 'ctrl '}k</kbd><input spellcheck="false" autocomplete="off" placeholder="go to, search, write, tune…"><span class="esc">esc</span></label>
        <div class="secs" hidden></div>
        <div class="list" role="listbox"></div>
        <div class="keys" hidden></div>
      </div>
    </div>`;
  document.documentElement.append(host);

  const $ = <T extends Element>(q: string) => root.querySelector(q) as T;
  const rail = $<HTMLElement>('.rail');
  const items = $<HTMLElement>('.items');
  const crumb = $<HTMLElement>('.crumb');
  const asideEl = $<HTMLElement>('.aside');
  const scrim = $<HTMLElement>('.scrim');
  const input = $<HTMLInputElement>('input');
  const list = $<HTMLElement>('.list');
  const pal = $<HTMLElement>('.pal');
  const secs = $<HTMLElement>('.secs');
  const keys = $<HTMLElement>('.keys');
  // While the palette is open the wheel belongs to it. Over the list it scrolls the list (and stops at
  // its ends: see overscroll-behavior); anywhere else on the overlay, or over a list too short to
  // scroll, it does nothing, where it used to scroll the page underneath.
  scrim.addEventListener(
    'wheel',
    (e) => {
      const overList = e.composedPath().includes(list) && list.scrollHeight > list.clientHeight + 1;
      if (!overList) e.preventDefault();
    },
    { passive: false },
  );
  const toastEl = $<HTMLElement>('.toast');
  let toastTimer = 0;
  function toast(msg: string, action?: { label: string; run: () => void }) {
    toastEl.textContent = msg;
    if (action) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = action.label;
      b.onclick = () => {
        toastEl.hidden = true;
        action.run();
      };
      toastEl.append(' · ', b);
    }
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => (toastEl.hidden = true), action ? 3200 : 4200);
  }

  // Keys typed into the palette must never reach X's own shortcuts.
  for (const t of ['keydown', 'keyup', 'keypress'] as const) root.addEventListener(t, (e) => e.stopPropagation());

  let path = location.pathname;

  type FeedItem = { label: string; feed: HomeFeed; isList?: boolean; hint: string };
  function feedItems(): FeedItem[] {
    const { pinned } = d.feeds();
    return [
      { label: 'home', feed: 'following', hint: 'following' },
      ...pinned.map((p) => ({ label: p.label, feed: `list:${p.id}` as HomeFeed, isList: true, hint: 'pinned list' })),
      { label: 'for you', feed: 'for-you', hint: '/home' },
    ];
  }

  function places(): { label: string; path: string; count?: string; also?: RegExp }[] {
    const c = d.counts();
    const me = /^[A-Za-z0-9_]{1,15}$/.test(c.me) ? c.me : ''; // a handle as X allows them, or nothing
    return [
      { label: 'notifications', path: '/notifications', count: c.notifications },
      { label: 'chat', path: '/i/chat', count: c.chat },
      // X folded bookmarks and likes into one "history" page; its tabs
      // live under several addresses, all of them this item.
      {
        label: 'bookmarks',
        path: '/i/bookmarks',
        also: new RegExp(`^/i/(bookmarks|history|saved)(/|$)|/bookmarks(/|$)${me ? `|^/${me}/likes/?$` : ''}`, 'i'),
      },
      ...(me && d.settings().railLists ? [{ label: 'lists', path: `/${me}/lists`, also: /^\/i\/lists(\/|$)/i }] : []),
      { label: 'explore', path: '/explore' },
      ...(me ? [{ label: 'profile', path: `/${me}` }] : []),
    ];
  }

  function drawRail() {
    const onHome = path === '/home' || path === '/';
    const f = d.feeds();
    const activeFeed: HomeFeed | null = onHome
      ? (f.active ?? (d.settings().home === 'for you' ? 'for-you' : 'following'))
      : null;
    const allPlaces = places();
    // Only the closest item is current: /you/lists is lists, not also profile.
    const currentPlace = onHome
      ? undefined
      : allPlaces
          .filter((n) => path === n.path || path.startsWith(n.path + '/') || !!n.also?.test(path))
          // A pattern match outranks a plain prefix (/you/likes is history, not profile).
          .map((n) => ({ path: n.path, rank: n.also?.test(path) ? 1e3 : n.path.length }))
          .sort((a, b) => b.rank - a.rank)[0]?.path;

    const topHtml = feedItems()
      .map((n) => {
        const on = n.feed === activeFeed;
        const cls = [n.isList ? 'pl' : '', on ? 'on' : ''].filter(Boolean).join(' ');
        const inner = n.isList ? `<span class="lbl">${esc(n.label)}</span>` : n.label;
        return `<a href="/home" data-feed="${esc(n.feed)}" class="${cls}">${inner}</a>`;
      })
      .join('');

    const midHtml = allPlaces
      .map((n) => {
        const on = n.path === currentPlace;
        return `<a href="${esc(n.path)}" data-go="${esc(n.path)}" class="${on ? 'on' : ''}">${n.label}${n.count ? `<span class="n">${esc(n.count)}</span>` : ''}</a>`; // counts are read off X's page
      })
      .join('');

    items.innerHTML = `${topHtml}<div class="gap"></div>${midHtml}`;
  }

  rail.addEventListener('click', (e) => {
    const a = (e.target as Element).closest('a');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    if (a.dataset.feed) d.goFeed(a.dataset.feed as HomeFeed);
    else if (a.dataset.go) d.go(a.dataset.go);
    else if (a.dataset.act === 'write') d.write();
    else if (a.dataset.act === 'search') open('');
    else if (a.dataset.act === 'tune') open('', 'tune');
  });
  asideEl.addEventListener('click', (e) => {
    if ((e.target as Element).closest('button')) d.reveal();
    asideEl.querySelector('button')!.textContent = document.documentElement.hasAttribute('data-rx-reveal') ? 'hide' : 'show';
  });

  // ── Palette ────────────────────────────────────────────────────────────────
  let sel = 0;
  let shown: Cmd[] = [];
  let tuneOnly = false;
  // People matching what is typed, from X's own lookup. They arrive a beat
  // after the local matches; the last answer stays up until the next lands,
  // so the list never empties and refills between keystrokes.
  let people: Person[] = [];
  let peopleTimer = 0;
  let peopleAsk = 0;
  const who = (q: string) => q.trim().replace(/^@/, '').trim();
  function askPeople() {
    clearTimeout(peopleTimer);
    const q = who(input.value);
    if (tuneOnly || !q) {
      people = [];
      return;
    }
    const ask = ++peopleAsk;
    peopleTimer = window.setTimeout(() => {
      void d.people(q).then((list) => {
        if (ask !== peopleAsk || scrim.hidden) return;
        people = list;
        drawList();
      });
    }, 130);
  }

  function commands(q: string): Cmd[] {
    const s = d.settings();
    const go: Cmd[] = [
      ...feedItems().map((n) => ({
        group: 'go' as const,
        label: n.isList && s.case !== 'x' ? n.label.toLowerCase() : n.label,
        hint: n.hint,
        run: () => d.goFeed(n.feed),
      })),
      ...places().map((n) => ({
        group: 'go' as const,
        label: n.label,
        hint: n.count ? n.count : n.path,
        run: () => d.go(n.path),
      })),
    ];
    const act: Cmd[] = [
      { group: 'do', label: 'write a post', hint: 'n', run: d.write },
    ];
    // Tools for fixing x–minimal itself: last, under everything you'd use.
    const debug: Cmd[] = [
      { group: 'debug', label: 'measure lag (27s)', hint: 'scroll as usual', run: () => { toast('measuring for about 27s. scroll and hover as usual; x will switch looks partway'); void d.measure().then(toast, (e) => toast(`measure failed: ${e}`)); } },
      { group: 'debug', label: 'send page structure', hint: 'dev receiver', run: () => void d.capture('send').then(toast, (e) => toast(`send failed: ${e}`)) },
      { group: 'debug', label: 'check styles', hint: 'what still looks like x', run: () => void d.check().then(toast, (e) => toast(`check failed: ${e}`)) },
      { group: 'debug', label: 'send the next popup', hint: 'hover card, menu…', run: () => { toast('open a hover card or menu: it sends when it appears'); void d.captureNext('send').then(toast, (e) => toast(`send failed: ${e}`)); } },
      { group: 'debug', label: 'copy the next popup', hint: 'hover card, menu…', run: () => { toast('open a hover card or menu: it is copied when it appears'); void d.captureNext('copy').then(toast, (e) => toast(`copy failed: ${e}`)); } },
      { group: 'debug', label: 'copy page structure', hint: 'clipboard', run: () => void d.capture('copy').then(toast, (e) => toast(`capture failed: ${e}`)) },
      // For everyone, in every build: the same outline with all names, text and links removed. The first two
      // also open GitHub's issue form, filled in, to paste it into; the third only copies it.
      { group: 'debug', label: 'report a problem', note: 'copies this page’s outline (names, text and links removed) and opens a github bug report to paste it into', run: () => void d.report('page').then(toast, (e) => toast(`report failed: ${e}`)) },
      { group: 'debug', label: 'report a popup', note: 'the same for a menu or hover card: choose this, then open it', run: () => { toast('open the menu or hover card: the report is made as it appears'); void d.report('popup').then(toast, (e) => toast(`report failed: ${e}`)); } },
      { group: 'debug', label: 'copy a report', note: 'the same outline, only copied, to send another way', run: () => void d.capture('report').then(toast, (e) => toast(`report failed: ${e}`)) },
    ];
    const tune: Cmd[] = TUNE.map((t) => ({ group: 'tune', label: t.label, key: t.key, options: t.options, note: t.note, section: t.section, show: t.show }));
    if (!__DEV__) debug.splice(0, debug.length - 3); // a release keeps the three report tools: nothing personal is copied by them
    const all = [...go, ...act, ...tune, ...debug];
    const query = q.trim().toLowerCase();
    // Opened from "tune" in the rail: the settings alone, until you type.
    if (!query && tuneOnly) return [...tune, ...debug];
    if (!query) return s.enabled ? all : [...tune.filter((t) => t.key === 'enabled'), ...go, ...act, ...tune.filter((t) => t.key !== 'enabled'), ...debug];
    const hits = all.filter((c) => c.label.toLowerCase().includes(query) || c.group.startsWith(query) || !!c.section?.startsWith(query) || !!c.note?.includes(query) || !!c.options?.some((o) => (c.show?.[o] ?? o) === query));
    if (tuneOnly) return hits.filter((c) => c.group === 'tune' || c.group === 'debug');
    // People sit after the places and actions that match and before the
    // settings; "@…" asks for people alone.
    const folk: Cmd[] = (query === 'tune' ? [] : people).map((p) => ({ group: 'people', label: p.name, hint: p.note, person: p, run: () => d.go(`/${p.handle}`) }));
    const find: Cmd[] = query !== 'tune' && who(q) ? [{ group: 'do', label: `search x for “${q.trim()}”`, hint: '↵', run: () => d.search(q.trim()) }] : [];
    if (query.startsWith('@')) return [...folk, ...find];
    // A command whose name begins with what you typed comes first, ahead of people: "report a problem" must
    // never land on someone called "Reporte…", nor "theme" on someone called "Theme…".
    const named = hits.filter((c) => c.label.toLowerCase().startsWith(query));
    const rest = hits.filter((c) => !named.includes(c));
    return [...named, ...rest.filter((c) => c.group === 'go' || c.group === 'do'), ...folk, ...rest.filter((c) => c.group !== 'go' && c.group !== 'do'), ...find];
  }

  function value(c: Cmd) {
    const v = d.settings()[c.key!];
    return typeof v === 'boolean' ? (v ? 'on' : 'off') : String(v);
  }

  function defVal(c: Cmd) {
    const v = DEFAULTS[c.key!];
    return typeof v === 'boolean' ? (v ? 'on' : 'off') : String(v);
  }

  function set(c: Cmd, opt: string) {
    const cur = d.settings()[c.key!];
    d.save({ [c.key!]: typeof cur === 'boolean' ? opt === 'on' : opt } as Partial<Settings>);
    // Once something has been changed the backdrop clears, so the page
    // shows what the change did.
    scrim.classList.add('peek');
    armed = false;
    drawList();
  }

  // Tune's fixed lines: the section jumps above the list, the keys and
  // "reset all" below it.
  let armed = false; // "reset all" asks once before it acts
  let litSec = '';
  let secHold = 0;
  function drawFixed() {
    const bare = tuneOnly && !input.value.trim();
    secs.hidden = !bare;
    keys.hidden = !tuneOnly;
    if (bare) {
      const names = [...new Set(TUNE.map((x) => x.section))];
      if (!names.includes(litSec)) litSec = names[0]!;
      secs.innerHTML = names.map((n) => `<span data-sec="${n}" class="${n === litSec ? 'on' : ''}">${n}</span>`).join('');
    }
    if (tuneOnly) {
      const s = d.settings();
      const n = TUNE.filter((x) => s[x.key] !== DEFAULTS[x.key]).length;
      keys.innerHTML = `<span>↑↓ move · ←→ change · esc close</span>${n ? `<u data-resetall>${armed ? `reset ${n} ${n === 1 ? 'setting' : 'settings'}?` : 'reset all'}</u>` : ''}`;
    }
  }
  const secTop = (g: HTMLElement) => g.offsetTop - list.offsetTop;
  secs.addEventListener('click', (e) => {
    const name = (e.target as Element).closest<HTMLElement>('[data-sec]')?.dataset.sec;
    if (!name) return;
    const i = shown.findIndex((c) => c.section === name);
    if (i >= 0) sel = i;
    litSec = name;
    secHold = Date.now() + 300;
    drawList();
    const g = list.querySelector<HTMLElement>(`.g[data-sec="${name}"]`);
    if (g) list.scrollTop = secTop(g);
    input.focus();
  });
  list.addEventListener('scroll', () => {
    if (secs.hidden || Date.now() < secHold) return;
    let cur = '';
    for (const g of list.querySelectorAll<HTMLElement>('.g[data-sec]')) if (secTop(g) <= list.scrollTop + 12) cur = g.dataset.sec!;
    if (list.scrollTop + list.clientHeight >= list.scrollHeight - 2) cur = TUNE[TUNE.length - 1]!.section;
    if (!cur || cur === litSec) return;
    litSec = cur;
    for (const el of secs.children) el.classList.toggle('on', (el as HTMLElement).dataset.sec === cur);
  }, { passive: true });
  keys.addEventListener('click', (e) => {
    if (!(e.target as Element).closest('[data-resetall]')) return;
    if (!armed) {
      armed = true;
      drawFixed();
      return;
    }
    armed = false;
    d.save(Object.fromEntries(TUNE.map((x) => [x.key, DEFAULTS[x.key]])) as Partial<Settings>);
    scrim.classList.add('peek');
    drawList();
    input.focus();
  });

  function step(c: Cmd, dir: 1 | -1) {
    const o = c.options!;
    set(c, o[(o.indexOf(value(c)) + dir + o.length) % o.length] ?? o[0]!);
  }

  // The typed word, marked where a label has it.
  function lit(label: string) {
    const q = input.value.trim().toLowerCase();
    const at = q ? label.toLowerCase().indexOf(q) : -1;
    return at < 0 ? esc(label) : `${esc(label.slice(0, at))}<mark>${esc(label.slice(at, at + q.length))}</mark>${esc(label.slice(at + q.length))}`;
  }

  function drawList() {
    shown = commands(input.value);
    drawFixed();
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    let last = '';
    list.innerHTML = shown
      .map((c, i) => {
        const title = c.section ? `tune · ${c.section}` : c.group;
        const head = title !== last ? `<div class="g"${c.section ? ` data-sec="${c.section}"` : ''}>${title}</div>` : '';
        last = title;
        const chg = !!c.options && value(c) !== defVal(c);
        const right = c.options
          ? `${chg ? '<u class="rs" data-reset>reset</u>' : ''}<span class="seg">${c.options.map((o) => `<span data-opt="${o}" class="${o === value(c) ? 'on' : ''}">${c.show?.[o] ?? o}</span>`).join('')}</span>`
          : `<span class="hint">${esc(String(c.hint ?? ''))}</span>`;   // a person's hint is X's text (it can quote display names)
        const face = c.person ? (c.person.avatar ? `<img class="av" src="${esc(c.person.avatar)}" alt="" width="24" height="24">` : '<span class="av"></span>') : '';
        const lab = c.person ? `<span class="who"><b>${esc(c.label)}</b>${c.person.verified && d.settings().badges !== 'hide' ? `<svg class="vf${d.settings().badges === 'blue' ? ' blue' : ''}" viewBox="0 0 24 24" role="img" aria-label="verified"><path d="${VERIFIED}"/></svg>` : ''}<span>@${esc(c.person.handle)}</span></span>` : `<span class="lab"><span class="nm"><span>${lit(c.label)}</span>${chg ? '<i class="dot" aria-label="changed"></i>' : ''}</span>${c.note ? `<small>${esc(c.note)}</small>` : ''}</span>`;
        return `${head}<div class="it ${c.person ? 'pp ' : ''}${i === sel ? 'sel' : ''}" data-i="${i}" role="option">${face}${lab}${right}</div>`;
      })
      .join('');
    // The foot, under everything. Tune carries the colophon (which build, who made it); the palette, opened
    // many times a day, carries only the mark, which opens tune.
    const about = tuneOnly || input.value.trim().toLowerCase() === 'tune';
    list.insertAdjacentHTML('beforeend', about
      ? `<div class="foot"><span>x–minimal ${VERSION}</span><a href="/codycollier" data-foot>made by @codycollier</a></div>`
      : `<div class="foot"><button class="logo" data-tune aria-label="x–minimal: open tune" title="x–minimal">${MARK}</button></div>`);
    list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  }

  function open(q: string, focus?: 'tune') {
    scrim.hidden = false;
    input.value = q;
    input.placeholder = focus === 'tune' ? 'type to find a setting…' : 'go to, search, write, tune…';
    tuneOnly = focus === 'tune';
    pal.classList.toggle('tune', tuneOnly);
    scrim.classList.remove('peek');
    armed = false;
    litSec = '';
    sel = 0;
    people = [];
    askPeople();
    drawList();
    requestAnimationFrame(() => input.focus());
  }
  function close() {
    scrim.hidden = true;
    input.blur();
  }

  input.addEventListener('input', () => {
    sel = 0;
    askPeople();
    drawList();
  });
  input.addEventListener('keydown', (e) => {
    const c = shown[sel];
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown') sel = Math.min(sel + 1, shown.length - 1);
    else if (e.key === 'ArrowUp') sel = Math.max(sel - 1, 0);
    else if (c?.options && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) step(c, e.key === 'ArrowRight' ? 1 : -1);
    else if (e.key === 'Enter' && c) {
      if (c.options) step(c, 1);
      else {
        close();
        c.run?.();
      }
    } else return;
    e.preventDefault();
    drawList();
  });
  // The pointer moves the selection, as the arrow keys do: the row under it
  // is the lit one, so a click always lands on what is highlighted.
  list.addEventListener('mousemove', (e) => {
    const it = (e.target as Element).closest<HTMLElement>('.it');
    if (!it) return;
    const i = Number(it.dataset.i);
    if (i === sel) return;
    list.querySelector('.sel')?.classList.remove('sel');
    it.classList.add('sel');
    sel = i;
  });
  list.addEventListener('click', (e) => {
    const t = e.target as Element;
    if (t.closest('[data-foot]')) {
      e.preventDefault();
      close();
      d.go('/codycollier');
      return;
    }
    if (t.closest('[data-tune]')) {
      open('', 'tune');
      return;
    }
    const it = t.closest<HTMLElement>('.it');
    if (!it) return;
    const c = shown[Number(it.dataset.i)];
    if (!c) return;
    const opt = t.closest<HTMLElement>('[data-opt]')?.dataset.opt;
    if (c.options && t.closest('[data-reset]')) set(c, defVal(c));
    else if (c.options) opt ? set(c, opt) : step(c, 1);
    else {
      close();
      c.run?.();
    }
  });
  scrim.addEventListener('mousedown', (e) => {
    if (e.target === scrim) close();
  });

  // ⌘K anywhere; "/" when you are not typing, since X's search box went with
  // its sidebar.
  addEventListener(
    'keydown',
    (e) => {
      const k = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && k === 'k') {
        e.preventDefault();
        e.stopImmediatePropagation();
        scrim.hidden ? open('') : close();
      } else if (k === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !editing(e) && d.settings().enabled) {
        e.preventDefault();
        e.stopImmediatePropagation();
        open('');
      }
    },
    true,
  );

  return {
    update(s) {
      host.toggleAttribute('data-off', !s.enabled);
      rail.hidden = !s.enabled;
      drawRail();
      if (!scrim.hidden) drawList();
    },
    route(p, route) {
      path = p;
      host.dataset.route = route;
      const segs = p.split('/').filter(Boolean);
      crumb.textContent =
        route === 'status' ? `/ ${segs[0]} / post` : route === 'profile' ? `/ ${segs.join(' / ')}` : `/ ${segs[0] === 'i' ? segs[1] ?? '' : segs[0] ?? 'home'}`;
      asideEl.hidden = true;
      drawRail();
    },
    modal(open) {
      host.toggleAttribute('data-modal', open);
    },
    railRight() {
      return rail.getBoundingClientRect().right;
    },
    toast,
    scrolling(on) {
      host.toggleAttribute('data-scrolling', on);
    },
    aside(n, isShown) {
      const parts = [n.grok && `${n.grok} @grok`, n.emoji && `${n.emoji} emoji-only`].filter(Boolean);
      asideEl.hidden = !parts.length;
      asideEl.innerHTML = `<span>set aside</span><span>${parts.join(' · ')}</span><button type="button">${isShown ? 'hide' : 'show'}</button>`;
    },
  };
}

function editing(e: KeyboardEvent) {
  const t = e.composedPath()[0] as HTMLElement | undefined;
  return !!t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName));
}

function esc(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

const STYLE = `
:host { color-scheme: inherit; }
* { box-sizing: border-box; }
a { color: inherit; text-decoration: none; }
kbd { font: inherit; color: var(--rx-ink-3); }
[hidden] { display: none !important; }

.rail {
  position: fixed;
  /* The logo's line shares a center with X's page header (53px, given 20px
   * of air on top in classic.css): header center 20 + 26.5 = 46.5px, logo
   * row 32 + 29 / 2 = 46.5px. The row has a fixed height: with only an icon
   * in it, it shrank to the icon and sat 5px high. */
  top: 32px;
  left: max(28px, calc(50vw - 320px - 236px));
  width: 176px;
  display: flex; flex-direction: column;
  font: 400 var(--rx-rail, 13.5px)/28px var(--rx-sys);
  color: var(--rx-ink-2);
  -webkit-font-smoothing: antialiased;
}
@media (max-width: 999px) { .rail { display: none; } }
.rail a { display: flex; justify-content: space-between; align-items: baseline; transition: color var(--rx-fast) var(--rx-ease); }
.rail a.pl { text-transform: var(--rx-case, lowercase); }
.rail a .lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.rail a:hover, .rail a.on { color: var(--rx-ink); }
.rail a.on::before { content: ''; position: absolute; left: -14px; margin-top: 12px; width: 4px; height: 4px; border-radius: 50%; background: var(--rx-ink); }
.rail .n { color: var(--rx-ink); font-variant-numeric: tabular-nums; }
.rail .mark { justify-content: flex-start; gap: 10px; align-items: center; margin-bottom: 30px; color: var(--rx-ink); height: 29px; }
.rail .mark .x { width: 19px; height: 19px; fill: currentColor; flex: none; }
.rail .mark .crumb { display: none; color: var(--rx-ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 150px; }
.rail .gap { height: 20px; }
:host([data-route='media']) .rail, :host([data-modal]) .rail { display: none; }
.rail { transition: opacity var(--rx-slow) var(--rx-ease); }
.toast { position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); padding: 10px 16px; border-radius: 999px; background: var(--rx-glass, #111); backdrop-filter: var(--rx-glass-filter); -webkit-backdrop-filter: var(--rx-glass-filter); color: var(--rx-ink, #fff); border: 0; font: 400 13px/16px var(--rx-sys); box-shadow: var(--rx-shadow); animation: rise-t .22s var(--rx-ease); box-shadow: var(--rx-glass-edge), var(--rx-shadow); }
.toast button { all: unset; cursor: pointer; color: var(--rx-ink); text-decoration: underline; text-underline-offset: 3px; text-decoration-color: var(--rx-line-2); }
@keyframes rise-t { from { opacity: 0; transform: translate(-50%, 8px); } }
.rail .aside { margin-top: 22px; padding-top: 12px; border-top: 1px solid var(--rx-line); display: flex; flex-direction: column; line-height: 20px; color: var(--rx-ink-3); }
.rail .aside span:nth-child(2) { color: var(--rx-ink-2); }
.rail .aside button { all: unset; cursor: pointer; color: var(--rx-ink); text-decoration: underline; text-underline-offset: 3px; text-decoration-color: var(--rx-line-2); width: fit-content; }

.scrim {
  position: fixed; inset: 0; width: 100vw; height: 100vh;
  background: color-mix(in srgb, var(--rx-bg, #f7f7f5) 55%, transparent);
  backdrop-filter: blur(3px);
  animation: in .14s ease-out;
}
.pal {
  position: absolute; left: 50%; top: 11vh; width: min(620px, calc(100vw - 32px)); transform: translateX(-50%);
  background: var(--rx-glass, var(--rx-surface, #fff)); color: var(--rx-ink, #111);
  backdrop-filter: var(--rx-glass-filter); -webkit-backdrop-filter: var(--rx-glass-filter);
  border: 0; border-radius: 12px;
  box-shadow: var(--rx-glass-edge), var(--rx-shadow);
  overflow: hidden;
  font: 400 14px/20px var(--rx-sans);
  -webkit-font-smoothing: antialiased;
  animation: rise .18s cubic-bezier(.2,.8,.2,1);
}
.bar { display: flex; align-items: center; gap: 12px; height: 56px; padding: 0 18px; border-bottom: 1px solid var(--rx-line); }
.bar kbd, .bar .esc { font: 400 11px/1 var(--rx-sys); color: var(--rx-ink-3); }
.bar kbd { border: 1px solid var(--rx-line-2); border-radius: 3px; padding: 5px 6px 6px; text-box: trim-both cap alphabetic; }
input { all: unset; flex: 1; font: 400 17px/24px var(--rx-sans); letter-spacing: -0.01em; color: var(--rx-ink); caret-color: var(--rx-accent); }
input::placeholder { color: var(--rx-ink-3); }
/* The scrollbar has its own lane (it used to sit over the option chips) and is a thin gray line, not the system's. */
/* contain: reaching the end of the list must not hand the wheel on to the feed behind the palette. */
.list { max-height: min(62vh, 560px); overflow-y: auto; overscroll-behavior: contain; padding: 4px 0 8px; scrollbar-width: thin; scrollbar-color: var(--rx-line-2, #d4d2ca) transparent; scrollbar-gutter: stable; }
.foot { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 4px 16px; margin-top: 14px; padding: 14px 18px 8px; border-top: 1px solid var(--rx-line); font: 400 12px/16px var(--rx-sys); color: var(--rx-ink-3); }
.foot a { color: var(--rx-ink-2); text-decoration: none; cursor: pointer; transition: color .06s; }
.foot a:hover { color: var(--rx-ink); text-decoration: underline; text-underline-offset: 3px; }
.foot .logo { all: unset; display: flex; align-items: center; height: 16px; cursor: pointer; color: var(--rx-ink-3); transition: color .06s; }
.foot .logo:hover, .foot .logo:focus-visible { color: var(--rx-ink); }
.foot .logo svg { width: 15px; height: 11px; fill: currentColor; }
.g { padding: 12px 18px 4px; font: 400 12px/16px var(--rx-sys); color: var(--rx-ink-3); }
.it { display: flex; justify-content: space-between; align-items: center; gap: 16px; min-height: 38px; padding: 0 18px; cursor: pointer; transition: background-color .06s; }
.it.sel { background: var(--rx-hover); }
.it.pp { justify-content: flex-start; gap: 10px; }
.it.pp .hint { margin-inline-start: auto; flex: none; }
.av { flex: none; width: 24px; height: 24px; border-radius: 50%; background: var(--rx-surface-2, var(--rx-hover)); object-fit: cover; }
.who { display: flex; align-items: baseline; gap: 6px; min-width: 0; white-space: nowrap; overflow: hidden; }
.who b { font-weight: 500; overflow: hidden; text-overflow: ellipsis; }
.who > span { color: var(--rx-ink-3); font-size: 12.5px; flex: none; }
.vf { flex: none; align-self: center; width: 14px; height: 14px; fill: var(--rx-ink); margin-inline-start: -2px; }
.vf.blue { fill: #1d9bf0; }
.it:active { background: color-mix(in srgb, var(--rx-ink) 10%, transparent); }
.it:has(.seg) { cursor: pointer; }
.it:has(.seg):active { background: var(--rx-hover); }
.lab { display: flex; flex-direction: column; gap: 3px; min-width: 0; padding: 9px 0; }
.lab small { font: 400 11.5px/1.35 var(--rx-sys); color: var(--rx-ink-3); }
.it .seg { flex: none; }
.hint { font: 400 12.5px/1 var(--rx-sys); color: var(--rx-ink-3); transition: color .06s; }
.it.sel .hint { color: var(--rx-ink-2); }
.hint::after { content: '↵'; margin-inline-start: 10px; color: transparent; }
.it.sel .hint::after { color: var(--rx-ink-3); }
/* Options are small buttons: a filled chip for the one in force, a lighter
 * chip under the pointer, and a visible press. */
.seg { display: flex; gap: 2px; font: 400 12.5px/1 var(--rx-sys); margin-inline-end: -8px; }
/* The chip's box is trimmed to the word's capital height and baseline (text-box), so it centers by the letters
 * themselves, not by the font's built-in space above and below, which differs from San Francisco to Segoe to
 * Inter: a padding nudge that centered it on one system sank it on another. One px more below than above lifts
 * the word half a px, so plain lowercase words (sans) and ones with tall letters (dark, 14) balance. */
.seg span { color: var(--rx-ink-3); cursor: pointer; padding: 7px 8px 8px; text-box: trim-both cap alphabetic; border-radius: 4px; transition: background-color .06s, color .06s; }
.seg span:hover { color: var(--rx-ink); background: color-mix(in srgb, var(--rx-ink) 7%, transparent); }
.seg span:active { background: color-mix(in srgb, var(--rx-ink) 16%, transparent); transform: translateY(0.5px); }
.seg span.on { color: var(--rx-ink); background: color-mix(in srgb, var(--rx-ink) 12%, transparent); font-weight: 500; }
.scrim { transition: background-color .2s ease-out, backdrop-filter .2s ease-out; }
.scrim.peek { background: transparent; backdrop-filter: none; }
/* Tune is taller (most settings without scrolling), and centered like the
 * palette at every width. */
.pal.tune { top: 7vh; }
.pal.tune .list { max-height: calc(86vh - 56px - 38px - 41px); }
.secs { display: flex; gap: 18px; height: 38px; align-items: center; padding: 0 18px; border-bottom: 1px solid var(--rx-line); font: 400 12.5px/1 var(--rx-sys); color: var(--rx-ink-3); }
.secs span { cursor: pointer; padding: 6px 0; transition: color .06s; }
.secs span:hover, .secs span.on { color: var(--rx-ink); }
.keys { display: flex; justify-content: space-between; align-items: center; height: 41px; padding: 0 18px; border-top: 1px solid var(--rx-line); font: 400 11.5px/1 var(--rx-sys); color: var(--rx-ink-3); }
.keys u, .rs { text-decoration: none; cursor: pointer; transition: color .06s; }
.keys u { color: var(--rx-ink-2); }
.keys u:hover, .rs:hover { color: var(--rx-ink); }
.pal.tune .foot { margin-top: 6px; }
.nm { display: flex; align-items: center; gap: 7px; }
.dot { flex: none; width: 4px; height: 4px; border-radius: 50%; background: var(--rx-ink); }
.rs { flex: none; margin-inline-start: auto; margin-inline-end: -6px; font: 400 12px/1 var(--rx-sys); color: var(--rx-ink-3); visibility: hidden; }
.it.sel .rs { visibility: visible; }
mark { background: none; color: inherit; text-decoration: underline; text-underline-offset: 3px; text-decoration-color: var(--rx-ink-3); }
@keyframes in { from { opacity: 0; } }
@keyframes rise { from { opacity: 0; transform: translate(-50%, 6px) scale(.99); } }
@media (prefers-reduced-motion: reduce) { .scrim, .pal { animation: none; } }
`;
