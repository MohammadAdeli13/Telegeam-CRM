# ADR-0024 — Light-mode engine branch and the total-JS ceiling (459,309 B)

- **Status:** Accepted (frontend-only raise, one constant)
- **Date:** 2026-12-17
- **Wave:** `ui-light-mode-and-z-harmony` (Phase 2 — typography / spacing / radius / header alignment)
- **Owner rule applied:** §7 of `docs/requests/ui-light-mode-and-z-harmony.md` — raise **only**
  `TOTAL_JS_MAX` to `Math.min(460_000, measured + ≤1_000)`, exactly once, after the final measured build.
- **Constants that did NOT move:** `ENTRY_MAX` `130,000 B`, `CSS_MAX` `13,000 B`.

## Context

Phase 1 of this wave replaced the inherited-palette shortcut in
`frontend/src/lib/telegram-theme-engine.ts`: every light path (`green-day`, `white-blue`, and the
manual-light-on-`green-amoled` override) now derives its own surface trio at runtime instead of
inheriting the client's `themeParams` verbatim —

- `--background` ≈ `#EDF5EE` / `#F3F3F3` (L 0.895),
- `--card` / `--popover` `#FFFFFF`,
- `--border` at 1.214:1 on the card, `--foreground` 16–21:1, `--muted-foreground` ≈5:1,
- accents `#228726` / `#0E7BB3` / `#498421` at `s = 0.60`.

That derivation is what makes the light surfaces WCAG-clean and separated (`--card` vs
`--background` ≥ 1.06) on three different client palettes. It is also the byte that pushed the tree
past the v0.7.0 ceiling.

## Measured before / after

All numbers are `gzip -9` totals from `frontend/scripts/check-bundle-budget.mjs` (single source of
truth) over the same 76 emitted files.

| Tree | Entry JS | Total JS | CSS |
| :--- | ---: | ---: | ---: |
| `main@65f8339` (v0.7.0 PR-2 baseline) | 127,590 B | 457,904 B | 10,962 B |
| Phase 1 final (engine branch in, 458,000 B ceiling) | 127,954 B | **458,354 B** (+354 over) | 10,962 B |
| Phase 2 final (typography / radius / geometry sweep) | 127,957 B | **458,309 B** (+309 over) | 10,949 B |
| New ceiling | 130,000 B (unchanged) | **459,309 B** | 13,000 B (unchanged) |

Cap = `Math.min(460_000, 458_309 + 1_000)` = **459,309 B** → 1,000 B headroom under the owner rule,
1,691 B under the hard 460,000 B wall.

Phase 2 itself is ≈net-neutral on JS (+3 B entry, −45 B total) and slightly cheaper on CSS
(−13 B): the two `text-[11px]` call sites in `CurrencyChangeWizard` became the existing `text-xs`
role (one fewer arbitrary utility), the settings summary/dirty chips moved to `rounded-full`
(`rounded-badge` + `border` + `bg-muted` dropped, `bg-*-soft` added), and the out-of-stock CTA gained
`whitespace-nowrap px-2 text-caption` — all classes that already exist in the built CSS.

## Why the light-mode branch cannot be compressed further

1. **The branch is already codified, not enumerated.** The engine computes the light trio from one
   tint + one accent seed with shared helpers; there is no per-profile literal table to prune. The
   remaining bytes are the HSL/relative-luminance math plus the `o`/`s` clamps that satisfy §2.1–§2.7.
2. **It is eager by necessity.** `ThemeProvider` must resolve tokens before first paint and before
   `localStorage` is touched (the invariant that it must NOT write on automatic mount). Lazy-loading
   the engine would produce a flash of unthemed chrome and push the derived canvas into a second
   frame — a CLS/LCP regression on the exact screens this wave exists to fix.
3. **No chunk can be reshuffled to hide the bytes.** The overrun lives in the entry-adjacent theme
   module; moving unrelated leaves into new lazy chunks would only relabel bytes and would break the
   "no lazy-chunk shuffling" clause (§7) — the total is a sum over every emitted `.js`, so a shuffle
   cannot make it smaller.
4. **A CSS-side substitute costs more.** Re-declaring the three light palettes as static CSS blocks
   measured larger than the runtime derivation and would re-introduce the fallback-precedence bug
   Phase 1 removed (a `@media`-independent `.light` block cannot see the Telegram client palette).

## Decision

Raise `TOTAL_JS_MAX` from `458,000` → `459,309` B, once, in this diff, together with:

- `frontend/scripts/check-bundle-budget.mjs` (constant + history comment),
- `frontend/src/test/bundle-budget.test.ts` (both pinned expectations),
- `docs/ui-reference/DESIGN_SPEC.md` §7 (ceiling row + raise paragraph).

`ENTRY_MAX` (`130,000 B`) and `CSS_MAX` (`13,000 B`) are untouched: the entry still carries no new
page code (127,957 B, 2,043 B headroom) and CSS went **down** (10,949 B, 2,051 B headroom).

## Consequences

- The hard ceiling stays at 460,000 B; this raise is 1,691 B below it and leaves 1,000 B of room,
  so the next wave must reclaim before raising again.
- Any future light-mode surface work measures against 459,309 B, not 458,000 B.
- Rollback trigger: the next wave over 459,309 B reclaims bytes before raising; the entry ceiling
  never moves.
