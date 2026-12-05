# Request — Graphite-Petroleum palette (frontend-only, Fast-Track)

**Status:** approved for implementation (owner-directed, 2026‑12‑05)
**Base:** `main` @ `d666a8e` (post PR #34) — branch `feat/theme-graphite-petroleum`
**Scope:** palette swap only. No backend, no EF/migration, no route or component
structure change, no `AGENTS.md` edit, no merge, no deploy.

## 1. Palette (exact values → `frontend/src/styles/tokens.css`)

`--tg-theme-*` is not referenced anywhere. `tokens.css` is the only file allowed
to carry colour literals (the token gate only scans `.ts`/`.tsx`). Use
`rgba(r, g, b, a)` with the exact spacing shown for the alpha rows — the
`tokens-v2` test compares declaration strings verbatim.

| # | token | `:root` (light) | `.dark` |
|---|---|---|---|
| 1 | `--background` | `#F4F7F5` | `#0D1014` |
| 2 | `--foreground` | `#01161E` | `#F3F5F8` |
| 3 | `--card` | `#FFFFFF` | `#151A21` |
| 4 | `--card-foreground` | `#01161E` | `#F3F5F8` |
| 5 | `--popover` | `#FFFFFF` | `#1D242D` |
| 6 | `--popover-foreground` | `#01161E` | `#F3F5F8` |
| 7 | `--muted` | `#E7EFEA` | `#212A35` |
| 8 | `--muted-foreground` | `#41626E` | `#96A1AF` |
| 9 | `--border` | `#D4E0DC` | `#2A3441` |
| 10 | `--input` | `#66818D` | `#62717E` |
| 11 | `--ring` | `#124559` | `#4AC3DA` |
| 12 | `--primary` | `#124559` | `#19768A` |
| 13 | `--primary-foreground` | `#FFFFFF` | `#FFFFFF` |
| 14 | `--primary-text` | `#124559` | `#4AC3DA` |
| 15 | `--primary-soft` | `rgba(18, 69, 89, 0.11)` | `rgba(74, 195, 218, 0.14)` |
| 16 | `--primary-soft-foreground` | `#124559` | `#4AC3DA` |
| 17 | `--success-foreground` | `#15803D` | `#34D399` |
| 18 | `--success-soft` | `#DCFCE7` | `rgba(52, 211, 153, 0.14)` |
| 19 | `--warning-foreground` | `#B45309` | `#FBBF24` |
| 20 | `--warning-soft` | `#FEF3C7` | `rgba(251, 191, 36, 0.15)` |
| 21 | `--info-foreground` | `#124559` | `#60BBE0` |
| 22 | `--info-soft` | `#E0EDF2` | `rgba(96, 187, 224, 0.16)` |
| 23 | `--destructive` | `#B91C1C` | `#F87171` |
| 24 | `--destructive-foreground` | `#FFFFFF` | `#0D1014` |
| 25 | `--destructive-soft` | `#FEE2E2` | `rgba(248, 113, 113, 0.15)` |
| 26 | `--destructive-soft-foreground` | `#B91C1C` | `#F87171` |

`--radius` / `--radius-{xs,sm,md,lg,control,xl,2xl}` stay untouched.

## 2. Three deliberate derivations (why the table differs from the raw brief)

The owner's brief also requires *all* WCAG AA ratios to pass (text ≥ 4.5:1,
controls ≥ 3:1). Three raw values cannot satisfy both constraints; each is
resolved without changing a surface, a text colour, or a component.

**D‑1 `--input` — control boundary needs 3:1, the decorative border does not.**
`#D4E0DC` on `#FFFFFF` is 1.36:1 and `#2A3441` on `#151A21` is 1.39:1, so both
fail 1.4.11 as a field outline. `--border` keeps the brief's exact values (a
decorative separator is exempt); `--input` is derived inside the same petroleum
family and clears 3:1 everywhere a control is drawn:
light `#66818D` → card 4.13, background 3.83, muted 3.52;
dark `#62717E` → card 3.48, background 3.80, popover 3.12.

**D‑2 `--primary` is a fill; text moves to `--primary-text`.**
Dark `--primary` `#19768A` is 5.25:1 against `--primary-foreground` `#FFFFFF`
(the brief's 5.3:1) but only 3.33:1 as text on `#151A21`, so it can never be a
text colour in dark. `--primary` therefore keeps the brief's fill values
(`bg-primary`, solid badges, `border-primary`, ring offsets) and `--primary-text`
carries the brand accent wherever it renders *as text or icon* — links, order
codes, active tabs, KPI figures, price accents: light `#124559` (9.63 on
background), dark `#4AC3DA` (9.18 on background, 8.41 on card). Every
`text-primary` utility becomes `text-primary-text`; `text-primary-foreground`
and `text-primary-soft-foreground` are untouched.

**D‑3 dark solid-destructive foreground inverts.**
`#F87171` under `#FFFFFF` is 2.77:1, so a solid destructive button (filled with
`--destructive`) cannot keep a white label in dark. `--destructive-foreground`
becomes `#0D1014` in dark (6.89:1 on the fill, 5.80:1 at `hover:bg-destructive/90`)
and stays `#FFFFFF` in light (6.47:1 on `#B91C1C`). Text/tint uses of
`--destructive` (55 sites) keep the bright `#F87171` and pass on their tints
(5.09 on `bg-destructive/15`, 5.50 on `/10`).

## 3. Contrast contract (test values)

Helper: alpha rows are composited over the surface they sit on before measuring.

### Light (`:root`)

| pair | ratio | floor |
|---|---|---|
| foreground / background | 17.16 | 4.5 |
| foreground / card | 18.51 | 4.5 |
| foreground / muted | 15.80 | 4.5 |
| muted-foreground / background | 6.09 | 4.5 |
| muted-foreground / card | 6.57 | 4.5 |
| muted-foreground / muted | 5.61 | 4.5 |
| primary-text / background | 9.63 | 4.5 |
| primary-text / card | 10.39 | 4.5 |
| primary-text / muted | 8.87 | 4.5 |
| primary-foreground / primary | 10.39 | 4.5 |
| primary-soft-foreground on primary-soft over card (`#E5EBED`) | 8.63 | 4.5 |
| primary-soft-foreground on primary-soft over background (`#DBE3E4`) | 7.98 | 4.5 |
| success-foreground / success-soft | 4.57 | 4.5 |
| success-foreground / card | 5.02 | 4.5 |
| warning-foreground / warning-soft | 4.51 | 4.5 |
| warning-foreground / card | 5.02 | 4.5 |
| info-foreground / info-soft | 8.69 | 4.5 |
| destructive-soft-foreground / destructive-soft | 5.30 | 4.5 |
| destructive on destructive/10 over card (`#F8E8E8`) | 5.45 | 4.5– |
| destructive-foreground / destructive | 6.47 | 4.5 |
| input / card | 4.13 | 3.0 |
| input / background | 3.83 | 3.0 |
| input / muted | 3.52 | 3.0 |
| ring / background | 9.63 | 3.0 |

### Dark (`.dark`)

| pair | ratio | floor |
|---|---|---|
| foreground / background | 17.46 | 4.5 |
| foreground / card | 16.00 | 4.5 |
| foreground / popover | 14.32 | 4.5 |
| foreground / muted | 13.29 | 4.5 |
| muted-foreground / background | 7.28 | 4.5 |
| muted-foreground / card | 6.67 | 4.5 |
| muted-foreground / popover | 5.97 | 4.5 |
| muted-foreground / muted | 5.54 | 4.5 |
| primary-text / background | 9.18 | 4.5 |
| primary-text / card | 8.41 | 4.5 |
| primary-text / popover | 7.53 | 4.5 |
| primary-text / muted | 6.99 | 4.5 |
| primary-foreground / primary | 5.25 | 4.5 |
| primary-text on primary-soft over card (`#1C323B`) | 6.44 | 4.5 |
| primary-text on primary-soft over background | 7.25 | 4.5 |
| success-foreground / success-soft over card (`#193432`) | 6.92 | 4.5 |
| success-foreground / card | 9.09 | 4.5 |
| warning-foreground / warning-soft over card (`#383321`) | 7.56 | 4.5 |
| warning-foreground / card | 10.47 | 4.5 |
| info-foreground / info-soft over card (`#213440`) | 5.94 | 4.5 |
| info-foreground / card | 8.06 | 4.5 |
| destructive-soft-foreground / destructive-soft over card (`#37272D`) | 5.09 | 4.5 |
| destructive / destructive/15 over card | 5.09 | 4.5 |
| destructive / card | 6.32 | 4.5 |
| destructive-foreground / destructive | 6.89 | 4.5 |
| input / card | 3.48 | 3.0 |
| input / background | 3.80 | 3.0 |
| input / popover | 3.12 | 3.0 |
| ring / background | 9.18 | 3.0 |
| ring / card | 8.41 | 3.0 |

## 4. File map

| file | change |
|---|---|
| `frontend/src/styles/tokens.css` | 26 rows as §1 + `--color-primary-text`/`--color-popover`/`--color-popover-foreground`/`--color-info-soft`/`--color-info-foreground` in `@theme inline`; header comment describes the palette + the fill/text split (no hex in the comment) |
| `frontend/src/**/*.tsx`, `*.ts` | `text-primary` → `text-primary-text` (every variant: `hover:`, `group-hover:`, `data-[state=active]:`, `focus:`, plain) — never `text-primary-foreground` / `text-primary-soft-foreground` |
| `frontend/src/shared/lib/telegram.ts` | chrome fallbacks: light header `#FFFFFF`, background `#F4F7F5`; dark header `#151A21`, background `#0D1014` (keep `design-tokens-allow`) |
| `frontend/src/test/theme-provider.test.tsx` | expected `setHeaderColor` / `setBackgroundColor` literals for both themes |
| `frontend/src/test/tokens-v2.test.ts` | TOKENS table → 26 rows, length assert 26, CONTRAST_CASES → §3 (with an alpha-compositing helper that reads the soft tokens from the parsed maps, so a wrong `rgba` fails), pins the split (`primary ≠ primary-text` in dark) |
| `frontend/scripts/ui-visual-audit.mjs` | `DS_V2_TOKENS`: light `#f4f7f5`/`#ffffff`/`#124559`/`#01161e`; dark `#0d1014`/`#151a21`/`#19768a`/`#f3f5f8` |
| `docs/ui-reference/DESIGN_SPEC.md` | §2 table → §1, §1 prose "brand blue" → petroleum teal, note the three derivations, refresh the contrast invariant block |
| `docs/requests/theme-graphite-petroleum.md` | this file |
| `STATUS.md` | orchestrator appends after the gates run |

## 5. Gates

1. `bash scripts/verify-local.sh frontend` — typecheck, lint, `tokens:check`
   (0 errors, 0 warnings), vitest, build, bundle budget. **Do not run
   `pnpm test` separately after `build`.**
2. Bundle ceilings must stay green: entry ≤ 128,000 B, total JS ≤ 307,200 B,
   CSS ≤ 8,704 B. Baseline on `main`: 113,040 / 292,875 / 8,493 (211 B CSS
   headroom — the four new rows are the only expected growth).
3. `bash ~/.hermes/scripts/run-audit-batch.sh` — 4-mode matrix (fa/en ×
   light/dark, `--mock-tma --hostile-tg-theme`) over `/s/noor-gallery`,
   `/s/noor-gallery/about`, `/merchant`, `/merchant/orders`,
   `/merchant/products`, `/merchant/settings`.
4. `qasec` review of `/tmp/review.diff` + `/tmp/review-gates.txt` must return
   APPROVE (0 BLOCKING, 0 MEDIUM).
5. `devops` commits, pushes, opens the PR against `main`. No merge, no deploy.
