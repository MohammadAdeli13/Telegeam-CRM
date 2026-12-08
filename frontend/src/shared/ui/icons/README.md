# Local coolicons

Add an icon in four steps:
1. Resolve the source name with `npx -y @coolicons/cli show <name>`.
2. Paste the line/regular SVG `d` values, unchanged, into a `createIcon([...])` path-data array.
3. Add one kebab-case component file named for its existing PascalCase local export (keep call-site aliases).
4. Export it from `index.ts` and verify it is imported under `src` (remove unused icons).

The factory supplies the 24×24 viewBox, `fill="none"`, `stroke="currentColor"`, 24 px default size, 1.75 default stroke, and round caps/joins. Use only line/regular sources; never bake colors, CSS variables, transforms, or runtime URL references into glyphs. SVG props and refs pass through; decorative icons are hidden from assistive technology, while a `title` exposes a named image.

Keep directional glyphs neutral and preserve `rtl:rotate-180` at call sites. Do not add language-specific icon files or move the existing locale-selection logic as part of an icon swap.

## Provenance and license

Paths are vendored from `@coolicons/svg` v5.5.0, `line/regular` (https://coolicons.cool). The package layout is `line/regular/<name>.svg`, not `icons/line/regular/`. The mapping and usages are recorded in `docs/ui-reference/icon-migration.md`.

MIT License

Copyright (c) 2026 Kryston Schwarze

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
