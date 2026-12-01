# Token gate — notes from `saleor/storefront`

Source inspected: `scripts/check-design-tokens.mjs` (67 lines, ~2.5 kB, zero dependencies).
Run there via `pnpm run lint:design-tokens`, wired into their "design-verification" gate.
Verdict: **lightweight enough to copy the approach almost verbatim.** No AST, no ESLint plugin,
no parser — a recursive file walk plus two regexes.

## How it works

1. `scanRoot = src/ui` — only component styling is policed.
2. `walk()` recurses, keeps **`.tsx` only**, and skips:
   - anything under `__fixtures__/`
   - `*.test.tsx`, `*.spec.tsx`, `*.stories.tsx`
3. For each remaining line:
   - if it contains the escape hatch string `design-tokens-allow`, the line is skipped;
   - if it matches a raw-colour pattern, it is recorded as
     `relative/path.tsx:LINE  <trimmed source line>`.
4. With ≥1 violation: prints every offending line, then `process.exit(1)`.
   With none: logs `✓ design-tokens: no raw color literals in src/ui`.

The two regexes:

```js
const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b/;
const COLOR_FN = /\b(?:rgb|rgba|hsl|hsla)\(/;
const ALLOW = "design-tokens-allow";
```

## Why it works (and why it is not noisy)

- **Line-level, not semantic.** It cannot tell `#fff` in a comment from `#fff` in a
  className — but the escape-hatch comment covers the rare false positive.
- **Deliberately scoped.** `.ts` files are excluded so colour *data* (catalog swatch hex,
  colour-name maps) is not flagged; only `.tsx` styling is.
- **Tokens are the only source.** In their `brand.css`, tokens are **bare `oklch` channels**
  (`L C H`), and `tailwind.config.cjs` wraps them as
  `oklch(var(--token) / <alpha-value>)`. Because the channel parts live in CSS, components can
  never hardcode a finished colour and still get opacity modifiers.
- **Cheap to run.** 11 MB repo, whole `src/ui` tree scanned per run, no incremental cache needed.

## Adaptation for `telegram-crm/frontend`

Keep the shape; tighten the patterns for this repo's DESIGN_SPEC §1, which also bans
`oklch()` and literal black/white utilities in TSX:

```js
const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b/;
const COLOR_FN = /\b(?:rgb|rgba|hsl|hsla|oklch)\(/;
const LITERAL = /\b(?:text-white|bg-black|text-black|bg-white)\b/; // §1
const ALLOW = "design-tokens-allow";

const scanRoot = join(repoRoot, "src"); // frontend/src
// keep: .tsx only; skip __fixtures__, *.test.*, *.spec.*, *.stories.*
```

Proposed house rules:

- **Scan `frontend/src`, not just `components/ui`.** The spec's "no hardcoded colors in
  components" applies to pages and feature folders too. Keep `src/styles/tokens.css` out of
  scope by extension (`.css` is already skipped).
- **Escape hatch stays a same-line comment**, e.g.
  `style={{ backgroundColor: swatch.hex }} /* design-tokens-allow: catalog data */`.
- **Exit code 1 on any hit**; make it a required CI job alongside build + tests, not a warning.
- **Optional second gate (separate script, warn-only at first):** flag directional
  `ml-|mr-|pl-|pr-|left-|right-|text-left|text-right|rounded-l-|rounded-r-` in `.tsx`,
  because §3 mandates logical properties. Keep it separate so a styling fix and an RTL fix
  are not conflated in one red build.
- **Do not fold this into ESLint.** The dependency-free script runs on plain Node and cannot
  drift with plugin versions; ESLint already carries the TS/React rules.

## Caveats observed

- The regex is word-boundary anchored, so `#12345` (5 digits) is not matched — fine, that is
  not a valid hex colour anyway.
- It scans raw file text, so a colour inside a long template literal spanning lines is caught
  on the line where the literal starts (good enough for class-based styling).
- It does **not** catch named CSS colours (`red`, `white`) or arbitrary Tailwind values
  (`bg-[#fff]` is caught by the hex regex; `bg-[oklch(...)]` by `COLOR_FN`). The literal
  black/white check above closes the most common remaining hole.
