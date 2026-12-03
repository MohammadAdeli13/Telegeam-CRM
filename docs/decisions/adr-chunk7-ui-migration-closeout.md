# ADR — Chunk 7: closing the Design System v2 migration

- Status: accepted (Gate 1, 2026-12-03, `default`, direct-Gate-1 mode)
- Branch: `chore/ui-final-cleanup-and-diagram`, from `main` @ `8d19d38` (PR #24 merge, commit `be7c97b`)
- Contract: `docs/requests/chunk7-ui-final-cleanup.md`
- Supersedes: the deferred items `D-C5-5` and `D-C5-6` of `adr-chunk5-merchant-products-settings.md`, and the
  known items `L-2`, `L-3`, `L-4` recorded in the chunk-5 and post-chunk-5 `STATUS.md` entries.

## Context

Chunk 5 deleted the legacy v0.2.5 stylesheet, collapsed `STRICT_DIRS`, and moved every colour onto `tokens.css`.
The post-chunk-5 polish (PR #24) removed the last `--radius-lg` bridge and made the palette sovereign. What is
left is backlog: a duplicated primitive layer, the tail of the radius rename, three different wordings for one
error code, a theme override that does not survive a WebView restart, and the missing close-out diagram.

The hard constraint is the bundle ceiling, which did **not** move: entry ≤ 128,000 B, total JS ≤ 291,840 B,
CSS ≤ 8,704 B. On `main` @ `8d19d38` total JS sits at 291,654 B — **186 B of headroom**. L-4 adds storage logic,
so the pass must first *create* space; that is exactly what `D-C5-5` is for.

## Decisions

### D1 — `D-C5-5`: delete duplicate primitive *implementations*, not the public import paths

`frontend/src/components/ui/{button,input,label,badge}.tsx` and their `shared/ui` counterparts are two full
implementations of the same four primitives, both in the bundle. Merging by *deleting* one file would force a
49-site import rewrite with padding/variant drift. Instead the four `components/ui` files become one-line
re-exports of the canonical `shared/ui` modules, which Rollup inlines: the app keeps every existing import path,
the duplicate cva tables and class strings leave the bundle, and the auth/entry routes gain the two API members
they were the only users of (`size="lg"`, `variant="outline"`, `LabelProps`).

Spike (real tree, then reverted byte-exact):

| Step | entry | total JS | CSS |
| :--- | ---: | ---: | ---: |
| baseline `8d19d38` | 124,422 | 291,654 | 8,575 |
| shims without the API superset | — | — | — (`tsc` FAIL: `lg`, `outline`, `LabelProps` — proves the copies are not interchangeable) |
| shims + superset | 123,896 | 290,123 | 8,529 |
| + full radius sweep | 123,881 | 290,062 | 8,513 |

Delta: **−526 B entry, −1,531 B total JS, −46 B CSS** from D1 alone; `total JS` headroom 186 B → ~1,778 B.

### D2 — `components/ui/card.tsx` stays: it is not a duplicate, it is a different surface contract

`components/ui/card` is flush (`Card` no padding, `CardHeader p-4`); `shared/ui/card` pads the surface (`Card p-4`,
`CardHeader mb-3`). Pointing `/auth` or `/onboarding` at the shared card changes their layout, and pointing the
merchant/storefront pages at the flush card changes 7 more. The pair is worth ≤40 B of `total JS` (inside
build-to-build noise, below the gate's resolution), so it is reported as the **one remaining duplicate** with the
reason, instead of buying ~0 bytes with a visual change.

### D3 — `L-2`: radius rename is a rename, and it is guarded

`DESIGN_SPEC.md` §4 fixes `rounded-control` = 0.75 rem and `rounded-card` = 1 rem, exactly the values Tailwind's
`rounded-xl` / `rounded-2xl` resolve to under the v2 theme. So the 27 remaining occurrences are renamed with no
pixel expectation change, and the deletion of the last references also drops `.rounded-xl` / `.rounded-2xl` from the
emitted CSS. A guard test pins both facts (source scan + built stylesheet), so the old classes cannot come back
without a red test.

Measured contribution: −61 B JS, −16 B CSS. A longer token is byte-negative here because the rename deletes two
utilities outright; this is recorded so nobody "optimises" it back later.

### D4 — `L-3`: one wording per error code

`errors.slug_taken` is produced by the central problem-code map in `shared/api/client.ts`, so it is the canonical
key. `onboarding.slugTaken` and `merchant.catalog.slugTaken` duplicated the concept with different copy (the
merchant variant also carried a retry hint that the S-3 retry loop already communicates through the dialog's own
flow). Both are removed from `en.json` and `fa.json`; the two call sites render `t('errors.slug_taken')`.

### D5 — `L-4`: manual theme selection survives the WebView restart (owner-ratified storage change)

`ThemeProvider` kept the theme in `sessionStorage`, so closing the Mini App discarded the user's choice while the
Telegram `theme_changed` subscription immediately outvoted it after a reload. Theme and manual flag now live in
`localStorage` (`telegram-crm:theme`, `telegram-crm:theme-manual`), every access wrapped in `try/catch` because the
WebView can throw on storage. Precedence is explicit: persisted manual choice → `Telegram.WebApp.colorScheme` →
`dark`. No other key is written.

This is a deliberate, owner-ratified exception to the skill rule "do not change the `localStorage` write policy
during a UI refactor" — the rule exists to stop incidental storage churn, and this chunk changes storage policy
only for the one key pair named above.

### D6 — `D-C5-6`: the close-out diagram is documentation, not code

`docs/decisions/diagrams/chunk7-migration-closeout.drawio` carries the whole migration on one canvas (legacy layer →
token layer → gate layer → closed state, with the two recorded remnants). It is authored by `default` and ships with
zero bundle cost.

## Review fixes (qasec, non-redundant pass — APPROVE with no blocking finding)

| ID | Finding | Resolution in this chunk |
| :--- | :--- | :--- |
| M1 | `ui-foundation.test.tsx` no longer pinned the 44 px input box after `h-11` → `min-h-11` | assertion now pins `min-h-11` **and** `py-2` (24 px text + 16 px padding = 40 px, so the floor is what resolves 44 px) plus the absence of `h-11`; contract §3 records why |
| M2 | the `font-medium` delta was understated: non-`lg` auth/entry buttons also move 400 → 500 | contract §3 now states the full scope (it is DESIGN_SPEC §1's button weight) instead of claiming only `lg` is affected |
| M3 | the L-2 source scan could pass vacuously on an empty walk | positive floor added (`> 100` files scanned + a known file must be present) alongside the existing built-CSS assertions |
| M4 | the harness seeds `--theme-manual=1`, so the 56 browser runs never exercise the `theme_changed` path | contract §5 now says the matrix proves **token precedence only**; event-vs-manual precedence is proven by the unit tests |
| L3 | the contract's occurrence counts were off (27/12 vs the real 31/13) | corrected in §1 |

## Consequences
- The app has **one** implementation of Button, Badge, Input, Label. `src/components/ui/index.ts` remains a valid
  barrel; `components/ui/card.tsx` is the single documented duplicate.
- `total JS` gains ~1.6 kB of headroom, which L-4 spends; the ceilings in `DESIGN_SPEC.md` §7 are unchanged.
- Declared visual deltas (`font-medium`/`font-normal` on `lg` buttons, ≤2 px badge padding, motion property,
  native vs Radix label) are enumerated in the contract §3 and audited on `/auth`, `/onboarding`,
  `/open-in-telegram` in the 4-mode + hostile matrix.
- Residual backlog after this ADR: none of D-C5-1…D-C5-11 remains open except the deliberately kept
  `components/ui/card.tsx` duplicate (D2) and the 0-byte `--radius-lg` remnant already closed in PR #24.
