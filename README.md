<p>
  <img src="brand/logo.svg" alt="X–Minimal" width="300">
</p>

X–Minimal is a Chrome extension that restyles x.com (formerly Twitter) in place: one column, one gutter, words instead of icons, and hairlines instead of boxes.

It runs only on X's own sites (x.com, pro.x.com and twitter.com), and it asks for one permission, `storage`, to remember your settings. It makes two kinds of request of its own, both to X: it fetches X's translation of a post when you press "translate", and it looks up matching people as you type in the palette (outside tune), using the same lookup X's own search box makes as you type. Dark and light work by setting X's own `night_mode` cookie in your browser. Apart from those requests to X, nothing leaves your browser. The [privacy policy](PRIVACY.md) has the details.

Made by Cody Collier ([@codycollier](https://x.com/codycollier) on X) at [a90.com](https://a90.com). Not affiliated with X Corp.

X–Minimal is a personal project, built around how I use X. If it doesn't fit the way you use X, fork it and make it yours.

![X–Minimal: X, minus the noise](docs/readme/1-hero.png)

| | |
|---|---|
| ![X's icon sidebar beside X–Minimal's rail of words](docs/readme/2-sidebar.png) | ![Actions as words, with counts beside them](docs/readme/3-actions.png) |
| ![The ⌘K palette](docs/readme/4-palette.png) | ![The theme setting, and one post in dark and in light](docs/readme/5-themes.png) |

## Install

X–Minimal isn't on the Chrome Web Store. Build it from source with [Bun](https://bun.sh) (1.4 or newer) or Node/npm:

```sh
bun install
bun run build            # writes .output/chrome-mv3 (or: npm install && npm run build)
```

Open `chrome://extensions`, turn on Developer mode, click **Load unpacked**, and pick `.output/chrome-mv3`.

## What it does

- Layout: one 640px column and a text rail (`home`, pinned lists, `for you`, then `notifications`, `chat`, `bookmarks`, `lists`, `explore`, `profile`).
- Type: your system's own sans throughout (San Francisco on a Mac, Segoe UI on Windows). X–Minimal bundles and downloads no fonts. Interface labels are lowercase; names and what people wrote keep their case.
- Posts: 32px avatars on one gutter and text on another. The action row is a gray line of words and counts (`reply 4 · repost 2 · like 118`), with your own likes and reposts in the accent. Quoted posts are blockquotes with a rule on the left.
- Post pages: the opened post is set larger, its date line carries the view count, and replies by the author are tagged. "@grok is this true" and emoji-only replies are folded behind one line you can open.
- Home: opens on Following with the tab bar hidden; your pinned lists and `for you` sit in the left rail and switch Home's tabs in place (also reachable via `⌘K`). In Following, a line marks where you stopped reading.
- Profiles: name, bio and one lowercase line of facts. Banners are off by default.
- Everywhere else: chat, settings, lists, search, notifications and bookmarks get the same gutter, type and hairlines, X Chat included.

## Keys

| | |
|---|---|
| `⌘K` / `Ctrl+K` | The palette: go anywhere, find people by name (start with `@` for people only), search, write a post, or change any setting below |
| `/` | The palette, when you aren't typing in a field |
| `n` | Write a post (X's own key) |
| `⌥⇧R` / `Alt+Shift+R`, or the toolbar icon | Turn X–Minimal on or off |

## Settings

All of these are under `tune` in the rail, or type a few letters of a setting's name in the palette. The default comes first.

### Look

| Setting | Options | What it does |
|---|---|---|
| theme | dark · light · auto | Auto follows your system's light or dark mode. Dark and light set X's display setting in this browser (its `night_mode` cookie) so X draws the page that way. |
| post font | sans · mono · x default | What posts are set in: your system's sans, its mono, or X's own font. |
| post text size | 14 · 12 to 17 | In px. Mono is scaled to look the same size. |
| details font | sans · mono | Handles, times, counts, tabs and menus. |
| labels | lowercase · as x writes | Menus, tabs and buttons only. Names and posts never change. |
| spacing | airy · compact | Room between posts. |

### Posts

| Setting | Options | What it does |
|---|---|---|
| counts in the feed | always · on hover · off | Reply, repost and like numbers under posts. An opened post always shows them. |
| view counts | opened post · off | On an opened post's date line, or nowhere. |
| avatars | color · gray · off | Faces beside posts: in color, gray until you point at them, or none. |
| verified badges | plain · blue · hide | The check beside names in the text color, in X's blue, or hidden. Gold and gray checks keep their color. |
| grok button | show · hide | On each post and at the end of a translation line. |
| auto-translate | on · off | Presses X's own "show translation" as posts come up. The line under the post reads `translated from japanese · show original · grok`. |
| mark standout posts | on · off | A small ✦ on posts that people are saving unusually fast, compared with what you have scrolled past. |
| like what you save | off · on | `save` becomes `keep` and likes the post as well (undo takes back both). It's off by default because a like is public and a bookmark is private. |
| link cards | card · line | Links with no picture: an outlined card, or two plain lines. |
| boosted posts | hide · show | Posts someone paid to push into your feed: hidden, or shown with a small gray label. |

### Replies

| Setting | Options | What it does |
|---|---|---|
| fold @grok replies | on · off | "@grok is this true" replies go behind one "show" line under the post. |
| fold emoji-only replies | on · off | Replies that are only emoji go behind the same line. |

### Home

| Setting | Options | What it does |
|---|---|---|
| home feed | following · for you · x decides | The feed home opens on. You can still switch tabs. |
| feed tabs | hide · show | The for you · following bar at the top of home. |
| left-off line | on · off | In Following, a line where you stopped reading last time. |
| lists link | on · off | Lists in the left rail, under bookmarks. |

### Profiles

| Setting | Options | What it does |
|---|---|---|
| banners | off · slim · full | The photo across the top of a profile. |
| highlights tab | off · on | A highlights tab at the end of a profile's tabs. |

### Chat

| Setting | Options | What it does |
|---|---|---|
| message layout | stacked · bubbles | X Chat messages stacked on one edge under the sender's avatar, name and time (shown once per run), or as bubbles on two sides. |

### Always on

- One 640px column with a 16px gutter. Avatars are 32px, and text starts at 60px on every page.
- A text rail in place of X's icon sidebar, and no right sidebar.
- Actions as words (`reply · repost · like · save · share`) with counts beside them.
- X Chat, settings, lists, search, notifications, bookmarks, the composer, and the photo and video viewers in the same type and hairlines.
- X's accent color (buttons, switches, sliders) replaced by ink, and search matches marked in highlighter yellow.
- `x–minimal: on · off` in the palette brings back X's own look at once, as do `⌥⇧R` and the toolbar icon.

## How it works

x.com serves two front ends at the moment, plus X Chat as an app of its own, and X–Minimal styles all three:

- The classic app (React Native Web) is shaped through X's `data-testid` hooks, in `entrypoints/x.content/classic.css`.
- The new app (Tailwind over `--x-*` tokens) gets its tokens re-pointed first, then its components are shaped through X's semantic attributes, in `next.css`.
- X Chat is mounted in a shadow root. The content script appends `chat.css` and the token map inside it.

`base.css` holds the palette, the token map and the faces all three share. X Calls is a fourth app in a shadow root, styled the same way by `calls.css`. The stylesheets switch together, so turning X–Minimal off brings back X's own look at once, without a reload.

### Speed

X–Minimal should scroll like stock X, and it's measured against it: `tests/perf.ts` runs the same scripted scroll with X–Minimal off and on. On home, search, profiles and post pages, the main thread does the same work within a few percent, with the same number of slow frames, for three reasons.

First, the browser can rule most selectors out early. X hangs everything off `data-testid`, and every element sits under one, so a rule like `[data-testid='cardPoll'] div` used to make the browser walk up the tree for every div. A small page-world script (`stamp.content.ts`) gives each test id, role and label the sheets use an attribute of its own (`data-rxt-cardpoll`), in the same call where X writes the original, and the rules are rewritten at load to use it.

Second, only the parts on the page are styled. A rule joins its sheet when the part it styles first appears (a poll, a hover card, a dialog) and leaves after you navigate away. A typical page carries about half the sheet.

Third, rows are almost never restyled because of their neighbors. X rewrites row styles and adds rows as you scroll, and a rule that hangs descendants off `[style…]` or `:nth-child()` makes the browser revisit every row each time. The few rules like that are kept to notifications, settings, analytics and one dialog.

`tests/stylebench.ts` gives the style cost per element without scroll noise, and `tests/selstats.ts` shows which selectors and which invalidations cost the most.

X changes its markup often. When something looks off, press ⌘K and choose "report a problem". It copies an outline of the page (tags and test ids, with names and text replaced by their lengths and outside links removed, plus your settings, the X–Minimal version, and your browser and platform) and opens a GitHub issue to paste it into.

## Develop

```sh
bun install
bun run dev              # WXT dev mode
bun check                # types and the selector lint
```

### The audit

`tests/flows.ts` covers what moves. It presses the rail, every tab, menus, hover cards, the reply dialog and the search box, scrolls down and back, and records every frame. It reports stock X showing through, anything that moves after it's drawn, flashes in the tab bar, and animations that restart as posts are drawn. With `OFF=1` it records what stock X does on its own, and those findings are left out.

`tests/audit.ts` drives the built extension through every x.com page in a signed-in Chromium, screenshots each one, and measures what the eye would otherwise have to: gutter drift, leftover X blue or X's typeface, text over text or clipped at the side, and sideways overflow. It navigates, scrolls, hovers and opens menus. It never posts, likes or follows.

The tests drive Chromium through Playwright. Install it once with `bunx playwright install chromium`.

```sh
X_MINIMAL_E2E=1 bun run build
bun tests/audit.ts                 # every page → tests/audit/dark/index.html
bun tests/audit.ts home chat       # some pages
SCHEME=light bun tests/audit.ts
bun scripts/gallery.ts             # serves the contact sheets on :3470
```

The gallery and the receiver below listen on your own machine only. Set `HOST=0.0.0.0` to open one from another computer on your network. Both ask for a random key kept in `.auth/`: the gallery prints a link with its key, and a dev build carries the receiver's.

The tests sign in with `.auth/cookies.json` (`{"auth_token":"…","ct0":"…"}`), copied from your own browser's cookies for x.com. `.auth/` is gitignored; never commit it. They open @NASA's profile (set `PROFILE` for another) and one post you choose, set as `STATUS` (for example `STATUS=NASA/status/123…`), which is required. `PHOTOS` (a post with a strip of photos) and `COMMUNITY` (a community's id) add the photo viewer and community pages. Each can also go in `.auth/targets.json`; see `tests/targets.ts`.

`X_MINIMAL_DEV=1` adds maintainer entries to the palette that post a page outline or a style report to a receiver on your own machine (`scripts/receiver.ts`). Release builds leave out both the entries and the host permission they need.

`bun run zip` packs the build into a zip.

## Contributing

X changes its markup every few weeks, and one person can't watch every page, menu and popup. Reports and fixes from people who use X–Minimal every day keep it working, and they're welcome.

If something looks wrong, press ⌘K on that page and choose "report a problem" (or "report a popup" for a menu or hover card, then open it). A GitHub issue opens with the page, version and browser filled in, and the page's outline is on your clipboard: write a line about what's wrong, add a screenshot, and paste the outline. The form also asks whether stock X does the same with X–Minimal turned off (⌥⇧R), which says straight away whose bug it is.

If you can fix it, send a pull request. Keep each one to a single fix, say which page you checked it on, and run `bun check` first; GitHub runs the same check and a release build on every pull request. A change to scrolling or styling should keep X–Minimal as fast as stock X (see [Speed](#speed) and `tests/perf.ts`).

To add or change a setting, open an idea issue first so we can talk it through before you build it.

## License

Copyright (C) 2026 Cody Collier.

X–Minimal is licensed under the GNU General Public License, version 3 ([LICENSE](LICENSE)). You can use it, change it and share it. Anything you publish from it has to keep this copyright notice and be released with its full source under the same license. Pull requests are accepted under that license too.

The X–Minimal name and logo aren't part of the license. If you publish your own version, give it its own name and mark.

X and the X logo are trademarks of X Corp. The Inter font in `scripts/fonts`, used only to draw the store images, is under the SIL Open Font License (`scripts/fonts/OFL.txt`).
