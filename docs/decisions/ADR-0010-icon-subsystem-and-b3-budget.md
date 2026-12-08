# ADR-0010 — Icons: vendored coolicons subsystem, no icon dependency; bundle policy for v0.3.0-b3

| Field | Value |
| --- | --- |
| Status | Accepted (owner-directed in the 2026-12-08 brief) |
| Date (UTC) | 2026-12-08 |
| Decision owner | Repository owner (brief relayed through `default`) |
| Branch | `feat/v0.3.0-b3-ux-and-icons`, cut from `main` @ `49696f8` (PR #43 merge) |
| Wave | v0.3.0-b3 — icon subsystem + eight UI/UX fixes |
| Supersedes | The `lucide-react` dependency and every import of it in `frontend/src` |
| Instruments | `frontend/src/shared/ui/icons/` (code + README), `docs/ui-reference/icon-migration.md`, `frontend/scripts/check-bundle-budget.mjs`, `frontend/src/test/bundle-budget.test.ts`, `docs/ui-reference/DESIGN_SPEC.md` §6 inventory note |
| Related | ADR-0004 (design system v2), ADR-0006 (300 kB ceiling history), ADR-0007 (per-surface cap regime), ADR-0009 (measurement + reserve method) |

## 1. Context

The application shipped icons exclusively through `lucide-react` 0.511.0: **38 import statements in
37 files**, **66 distinct identifiers**, and zero local SVG assets. That arrangement had three
problems the owner surfaced:

1. **Icon language drift.** Lucide's geometry does not match the product's icon language, and there
   was no single place to correct a glyph.
2. **No ownership.** A dependency update could silently change every icon in the product; the app
   could not pin or extend a glyph without forking the package.
3. **Opaque bundle contribution.** Vite needed an explicit `manualChunks` entry for Lucide, so the
   icon cost was tuned by vendor-chunk surgery rather than by shipping only used glyphs.

The owner also fixed the target set: **coolicons.cool** is the primary icon source (MIT, 1,918 icons,
24×24 grid, 2 px stroke, five styles × three corner radii). A brand mark absent from coolicons may be
extracted as a raw SVG from a static source; **no external URL may ever be imported at runtime**.

## 2. Decision

### 2.1 Vendored subsystem, not a package

`frontend/src/shared/ui/icons/` owns the icons as source code:

```
create-icon.tsx   typed forwardRef factory: viewBox 0 0 24 24, fill="none",
                  stroke="currentColor", strokeWidth 1.75 default, round caps/joins,
                  size 24 default, SVG props + ref passthrough, aria-hidden by default,
                  role="img" + <title> when a title is supplied.
<name>.tsx        one component per USED icon; exports the identifier the call sites already use.
index.ts          barrel: one export per icon + the IconComponent type.
README.md         four-step recipe to add a coolicons glyph (resolve the name with
                  `npx -y @coolicons/cli show <name>`, paste the line/regular path data,
                  add the file, export it) + format/naming/RTL rules + MIT attribution.
```

- **Source style is fixed:** coolicons `line` / `regular` only. Identical `viewBox`, `fill`, stroke
  width, caps and joins on every file; no baked colours, no CSS variables inside path data.
- **Only used icons exist.** The set is exactly the 65 glyphs reachable from `src/**`; a glyph that
  nothing imports is deleted, not parked.
- **Names stay stable at call sites.** The local export keeps the previous identifier
  (`AlertTriangle`, `CheckCircle2`, `Share2`, `Trash2`, …), so the diff changes import paths and
  provenance, not component names. `docs/ui-reference/icon-migration.md` carries the authoritative
  `lucide name → coolicons name → local export → usage` table.
- **`lucide-react` is removed** from `frontend/package.json` and the lockfile. No replacement icon
  package is added: `@coolicons/*` is a build-time source, never a runtime dependency.
- **RTL:** glyphs are direction-neutral. Mirroring stays a call-site decision (`rtl:rotate-180`),
  audited per directional usage in both `fa` and `en`; no duplicated per-direction components.
- **Adding an icon is a code change**, reviewed like any other: one file, one barrel line, one table
  row. That is the extension path the owner asked for.

### 2.2 Bundle policy

The ceilings and the instrument set are unchanged by this ADR:

```
ENTRY_MAX    = 128,000 B
TOTAL_JS_MAX = 329,000 B   (raised from 320,000 B in v0.3.0-b2 by ADR-0009's measured+reserve method)
CSS_MAX      =   9,728 B
```

Measured on this branch with `pnpm --dir frontend build` + `node frontend/scripts/check-bundle-budget.mjs`
(`gzip -9`):

| Artifact | Before (main @ 49696f8) | After icon phase | Delta | Ceiling |
| --- | ---: | ---: | ---: | ---: |
| Entry JS | 125,363 B | 125,367 B | +4 B | 128,000 B |
| Total JS | 325,883 B | 325,894 B | +11 B | 329,000 B |
| CSS | 9,052 B | 9,052 B | 0 B | 9,728 B |

**Final measurement after F1–F8 and the review round** (same command, same tree that ships):
entry `125,609 B` (+242 B vs the icon phase), total JS `327,091 B` (+1,197 B), CSS `9,026 B`
(−26 B) — headroom 2,391 B / 1,909 B / 702 B. No ceiling was changed.

Replacing the dependency is **byte-flat**: the vendored glyphs cost the same as the tree-shaken
Lucide icons they replace. The explicit Lucide `manualChunks` entry was re-pointed at the local
barrel inside the existing `i18n-ui` group, so no chunk is newly shared by the entry. The React JSX
runtime was pinned into `react-vendor` at the same time, so the path-data factory cannot pull the
runtime into a newly shared chunk.

**Rule for this wave:** the eight UX fixes (F1–F8) may spend up to the existing 3,106 B of total-JS
headroom. If the final tree exceeds **any** ceiling, the wave stops and reports the measurement;
raising a ceiling requires a new ADR using the ADR-0009 §2.10 method (measured final + an explicit
reserve, never a round number chosen to hide growth) and a simultaneous update of
`check-bundle-budget.mjs`, `bundle-budget.test.ts` and `DESIGN_SPEC.md` §7. A ceiling is never raised
inside an implementation turn, and a smaller final measurement never silently lowers one.

`ENTRY_MAX` is expected to stay flat: no icon, copy, or shared primitive may be imported eagerly by
`main.tsx` / `app/**` to pay for a lazy surface.

## 3. Consequences

- **Positive:** one source of truth and one extension recipe; predictable geometry; no vendor chunk
  surgery; `currentColor` everywhere means theme and button variants work without per-icon overrides;
  the dependency and its supply-chain surface are gone.
- **Cost:** the repo owns 65 small files. Upgrading coolicons is a manual, reviewable paste, not an
  `npm update`. That is deliberate: an icon should not change because a lockfile resolved differently.
- **Risk:** an upstream rename (`search-close` → something else) breaks the recipe for that glyph.
  Mitigation: the README pins the version and the manifest name, and `icon-migration.md` records the
  exact source name for every glyph, so a rename is a one-row correction.
- **Verification obligation:** every icon change is gated by typecheck, lint, token check, the full
  test suite (which now renders every exported icon), the bundle budget, and a four-mode visual audit
  (fa/en × light/dark) on at least the merchant dashboard, merchant products and storefront PDP.

## 4. What this ADR does not decide

- It does not change the design-token layer, spacing, radius or typography (ADR-0004 stands).
- It does not authorise a second icon style (`fill`, `duotone`, `bulk`). A future surface that wants a
  filled state adds the specific glyph and records the exception here or in a successor ADR.
- It does not permit any runtime fetch of an icon, sprite, or CDN URL.
