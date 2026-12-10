# UI Foundation — Step 3: token corrections + visual audit harness

| Field | Value |
| :--- | :--- |
| **Request ID** | `UI-FOUNDATION-STEP3` |
| **Branch** | `feat/ui-foundation-step3` (cut from step-2, HEAD `cc8c11e`) |
| **Source** | This chat (direct instruction from the repo owner) |
| **Date** | Tue Dec 1 01:42:03 UTC 2026 |
| **Status** | Authoritative implementation contract — `frontend` implements, `qasec` verifies |
| **Design reference** | `docs/ui-reference/DESIGN_SPEC.md` (v1, §2 and §7 updated in the same change) |
| **Owner of this document** | `architect` (docs only; does **not** touch `tokens.css`, tests, or scripts) |

This file is the single source of truth for step 3. Where it disagrees with any comment in
code or any older request under `docs/requests/`, **this file wins**.

---

## 1. Scope

Two deliverables, both `frontend`:

1. **Token patch** to `frontend/src/styles/tokens.css` + one utility-class swap in
   `frontend/src/components/ui/badge.tsx`, mirroring the corrected DESIGN_SPEC §2 table.
2. **New audit harness** `frontend/scripts/ui-visual-audit.mjs`, wired as
   `npm run ui:audit`, producing machine-readable `report.json` + 5 PNGs per run.

Both are **contract-only** deliverables: no page/feature work, no new dependencies, no PR.

---

## 2. Token patch (step-2 follow-up)

### 2.1 Canonical hex table

This is the contract. `tokens.css` `:root`, `tokens.css` `.dark`, the `@theme inline`
mapping block, `frontend/src/test/tokens-v2.test.ts`, and DESIGN_SPEC §2 must all agree
with it byte-for-byte.

| Token | Light (`:root`) | Dark (`.dark`) | Declaration form | Delta vs step 2 |
| :--- | :--- | :--- | :--- | :--- |
| `--muted-foreground` | `#59606E` | `#A1A1AA` | `var(--tg-theme-hint-color, <hex>)` | light `#6B7280` → `#59606E` |
| `--primary-soft-foreground` | `#1558B0` | `#93C5FD` | static hex | light `#1A73E8` → `#1558B0` |
| `--input` | `#7E8694` | `#6B6D78` | static hex | light `#D4D6DC` → `#7E8694`, dark `#3A3A42` → `#6B6D78` |
| `--destructive` | `#DC2626` | `#DC2626` | `var(--tg-theme-destructive-text-color, <hex>)` | dark `#EF4444` → `#DC2626` (now identical red in **both** themes) |
| `--destructive-foreground` | `#FFFFFF` | `#FFFFFF` | static hex | unchanged value; now an **explicit** DESIGN_SPEC §2 row (it already exists in `tokens.css` as a "derived token" — delete that stale comment, keep the declaration) |
| `--destructive-soft` | `#FEE2E2` | `#450A0A` | static hex | unchanged (context row) |
| `--destructive-soft-foreground` | `#B91C1C` | `#FCA5A5` | static hex, **no `--tg-theme-*` fallback** | **NEW token** |

Nothing else in §2 changes. `--background`, `--foreground`, `--card`, `--card-foreground`,
`--muted`, `--primary`, `--primary-foreground`, `--primary-soft`, `--border`, `--ring`,
`--success-*`, `--warning-*` are untouched.

### 2.2 Semantics (must be reflected in the usage cell, not just the value)

- `--destructive` = **solid destructive fills** (delete buttons), plus **icon and border
  strokes** (non-text, `>= 3:1`). It is **not** an error/negative text colour any more.
- Error text and negative trend text (`-1.5%`) **on a soft tint** use
  `--destructive-soft-foreground`.
- `--destructive-foreground` = text/icons **on a solid** `--destructive` fill.

Why the third token exists — the collision is now fully resolved and each claimed pair
measures above the text threshold:

| Pair | Measured |
| :--- | ---: |
| `#FFFFFF` (destructive-foreground) on `#DC2626` (destructive fill) | 4.83:1 |
| `#B91C1C` (destructive-soft-foreground L) on `#FEE2E2` (destructive-soft L) | 5.30:1 |
| `#FCA5A5` (destructive-soft-foreground D) on `#450A0A` (destructive-soft D) | 8.51:1 |

Pre-patch state, measured (this is the bug being fixed): `bg-destructive-soft text-destructive`
was **3.95:1** in light (`#DC2626` on `#FEE2E2`) and **4.29:1** in dark (`#EF4444` on
`#450A0A`) — both below the 4.5 text floor.

### 2.3 Exact files and edits

| File | Required change |
| :--- | :--- |
| `frontend/src/styles/tokens.css` | `:root` block (~L28–L50) and `.dark` block (~L57–L74) both mirror the table above. Add `--destructive-soft-foreground` to **both** blocks. Remove the outdated "Derived token (not in the §2 table)" comment above `--destructive-foreground`. |
| `frontend/src/styles/tokens.css` — `@theme inline` (~L80–L100) | Add `--color-destructive-soft-foreground: var(--destructive-soft-foreground);` next to `--color-destructive` / `--color-destructive-soft` / `--color-destructive-foreground`. Do **not** add `--color-input` (deliberately absent so `text-input` stays the 16px type role — enforced by an existing test). |
| `frontend/src/components/ui/badge.tsx` (~L12) | `destructive: 'bg-destructive-soft text-destructive'` → `destructive: 'bg-destructive-soft text-destructive-soft-foreground'`. Utility class only — **no hex literal** (`src/components/ui` is a strict dir for `tokens:check`). |
| `frontend/src/test/tokens-v2.test.ts` | Update the spec mirror: `TOKENS` rows L55 (`muted-foreground` light), L59 (`primary-soft-foreground` light), L61 (`input` both), L67 (`destructive` dark) to the new hexes; add the `destructive-soft-foreground` row (`light: '#B91C1C', dark: '#FCA5A5'`, no `tg`); bump the row-count assertion (L79, currently `toHaveLength(20)` → `21`); add `destructive-soft-foreground` to the static-token list (L106–L116). Add the contrast block from §3. |

`--input` is a static token with **no** `@theme` colour mapping; DESIGN_SPEC §4 relies on
the `@utility border-input` rule (`border-color: var(--input)`), which already exists. Do not
"fix" that.

---

## 3. Measured WCAG contrast (verified by `architect`, pre-delegation)

These numbers are the contract. They were produced from the final hexes with WCAG 2.x
relative luminance by a standalone script (`(L1 + 0.05) / (L2 + 0.05)`, sRGB channels
linearised at `0.04045`), then re-derived independently — every cell round-trips to the
quoted 2 dp. The test must assert these exact 2 dp values **and** the thresholds.

Thresholds: **text 4.5**, **non-text (borders/icons) 3.0**.

| # | Pair | Theme | Ratio | Floor | Kind |
| ---: | :--- | :--- | ---: | ---: | :--- |
| 1 | `muted-foreground` on `background` | light | **5.85** | 4.5 | text |
| 2 | `muted-foreground` on `card` | light | **6.32** | 4.5 | text |
| 3 | `muted-foreground` on `muted` | light | **5.64** | 4.5 | text |
| 4 | `muted-foreground` on `background` | dark | **7.36** | 4.5 | text |
| 5 | `muted-foreground` on `card` | dark | **6.77** | 4.5 | text |
| 6 | `muted-foreground` on `muted` | dark | **6.03** | 4.5 | text |
| 7 | `primary-soft-foreground` on `primary-soft` | light | **5.95** | 4.5 | text |
| 8 | `primary-soft-foreground` on `primary-soft` | dark | **7.57** | 4.5 | text |
| 9 | `destructive-soft-foreground` on `destructive-soft` | light | **5.30** | 4.5 | text |
| 10 | `destructive-soft-foreground` on `destructive-soft` | dark | **8.51** | 4.5 | text |
| 11 | `destructive-foreground` (`#FFFFFF`) on `destructive` (`#DC2626`) | **both** | **4.83** | 4.5 | text |
| 12 | `input` (`#7E8694`) boundary vs `card` | light | **3.67** | 3.0 | non-text |
| 13 | `input` (`#7E8694`) boundary vs `background` | light | **3.40** | 3.0 | non-text |
| 14 | `input` (`#6B6D78`) boundary vs `card` | dark | **3.37** | 3.0 | non-text |
| 15 | `input` (`#6B6D78`) boundary vs `background` | dark | **3.67** | 3.0 | non-text |
| 16 | `destructive` (`#DC2626`) as icon/border vs `background` | light | **4.47** | 3.0 | non-text |
| 17 | `destructive` (`#DC2626`) as icon/border vs `card` | light | **4.83** | 3.0 | non-text |
| 18 | `destructive` (`#DC2626`) as icon/border vs `background` | dark | **3.91** | 3.0 | non-text |
| 19 | `destructive` (`#DC2626`) as icon/border vs `card` | dark | **3.59** | 3.0 | non-text |
| 20 | `destructive` (`#DC2626`) as icon/border vs `muted` | dark | **3.20** | 3.0 | non-text |
| 21 | `foreground` on `background` / `card` | light | **>= 15** | 15.0 | text |
| 22 | `foreground` on `background` / `card` | dark | **>= 15** | 15.0 | text |
| 23 | `ring` on `background` | light | **4.17** | 3.0 | non-text |
| 24 | `ring` on `background` | dark | **5.13** | 3.0 | non-text |

Rows 21–22 are stated as a **floor only** (`>= 15`, matching DESIGN_SPEC §2's contrast
invariant). Actual recomputed values, for the record: light/bg `17.04`, light/card `18.40`,
dark/bg `17.16`, dark/card `15.78`. Assert `>= 15`, not equality.

Surfaces used above (DESIGN_SPEC §2): `background` `#F6F6F7` / `#111113`, `card` `#FFFFFF` /
`#1A1A1E`, `muted` `#F1F2F4` / `#242429`, `primary-soft` `#E3F0FF` / `#1C2E4A`,
`destructive-soft` `#FEE2E2` / `#450A0A`.

Machine-readable assertion list (embed verbatim in `tokens-v2.test.ts`):

```js
// [fg, bg, expected2dp, floor, label]  — expected is informational; floor is the gate.
const CONTRAST_CASES = [
  ['#59606E', '#F6F6F7', 5.85, 4.5, 'muted-foreground L on background'],
  ['#59606E', '#FFFFFF', 6.32, 4.5, 'muted-foreground L on card'],
  ['#59606E', '#F1F2F4', 5.64, 4.5, 'muted-foreground L on muted'],
  ['#A1A1AA', '#111113', 7.36, 4.5, 'muted-foreground D on background'],
  ['#A1A1AA', '#1A1A1E', 6.77, 4.5, 'muted-foreground D on card'],
  ['#A1A1AA', '#242429', 6.03, 4.5, 'muted-foreground D on muted'],
  ['#1558B0', '#E3F0FF', 5.95, 4.5, 'primary-soft-foreground L on primary-soft'],
  ['#93C5FD', '#1C2E4A', 7.57, 4.5, 'primary-soft-foreground D on primary-soft'],
  ['#B91C1C', '#FEE2E2', 5.30, 4.5, 'destructive-soft-foreground L on destructive-soft'],
  ['#FCA5A5', '#450A0A', 8.51, 4.5, 'destructive-soft-foreground D on destructive-soft'],
  ['#FFFFFF', '#DC2626', 4.83, 4.5, 'destructive-foreground on destructive (both themes)'],
  ['#7E8694', '#FFFFFF', 3.67, 3.0, 'input L boundary on card'],
  ['#7E8694', '#F6F6F7', 3.40, 3.0, 'input L boundary on background'],
  ['#6B6D78', '#1A1A1E', 3.37, 3.0, 'input D boundary on card'],
  ['#6B6D78', '#111113', 3.67, 3.0, 'input D boundary on background'],
  ['#DC2626', '#F6F6F7', 4.47, 3.0, 'destructive L icon/border on background'],
  ['#DC2626', '#FFFFFF', 4.83, 3.0, 'destructive L icon/border on card'],
  ['#DC2626', '#111113', 3.91, 3.0, 'destructive D icon/border on background'],
  ['#DC2626', '#1A1A1E', 3.59, 3.0, 'destructive D icon/border on card'],
  ['#DC2626', '#242429', 3.20, 3.0, 'destructive D icon/border on muted'],
  ['#1A73E8', '#F6F6F7', 4.17, 3.0, 'ring L on background'],
  ['#3B82F6', '#111113', 5.13, 3.0, 'ring D on background'],
];
// Assertion shape: expect(Number(contrastRatio(fg, bg).toFixed(2))).toBe(expected)
//                  expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(floor)
// plus separate `>= 15` assertions for --foreground on background/card in both themes.
```

Do **not** assert computed styles for these pairs. `--muted-foreground`, `--destructive`,
and the surface tokens carry `var(--tg-theme-*, …)` fallbacks, so a live DOM inside a
Telegram WebView can resolve to Telegram-supplied colours. The contrast contract is defined
on the **fallback literals** (same convention as the existing ADR-0004 contract in
`frontend/src/test/tokens.test.ts`, which parses `cssFallback()`).

---

## 4. `ui-visual-audit.mjs` contract

New file `frontend/scripts/ui-visual-audit.mjs`; `frontend/package.json` gains exactly one
script line:

```json
"ui:audit": "node scripts/ui-visual-audit.mjs"
```

Invocation:

```bash
npm run ui:audit -- --base-url http://localhost:5173 --route /auth --mock-tma
```

### 4.1 CLI

| Flag | Required | Default | Meaning |
| :--- | :--- | :--- | :--- |
| `--base-url` | yes | — | Origin of a running dev/preview server, no trailing slash |
| `--route` | yes | — | App path to audit, e.g. `/auth` |
| `--out-dir` | no | `/tmp/ui-audit/<slug>` | Report + PNG destination, created with `mkdir -p` |
| `--mock-tma` | no | off | Inject a fake `window.Telegram.WebApp` with `initData` + `themeParams` |
| `--fixtures` | no | — | JSON scenario: `storage` seeding, `/api/**` stubs, readback `expect` gate (mutually exclusive with `--init-data`) |
| `--init-data` | no | — | Server-signed `initData` for a real stack (mutually exclusive with `--fixtures`) |
| `--expect` / `--expect-min` | no | fixture's | Override the readback selector / minimum **visible** match count |
| `--tg-theme <profile>` | no | off | Wave 9. Seed a real client palette (`green-amoled`, `white-blue`, `light-green`, `hostile`) into `window.Telegram.WebApp.themeParams`, force the profile's `colorScheme`, leave the app in **automatic (inherited)** mode (the manual theme pair is not seeded), then read the resolved custom properties and **fail** the mode unless `scripts/lib/theme-invariants.mjs` reports: every text pair >= 4.5:1, `--input` >= 3:1 on background/card/popover, background/card separated and (dark) card/popover separated, and every semantic role >= 40° of hue away from the accent. `<profile>` drives the mode matrix: `fa-<scheme>` + `en-<scheme>`. Each profile declares a `canvasPolicy`: `inherit` (resolved `--background` equals the seeded `bg_color`), `adjust` (a pure-white or off-band light canvas is moved in lightness only, so the resolved value must differ from the seed while staying on the same light/dark side — the P1-2 ascending ramp), or `repair` (an unusable mid-grey seed must be replaced) |
| `--hostile-tg-theme` | no | off | **Deprecated** alias of `--tg-theme hostile` (kept so older manifests still run) |
| `--probe <selector>` | no | — | Repeatable. Record each match's `rect top/height`, `scrollWidth`/`clientWidth`, `textOverflow` and line count; a clipped leaf text node fails the mode. In `report.json` the results live in `modes.<mode>.probes[]` (guard for D-C5-2/D-C5-11) |

`<slug>` = `--route` with a leading/trailing `/` trimmed, lowercased, every run of
non-`[a-z0-9]` replaced by `-`, and `root` if that leaves an empty string (`/auth` → `auth`,
`/s/noor-gallery` → `s-noor-gallery`, `/` → `root`).

Unknown flags and a missing required flag: print usage to stderr, exit `2`.

### 4.2 Dependencies — none added

Playwright is already on the machine; resolve it in this order, first hit wins:

1. `process.env.PLAYWRIGHT_MODULE` (path to the module dir or its `index.mjs`)
2. bare `playwright` (`await import('playwright')`) — works if it is ever installed locally
3. glob `~/.npm/_npx/*/node_modules/playwright/index.mjs` (known-good:
   `/home/ubuntu/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs`)
4. `/usr/local/nvm/versions/node/*/lib/node_modules/playwright/index.mjs`

Chromium binaries live in `~/.cache/ms-playwright` (present: `chromium-1255`,
`chromium_headless_shell-1255`) — set
`process.env.PLAYWRIGHT_BROWSERS_PATH ??= `${os.homedir()}/.cache/ms-playwright`` before
importing. If no Playwright module is found, exit `2` with a message naming the four
probes. **`frontend/package.json` `dependencies`/`devDependencies` must not change.**

### 4.3 Matrix — four modes, one browser context each

| mode | lang | theme | expected `html[dir]` |
| :--- | :--- | :--- | :--- |
| `fa-light` | `fa` | `light` | `rtl` |
| `fa-dark` | `fa` | `dark` | `rtl` |
| `en-light` | `en` | `light` | `ltr` |
| `en-dark` | `en` | `dark` | `ltr` |

Viewport for every mode: `375 x 812`, `deviceScaleFactor: 2`, `isMobile: true`,
`hasTouch: true`.

Determinism is achieved with `page.addInitScript(...)` **before** the first `goto`, setting:

```js
sessionStorage.setItem('telegram-crm:lang', '<fa|en>');
sessionStorage.setItem('telegram-crm:theme', '<light|dark>');
```

Both keys are real and honoured at boot (verified): `telegram-crm:lang` is `LANGUAGE_KEY`
in `frontend/src/shared/lib/i18n.ts` (read at module init, before first render) and
`telegram-crm:theme` is `THEME_KEY` in `frontend/src/shared/lib/ThemeProvider.tsx` (read in
the `useState` initialiser, so it beats `telegram.colorScheme`). **No app code change is
needed to make the audit switchable** — do not add an audit-only branch to `src/`.

Because the theme class is applied in a React effect, wait for
`document.documentElement.classList.contains('dark') === (theme === 'dark')` (and for `lang`
/`dir` to match) before measuring; a fixed `sleep` is not acceptable.

`--mock-tma` additionally injects, in the same `addInitScript`, a `window.Telegram.WebApp`
shape sufficient for `frontend/src/shared/lib/telegram.ts` (`isInsideTelegram()` returns
`true` only when `WebApp.initData` is a non-empty string; `TmaOnlyGate` unmounts the app
otherwise):

```js
window.Telegram = { WebApp: {
  initData: 'query_id=AAHdF6IQAAAAAN0XohDhrOrc&user=%7B%22id%22%3A1%7D&auth_date=1733000000&hash=mock',
  initDataUnsafe: { user: { id: 1, language_code: 'en', username: 'audit_bot' } },
  colorScheme: '<light|dark>', themeParams: {}, platform: 'android', version: '7.0',
  ready() {}, expand() {}, close() {}, setHeaderColor() {}, setBackgroundColor() {},
  openTelegramLink() {}, openLink() {}, requestContact() {},
  HapticFeedback: { impactOccurred() {}, notificationOccurred() {}, selectionChanged() {} },
  onEvent() {}, offEvent() {},
}};
```

Keep `themeParams` empty: the audit must measure the **documented fallback hexes**, not
Telegram-supplied colours (see §3). `initTelegramEnvironment()` guards the `@tma.js/sdk`
`init()` call and the raw-`initData` read in `try/catch` blocks, so a partial mock object is
safe.

### 4.4 Five checks per mode

Every check records `{ pass: boolean, detail: string }`; every failure also pushes
`{ check, selector, detail }` into `failures[]` for that mode.

**(a) `no-horizontal-scroll`** — at both `375` and `360` px width
(`page.setViewportSize`, then measure, then restore `375` before the screenshot):
`document.documentElement.scrollWidth <= window.innerWidth` (1px tolerance for subpixel
rounding). Detail names up to 5 offending elements:
`document.querySelectorAll('*')` filtered to `rect.right > innerWidth + 1`, rendered as a
short `tag.class` path.

**(b) `touch-targets`** — every **visible** interactive control must have
`getBoundingClientRect()` `width >= 44 && height >= 44`.

In scope: `a[href]`, `button`, `[role="button"]`, `[role="tab"]`, `[role="switch"]`,
`[role="checkbox"]`, `input[type="checkbox"]`, `input[type="radio"]`,
`input[type="submit"]`, `input[type="button"]`, `select`, `summary`, `label[for]`.

Visible = `rect.width > 0 && rect.height > 0` and `getComputedStyle(el).visibility !== 'hidden'`
and no `hidden` attribute and not inside a `[aria-hidden="true"]` subtree.

Excluded — **inline text links only**: `a[href]` where
`getComputedStyle(el).display === 'inline'`, the link has no non-transparent
`background-color`, and `border-top/right/bottom/left-width` are all `0px`. Any anchor that
is `inline-block`/`flex`/`grid`, padded, bordered, or filled stays in scope. Record the
exclusion count in `detail` so a silently-empty check is visible.

**(c) `input-font-size`** — every visible `input`, `select`, `textarea` (excluding
`type=hidden`) must have `parseFloat(getComputedStyle(el).fontSize) >= 16`. Rationale:
DESIGN_SPEC §3 `text-input` and iOS/WebView auto-zoom.

**(d) `direction-and-images`** — `document.documentElement.getAttribute('dir')` equals
`rtl` for `fa` / `ltr` for `en`; **and** no broken images:
`[...document.images].filter(img => img.complete && img.naturalWidth === 0)` must be empty
(report `src`).

**(e) `sticky-header-z-order`** — scroll the page to `y = 600` (or `scrollHeight` if
smaller), wait one animation frame, then at `x = viewportWidth / 2` sample `y = 8`, `20`,
`40` (inside the 56px `h-14` sticky header band). For each sample,
`document.elementFromPoint(x, y)` must be the header element or a descendant of it. The
header is located as the first element matching `header, [data-slot="header"]` with
`getComputedStyle(el).position === 'sticky'|'fixed'` and a `top` of `0`; if none exists,
the check passes with `detail: 'no sticky header on this route'` (never silently skipped —
the string goes in the report).

**Modal exception (Wave 5).** When the audited fixture opens a full-viewport modal
(`[role="dialog"][aria-modal="true"]` — every `BottomSheet` and the `ConfirmDialog`), the
overlay legitimately paints over the sticky header, so the invariant *flips* rather than
being skipped: each sample must hit the modal overlay's root (the dialog's top-level
`fixed inset-0` ancestor) and must **not** hit the header. A sheet demoted below the header
(z-order inversion) still FAILs, and the detail string names the overlay path
(`modal overlay div.fixed.inset-0.z-40 covers the sticky header (expected while open)`).
A sheet-open fixture is the only way to audit content that lives inside a `BottomSheet`.

### 4.5 Output

`<out-dir>/report.json`:

```json
{
  "baseUrl": "http://localhost:5173",
  "route": "/auth",
  "outDir": "/tmp/ui-audit/auth",
  "generatedAt": "2026-12-01T01:42:03.000Z",
  "modes": {
    "fa-light": {
      "pass": false,
      "checks": {
        "no-horizontal-scroll": { "pass": false, "detail": "scrollWidth 412 > 375" },
        "touch-targets": { "pass": true, "detail": "37 controls, 12 inline links excluded" },
        "input-font-size": { "pass": true, "detail": "3 fields, min 16px" },
        "direction-and-images": { "pass": true, "detail": "dir=rtl, 0 broken images" },
        "sticky-header-z-order": { "pass": true, "detail": "3/3 points inside header" }
      },
      "failures": [
        { "check": "no-horizontal-scroll", "selector": "div.overflow-x-auto", "detail": "right 412 > 375" }
      ]
    }
  }
}
```

- The five check keys are **exactly** the strings above, in that order, present even when
  passing.
- `generatedAt` is an ISO-8601 UTC string.
- Exit code `1` if any mode has `pass: false`; `0` if all four pass; `2` for harness errors
  (missing flags, no Playwright, navigation failure).

PNG artefacts, 375 CSS px wide, `fullPage: true`:

```
<out-dir>/fa-light.png
<out-dir>/fa-dark.png
<out-dir>/en-light.png
<out-dir>/en-dark.png
<out-dir>/contact-sheet.png
```

`contact-sheet.png` is built **inside Playwright with no extra deps**: read the four PNGs,
base64-encode them into `data:image/png;base64,…` URIs, `page.setContent()` a temporary HTML
page with a `2 x 2` CSS grid (each cell: the image scaled to a fixed column width, plus a
per-mode label `fa-light` / `fa-dark` / `en-light` / `en-dark`, white background, grey
border, label in a system font), then `page.screenshot({ fullPage: true })` into
`contact-sheet.png`. Do not shell out to ImageMagick or add `sharp`.

---

## 5. Sample route for the proof run

**Target `/auth` with `--mock-tma`.**

Rationale: `/auth` is the only route reachable without a session, requires no backend seed
data, and `TmaOnlyGate` + `AuthProvider` exercise the real Telegram bridge. It must be run
with `--mock-tma`, otherwise `TmaOnlyGate` renders `OpenInTelegramPage` and the audit would
measure the wrong screen (a "clean" result there would be meaningless).

**Expect pre-existing violations.** `/auth` is a legacy v0.2.5 page: it still uses
`shared/ui/*` primitives, physical direction utilities and small hit boxes. The step-3
deliverable is a **truthful** report, not a green one. Do not hide, filter, allow-list or
silently downgrade any failure; do not "fix" the page (`src/features`, `src/app` are out of
scope). Quote the real numbers back to `default`.

Runbook:

```bash
cd frontend
npm run dev -- --host 127.0.0.1 --port 5173      # in one shell (proxy :8080 may be down)
npm run ui:audit -- --base-url http://127.0.0.1:5173 --route /auth --mock-tma
cat /tmp/ui-audit/auth/report.json
```

With no backend on `:8080`, `/api/*` calls fail and the page shows its error state; that is
acceptable for this run and must be stated in the handoff. Navigate with
`waitUntil: 'networkidle'` plus the state waits in §4.3, and give the run a hard timeout
(60s/model) so a hung request cannot stall the audit.

---

## 6. Out of scope

- No PR, no branch operations — `devops` owns git/GitHub.
- No changes to `src/features/**` or `src/app/**` (no page edits, no audit-only branches in
  app code).
- No new entries in `package.json` `dependencies` / `devDependencies` (the single
  `ui:audit` script line is the only `package.json` change).
- No edits to `docs/ui-reference/DESIGN_SPEC.md` (already updated by `architect` in this
  change) and no edits to `docs/adr/*`.
- No changes to the legacy v0.2.5 `:root` block in `frontend/src/index.css` and no changes
  to the ADR-0004 contrast contract in `frontend/src/test/tokens.test.ts` — that file
  documents the **legacy** layer and must keep passing untouched.

---

## 7. Blast radius (verified against the working tree)

| Surface | Impact |
| :--- | :--- |
| `frontend/src/test/tokens-v2.test.ts` | **Will fail until updated.** Hardcodes the old hexes at L55/59/61/67, asserts `TOKENS` has exactly 20 rows (L79), and asserts the `:root`/`.dark` blocks contain exactly the §2 row set (L215) — the new token and new dark `--destructive` both trip it. `@theme` coverage (L155–L163) also demands `--color-destructive-soft-foreground`. |
| `frontend/src/test/tokens.test.ts` | Unaffected — parses the **legacy** `index.css`, not `tokens.css`. Must stay green untouched. |
| `frontend/src/components/ui/badge.tsx` | One class string. `tokens:check` is strict here: a hex literal would fail the gate. |
| `frontend/src/shared/ui/badge.tsx` (L14) | **Pre-existing collision, not fixed here:** `border-destructive/30 bg-destructive/15 text-destructive` measures **3.81:1** light (on `#fadede`) and **3.22:1** dark (on `#371c1f`) for text. With the new token it would be 5.10 / 8.21. Flag for a later step; do not change it in step 3. |
| `frontend/src/shared/ui/status-badge.tsx`, `payment-badge.tsx` | Consume the `destructive` variant through `shared/ui/badge.tsx`; same follow-up as above. |
| Bundle gates | No JS change. The CSS ceiling moved 8.5 → 9.5 kB in DESIGN_SPEC §7 for the migration window only; no build-time size gate exists in `frontend/scripts` or `.github`, so nothing breaks — the revert to 8.5 kB is a bookkeeping obligation, tracked below. |
| Token gate (`npm run tokens:check`) | Must stay exit `0`; `scripts/*.mjs` is outside its scan scope, so the new harness cannot trip it. |

---

## 8. Definition of done

| # | Criterion | Verified by |
| ---: | :--- | :--- |
| D1 | `tokens.css` `:root` and `.dark` match §2.1 exactly, including new `--destructive-soft-foreground` in both and the stale "derived token" comment gone | `npm test` (`tokens-v2.test.ts`) |
| D2 | `@theme inline` declares `--color-destructive-soft-foreground` and still no `--color-input` | `npm test` |
| D3 | `components/ui/badge.tsx` destructive variant uses `text-destructive-soft-foreground` | `npm test` + `npm run lint` |
| D4 | All 24 contrast rows in §3 asserted and pass (`Number(x.toFixed(2)) === expected`, `>= floor`; `>= 15` for foreground) | `npm test` |
| D5 | `npm run tokens:check` exits 0 | `frontend` |
| D6 | `npm run typecheck` and `npm run lint` clean | `frontend` |
| D7 | `npm run ui:audit -- --base-url … --route /auth --mock-tma` writes `report.json` with 4 modes x 5 checks + `failures[]`, 4 PNGs and `contact-sheet.png`; exit code matches the report | `frontend`, re-checked by `qasec` |
| D8 | `git diff package.json` shows only the `ui:audit` script line | `devops`/`qasec` |
| D9 | Report honesty: every `/auth` violation is present in `failures[]`; the handoff quotes the counts | `qasec` |

---

## 9. Open decisions & risks

| ID | Item | Notes |
| :--- | :--- | :--- |
| R1 | `--destructive`, `--muted-foreground` and the surface tokens keep `var(--tg-theme-*, …)` fallbacks | Inside a real Telegram WebView the resolved colour may differ from the measured pair, so the 4.83 / 3.20 guarantees hold only for the fallback literals. The DESIGN_SPEC §2 note ("`--destructive` is now identical in BOTH themes") is therefore true of the tokens, not of the rendered WebView. **Recommendation:** keep the fallbacks (removing them would decouple the panel from Telegram theming, a bigger §2 change) and treat the contrast contract as defined on fallbacks. If `qasec` wants a rendered-DOM guarantee, that is a separate ADR. |
| R2 | `--destructive-soft-foreground` is intentionally static | Deliberate: Telegram has no "destructive soft tint" param, and a tg-sourced value would re-open the collision this token closes. The existing test convention (`tg` optional per row) already supports static rows. |
| R3 | `shared/ui/badge.tsx` still uses `text-destructive` on `bg-destructive/15` (3.81 / 3.22) | Known, out of scope for step 3, listed in §7. Resolve in the step that migrates `shared/ui` → `components/ui`. |
| R4 | `/auth` audit will be red | Expected; see §5. The proof is a correct report, not a clean page. |
| Q1 | Should `ui:audit` later grow contrast/typography assertions (DESIGN_SPEC §2/§3) instead of the five structural checks? | Deferred. The §3 numbers are already enforced statically in `tokens-v2.test.ts`, which is deterministic and cheap; duplicating them in a browser gate would add flake for no coverage. |

---

## 10. Traceability

| Requirement | Design location | Implementation target | Test / gate |
| :--- | :--- | :--- | :--- |
| FR-1 muted-foreground light `#59606E` | DESIGN_SPEC §2 row 6; §2.1 | `tokens.css` `:root`; `tokens-v2.test.ts` L55 | contrast rows 1–3; `tokens:check` |
| FR-2 primary-soft-foreground light `#1558B0` | §2 row 9; §2.1 | `tokens.css` `:root`; `tokens-v2.test.ts` L59 | contrast rows 7–8 |
| FR-3 input `#7E8694` / `#6B6D78` | §2 row 10; §2.1 | `tokens.css` both blocks; test L61 | contrast rows 12–15 (non-text 3.0) |
| FR-4 destructive identical `#DC2626` | §2 row 13; §2.1 | `tokens.css` both blocks; test L67 | contrast rows 16–20; row 11 |
| FR-5 `--destructive-foreground` explicit row | §2 row 14; §2.1 | DESIGN_SPEC (done); `tokens.css` keeps value | row 11 |
| FR-6 new `--destructive-soft-foreground` + `@theme` mapping | §2 row 16; §2.3 | `tokens.css` both blocks + `@theme inline`; test rows + count 21 | contrast rows 9–10 |
| FR-7 badge destructive variant | §2.3 | `components/ui/badge.tsx` L12 | `npm test`, `npm run lint` |
| FR-8 CSS ceiling 9.5 kB, revert to 8.5 kB later | DESIGN_SPEC §7 | docs only (done) | review at UI-rebuild end |
| FR-9 audit harness CLI + report + PNGs | §4 | `frontend/scripts/ui-visual-audit.mjs`, `package.json` script | D7/D8, `qasec` |
| FR-10 measured contrast table | §3 | `tokens-v2.test.ts` contrast block | `npm test` |

**Debt registered:** CSS budget is temporarily 9.5 kB; it must be reverted to 8.5 kB when
the legacy v0.2.5 stylesheet is deleted at the end of the UI rebuild (DESIGN_SPEC §7 note,
FR-8).
