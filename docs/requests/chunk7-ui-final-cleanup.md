# Chunk 7 — final backlog pass: migration close-out (D-C5-5, L-2, L-3, L-4, D-C5-6)

Status: **ratified at Gate 1 by `default`, 2026-12-03** (direct Gate-1 mode — no `architect` CLI run, per the
`telegram-miniapp-ui` skill's *Execution & Gate Efficiency* rule). Binding for `frontend`, `qasec`, `devops`.
Branch: `chore/ui-final-cleanup-and-diagram`, cut from `main` @ `8d19d38` (merge of PR #24, commit `be7c97b`).
Source of scope: owner instruction 2026-12-03 + the deferred/known items recorded in `STATUS.md` and
`docs/decisions/adr-chunk5-merchant-products-settings.md` §D-C5-5/§D-C5-6.

## 1. Scope lock

| ID | Files | Change (exact) |
| :--- | :--- | :--- |
| **D-C5-5** | `frontend/src/components/ui/{button,input,label,badge}.tsx`, `frontend/src/components/ui/index.ts`, `frontend/src/shared/ui/{button,input,label,badge}.tsx` | **Delete the four duplicate primitive *implementations*.** Each `components/ui/*` file becomes a re-export shim onto the canonical `@/shared/ui/*` module (`export { Button, type ButtonProps } from '@/shared/ui/button';` …). The canonical shared primitives gain the API superset the auth/entry routes need: shared `Button` → `size: { lg: 'min-h-12 px-5 text-input font-normal' }`; shared `Badge` → `variant: { outline: 'border-border bg-card text-foreground' }`; shared `Label` → `export type LabelProps = LabelHTMLAttributes<HTMLLabelElement>`. **Measured spike: −526 B entry / −1,531 B total JS / −46 B CSS.** |
| **D-C5-5 (not deletable — recorded)** | `frontend/src/components/ui/card.tsx` | **Keep.** `components/ui/card` is a flush surface (`Card` no padding, `CardHeader p-4`) while `shared/ui/card` puts `p-4` on `Card` and `mb-3` on `CardHeader`; swapping either import path changes the `/auth`, `/onboarding` and `/open-in-telegram` layout. Merging it is a visual change for **0 B of `total JS`** (spike measured the pair at ≤40 B, inside build-to-build noise, i.e. below the gate's resolution). It stays and is reported as the one remaining duplicate. |
| **L-2** | 13 `.tsx` files (31 occurrences: 19 `rounded-xl` + 10 `rounded-2xl` + 2 directional `rounded-t-2xl`): `storefront/{StorefrontOrderDetailPage,StorefrontProductDetailPage,StorefrontLayout,StorefrontCartPage,StorefrontCatalogPage,ProductCardV2}.tsx`, `merchant/{MerchantCustomersPage,MerchantLayout,MerchantOrdersPage}.tsx`, `shared/ui/{skeleton,segmented-control,dialog,bottom-sheet}.tsx` | Replace all 19 `rounded-xl` with `rounded-control` (0.75 rem) and all 10 `rounded-2xl` with `rounded-card` (1 rem), plus the 2 directional `rounded-t-2xl` → `rounded-t-card`. `DESIGN_SPEC.md` §4: the two class families resolve to the **same pixel values**, so this is a rename with **zero pixel drift**. Guard test required (see §4). **Also doc-consistency (owner of `docs/**` = `default`, 30 further renames, zero code impact):** `DESIGN_SPEC.md` §4 radius table + §6 pattern samples (and the four `docs/ui-reference/templates/*.ref.tsx` snippets) must name the role tokens, so the next agent cannot copy a class the new guard test forbids; the `--radius-badge` parenthetical is corrected to `rounded-badge` (the `--radius-lg` bridge was already deleted in PR #24). |
| **L-3** | `frontend/src/locales/{en,fa}.json`, `frontend/src/features/auth/OnboardingPage.tsx`, `frontend/src/features/merchant/MerchantProductsPage.tsx`, affected tests | **One `slug_taken` string.** `errors.slug_taken` (`"That address is already in use."` / `"این نشانی قبلاً استفاده شده است."`) is the single canonical text. Delete `onboarding.slugTaken` and `merchant.catalog.slugTaken` from **both** locales (i18n parity), and route `OnboardingPage.tsx:103` and `MerchantProductsPage.tsx:943` through `t('errors.slug_taken')`. |
| **L-4** | `frontend/src/shared/lib/ThemeProvider.tsx`, `frontend/src/test/theme-provider.test.tsx` | **Persist the manual override across app close/reopen.** Theme + manual flag move from `sessionStorage` to `localStorage` (`telegram-crm:theme`, `telegram-crm:theme-manual`), every read/write inside `try { } catch { }` (storage can throw in the WebView). Initial state: a valid stored theme **with** the manual flag wins (`manualOverride = true`); otherwise `Telegram.WebApp.colorScheme` (`preferred`) is the initial default and `manualOverride = false`. A `theme_changed` event must never outvote a persisted manual choice. Regression test required (see §4). **Owner-ratified exception** to the skill's "do not change the `localStorage` write policy" rule: no other key may be added or removed. |
| **D-C5-6** | `docs/decisions/diagrams/chunk7-migration-closeout.drawio` | draw.io close-out diagram of the full migration. **Written by `default`, not `frontend`** (doc work, 0 bundle bytes). |

**Out of scope (explicit):** no backend change; no `contracts/openapi.json` / `src/types/api.d.ts` churn; no new
dependency, no new Radix primitive; no `design-tokens-allow`; no bundle-ceiling change; no `DESIGN_SPEC.md` §7 /
`EXECUTION_PLAN.md` re-write; `TmaOnlyGate`, `EntryRedirect`, `== null` rules and API contracts untouched;
specialists do **not** edit `STATUS.md`, `TASKS.md` or `docs/**` (the `default` orchestrator writes the ledger from
its own gate run).

## 2. Baseline and byte budget (measured on `main` @ `8d19d38`, not projected)

`pnpm --dir frontend build && pnpm --dir frontend bundle:check` (gzip -9):

| Bundle | Baseline | Ceiling (unchanged) | Headroom |
| :--- | ---: | ---: | ---: |
| entry JS | 124,422 B | 128,000 B | 3,578 B |
| total JS | 291,654 B | **291,840 B** | **186 B** |
| CSS | 8,575 B | 8,704 B | 129 B |

**Gate-1 spike on the real tree, then reverted byte-exact** (`git status --short` empty, baseline rebuilt identical):

| Variant | entry | total JS | CSS | Δ total vs baseline |
| :--- | ---: | ---: | ---: | ---: |
| baseline | 124,422 | 291,654 | 8,575 | — |
| A: 4 primitives deleted, no API superset | *build FAIL* (typecheck: `lg`, `outline`, `LabelProps` missing — proves the duplicates are not interchangeable) | | | |
| A2: A + `lg` / `outline` / `LabelProps` added to the canonical primitives | 123,896 | 290,123 | 8,529 | **−1,531 B** |
| B: A2 + full L-2 radius sweep | 123,881 | 290,062 | 8,513 | **−1,592 B** |

L-2's own contribution is **−61 B JS / −16 B CSS** (a longer but more repeated token is byte-negative, as the skill
predicts). D-C5-5 is the only real space-maker: it raises `total JS` headroom from 186 B to ≈1,778 B, which is what
pays for L-4's storage logic. **Stop line:** if the wave lands `total JS` > 291,840 B, stop and report — never raise
the ceiling.

## 3. Declared visual deltas (must be audited, not silently absorbed)

The four merged primitives are not byte-identical to the deleted ones. Each delta is bounded and listed here so the
reviewer can check it rather than discover it:

| Primitive | Delta | Mitigation in this chunk |
| :--- | :--- | :--- |
| `Button` | canonical base carries `font-medium` (500); deleted copy inherited weight 400 from `text-body` | the new `lg` size pins `font-normal`, so the three 48 px CTAs (`/auth`, `/onboarding`, `/open-in-telegram`) keep 400. **Every other auth/entry button moves 400 → 500** (`AuthPage` ghost/outline/secondary, `OpenInTelegramPage` ghost) because the deleted duplicate was imported **only** by that layer — that is DESIGN_SPEC §1's `font-medium` button weight, recorded here as an intended, audited-only-by-review delta (weight is not a geometry check) |
| `Button` | canonical base uses `transition-colors`; deleted copy used `transition-transform`; press feedback `active:scale-[0.98]` present in both | motion only, no geometry |
| `Badge` | canonical base is `border px-2.5`; deleted copy was `px-2` with no border | ≤2 px wider pill on `/auth` role badges; contrast improves (border on card) |
| `Input` | `min-h-11 + py-2` vs `h-11`: 16 px × 1.5 = 24 px + 16 px padding = 40 px, so the `min-h-11` floor is what resolves the box to 44 px (identical height, but `min-h-*` only floors it — both classes are pinned by `ui-foundation.test.tsx`) and canonical lacks the `type="text"` default | no rendered difference (an `<input>` without `type` is a text input); `ui-foundation.test.tsx` now asserts `min-h-11` + `py-2` and the absence of `h-11` |
| `Label` | native `<label>` vs Radix `Label` (both render `<label htmlFor>`); `peer-disabled:opacity-50` is dropped | no `peer`-disabled field exists on `/auth` / `/onboarding` (grep-verified); every auth field keeps its `htmlFor` |

## 4. Tests the wave must add/own

1. **L-2 guard** (`frontend/src/test/radius-roles.test.ts` or appended to `bundle-budget.test.ts`): source scan
   asserts **zero** `rounded-xl` / `rounded-2xl` / `rounded-*-2xl` occurrences under `src/` (exclude `docs`), and the
   built stylesheet (`dist/assets/*.css`) contains **no** `.rounded-xl{` / `.rounded-2xl{` utility while
   `.rounded-control{border-radius:.75rem}` and `.rounded-card{border-radius:1rem}` are both present. Positive
   assertions, no negative lookahead.
2. **L-4 regression** (`theme-provider.test.tsx`): (a) `localStorage` `telegram-crm:theme=dark` +
   `telegram-crm:theme-manual=1`, `colorScheme=light` → renders dark, `manualOverride` true; (b) a later
   `theme_changed(light)` event leaves it dark; (c) **no** manual flag → `colorScheme` wins and a `theme_changed`
   event is honoured; (d) `localStorage.getItem`/`setItem` throwing does not break mount (try/catch).
3. **L-3 parity**: both locales carry exactly one slug-taken key (`errors.slug_taken`) and the existing i18n parity
   test stays green.
4. D-C5-5: `src/test/ui-foundation.test.tsx` must stay green unchanged (it asserts the `Card` class contract and
   exercises `Button size="lg"`).

## 5. Gates (order is binding)

- **Wave gate (specialist):** `pnpm --dir frontend typecheck`, `pnpm --dir frontend lint`, targeted
  `pnpm --dir frontend test <changed test files>` — *no* full suite, *no* audit, so the session survives.
- **Gate 4 (orchestrator, one chained command on the final tree):**
  `pnpm --dir frontend typecheck && pnpm --dir frontend lint && pnpm --dir frontend tokens:check && pnpm --dir frontend test -- --reporter=dot && pnpm --dir frontend build && pnpm --dir frontend bundle:check`
- **Audit matrix (built app, `preview` on 127.0.0.1:4173):** every affected route, 4 modes (fa/en × light/dark),
  baseline **and** `--hostile-tg-theme`:
  `/auth` (`shell-auth-anon`), `/onboarding` (`shell-onboarding`, `onboarding-advanced`),
  `/s/noor-gallery` (`storefront-catalog`), `/s/noor-gallery/cart` (`storefront-cart`),
  `/merchant/orders` (`merchant-orders`), `/merchant/products` (`merchant-products`).
  Require `precondition.detail` `visible ≥ min`, `unmatchedApi: []`, `themeCheck` resolving the DESIGN_SPEC literals.
  **What the hostile pass does and does not prove:** the harness seeds `telegram-crm:theme` + `telegram-crm:theme-manual`
  into `localStorage` (the provider now reads there, so a `sessionStorage` seed would leave every mode on the fallback
  scheme), which means all 56 mode runs start in **manual** mode and the `theme_changed` subscription is not exercised
  in the browser. The hostile matrix therefore proves **token precedence** (a re-introduced `--tg-theme-*` binding or an
  inline hostile seed cannot move the resolved palette); the **event-vs-manual precedence** is proven by the unit tests
  in §4.2, not by the audit. Record it that way — do not claim the matrix covers L-4's subscription path.
- **`qasec` (non-redundant):** diff review, a11y/security, the §3 delta table, visual contact-sheet verdict. It does
  **not** re-run typecheck/lint/test/build.
- **Gate 5:** `STATUS.md` entry written by `default` **before** the first commit (so one commit carries it), then
  `devops` commits, pushes and opens the PR with the approved gate report as the body.
