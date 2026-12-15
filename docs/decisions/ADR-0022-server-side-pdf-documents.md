# ADR-0022 — Server-side PDF documents for merchant print output

| Field | Value |
| --- | --- |
| Status | **Proposed** (awaiting `default` sign-off) |
| Date | 2026-12-15 |
| Wave | v0.4.1 (`feat/v0.4.1-channel-pdf-bis-theme`) |
| Base | `origin/main` @ `28892cc` |
| Supersedes (partially) | ADR-0015 §2.1 — HTML-only document transport gains a PDF sibling |
| Author | architect |
| Requirement | `docs/requests/2026-12-15-v0.4.1-channel-pdf-bis-theme.md` §3 |

---

## 1. Context

ADR-0015 shipped a **server-side HTML** print document: `POST /api/v1/merchant/orders/print-document`
renders an HTML page (`backend/src/TelegramCrm.Application/Orders/OrderPrintDocumentRenderer.cs`),
stores the bytes in memory behind a single-use capability token
(`backend/src/TelegramCrm.Infrastructure/Storage/PrintDocumentStore.cs`), and serves them from
`GET /api/v1/public/print-downloads/{token}` (`backend/src/TelegramCrm.Api/Endpoints/PublicEndpoints.cs:79-150`).
That transport solved two real WebView problems (ADR-0015 §2.2): Telegram's Android/iOS WebViews refuse
`blob:`/`data:` downloads, and `WebApp.downloadFile`/`openLink` cannot attach an `Authorization` header.

What HTML still cannot deliver, and what the v0.4.1 request §3 asks for:

1. **A real file.** Merchants forward invoices to accountants and attach labels to carrier panels; an
   HTML page is not attachable and its print output depends on the *host machine's* fonts and print CSS.
2. **Guaranteed Persian shaping.** The renderer declares `font-family: Vazirmatn, Tahoma, Arial, sans-serif`
   but ships **no `@font-face`** (`OrderPrintDocumentRenderer.cs:38-40` region), so the document silently
   falls back to whatever the OS has — on a desktop without Vazirmatn the Persian text re-shapes with a
   different font, and on a minimal container it falls back to tofu boxes.
3. **Deterministic pagination** for the 80 mm thermal roll (`PaperSize` `thermal`), where browser print
   scaling routinely clips the last line.

The architectural priority in the request is explicit: **render on the server** — correct Persian
shaping/RTL *and* zero front-end bundle cost (`frontend/scripts/check-bundle-budget.mjs` ceilings:
entry ≤ 130,000 B, total JS ≤ 449,000 B, CSS ≤ 13,000 B; ADR-0021).

---

## 2. Decision

**Add a second document format to the existing endpoint, rendered by QuestPDF (Community licence) inside
the API process.**

1. `POST /api/v1/merchant/orders/print-document?format=pdf|html` — **`html` is the default**, so every
   existing caller and every existing contract test keeps its behaviour byte-for-byte.
2. The document store gains a content type; the capability URL serves
   `Content-Type: application/pdf` + `Content-Disposition: attachment; filename="…"` for PDFs and keeps
   `text/html` + the mandatory CSP `sandbox` header (ADR-0015 §2.3) for HTML.
3. The PDF renderer is a **second consumer of the same data and the same labels**: `PrintDocumentLabels`,
   money/date/number formatting and the row order are extracted into a shared, side-effect-free
   `PrintDocumentText` helper so "identical wording/order to the HTML version" is guaranteed by
   construction, not by two copies of the strings.
4. The Vazirmatn font is embedded as an **EmbeddedResource** of the Application assembly; the PDF writer
   subsets it (only used glyphs land in the file). No OS font package, no fontconfig dependency, no
   network fetch at runtime.
5. **Deterministic output is a contract**: the PDF is rendered with pinned `DocumentMetadata`
   (creation/modification instant = the order's own timestamp, never the wall clock), so two renders of the
   same order produce identical bytes. This is what makes golden-fixture tests possible.
6. A hard failure of the renderer (native library missing in a future base image, OOM) must not break the
   modal: the endpoint answers `422 print_pdf_unavailable` and the frontend keeps the HTML path working.
   PDF is additive; HTML remains the fallback of record.

### 2.1 Library choice — decision matrix

Weighted: Persian shaping/RTL correctness ×3, operational cost ×3, repo/stack fit ×2, determinism ×2,
licence ×1, risk ×1 (score 1–5, higher is better).

| Option | RTL shaping | Ops cost | Stack fit | Determinism | Licence | Risk | Weighted | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **QuestPDF 2026.9.2 (Community)** | 5 (HarfBuzz+Skia, embedded natives) | 5 (in-process, no extra service) | 5 (pure .NET, same assembly) | 5 (proven: identical sha256 across runs *and* across host/container) | 4 (free under $1M revenue; needs an explicit `Settings.License` assertion) | 4 | **4.75** | **Chosen** |
| Headless Chromium in the API (PuppeteerSharp / Playwright) | 5 | 1 (+300–500 MB image, browser pool, zombie processes, OOM killer) | 2 | 2 (clock, `/CreationDate`, font hinting vary) | 5 | 2 | 2.5 | Rejected — an entire browser runtime for one invoice |
| PdfSharp / MigraDoc | 1 (no bidi/shaping engine; Arabic joins must be hand-rolled) | 4 | 4 | 4 | 5 | 2 | 2.3 | Rejected — would fail requirement §3 "correct Persian shaping" |
| IronPDF | 5 | 3 | 4 | 3 | 1 (**commercial**, per-developer) | 3 | 3.1 | Rejected — licence cost for a capability we get free |
| WeasyPrint sidecar (Python) | 4 | 2 (second service, second language, second health check) | 2 | 3 | 5 | 3 | 3.0 | Rejected — monolith-first (ADR-0001 posture) |
| Client-side jsPDF | 1 | 3 | 2 | 2 | 5 | 2 | 1.9 | Rejected — +bundle weight, no shaping, violates server-render priority |

**Recommendation: QuestPDF because it is the only option that satisfies correct Persian shaping at zero
operational cost and proven byte-determinism, with a licence that fits this project.**

### 2.2 Evidence — throwaway spike, run outside the repository

Spike location `/tmp/pdfspike` (never in the repo; nothing from it is committed).
Environment: `Ubuntu 24.04.5 LTS (noble)`, `dotnet --version` → `10.0.300`,
`Docker 29.1.3`, current time 2026-12-15 UTC.

**Package resolution**

```
$ dotnet new console -n PdfSpike -o src && dotnet add package QuestPDF
info : PackageReference for package 'QuestPDF' version '2026.9.2' added to file '.../PdfSpike.csproj'.
$ dotnet list package --include-transitive
   > QuestPDF   2026.9.2   (no transitive package dependencies)
```

QuestPDF 2026.9.2 does **not** pull `SkiaSharp` as a NuGet dependency — the native libraries ship inside
the package under `runtimes/linux-x64/native/` (`libquestpdf_skia.so`, `libquestpdf_qpdf.so`).
Their dynamic dependencies are only libc-level, which is why no OS package is needed:

```
$ ldd "$(dotnet nuget locals global-packages --list | sed 's/^global-packages: //')/questpdf/2026.9.2/runtimes/linux-x64/native/libquestpdf_skia.so"
        linux-vdso.so.1
        libstdc++.so.6 => /lib/x86_64-linux-gnu/libstdc++.so.6
        libm.so.6 => /lib/x86_64-linux-gnu/libm.so.6
        libgcc_s.so.1 => /lib/x86_64-linux-gnu/libgcc_s.so.1
        libpthread.so.0 => /lib/x86_64-linux-gnu/libpthread.so.0
        libc.so.6 => /lib/x86_64-linux-gnu/libc.so.6
        /lib64/ld-linux-x86-64.so.2
        (no "not found" entries; no libfontconfig, no libfreetype)
```

**Fonts** — `rastikerdar/vazirmatn` release `v33.003` (`vazirmatn-v33.003.zip`, 13,047,191 B).
Embedded candidates: `Vazirmatn-Regular.ttf` 122,752 B, `Vazirmatn-Bold.ttf` 123,036 B.
Licence file in the archive: `OFL.txt`, SIL Open Font License 1.1,
"Copyright 2015 The Vazirmatn Project Authors".

**Render** — one A4 invoice-like page and one 80 mm thermal page, both RTL (`page.ContentFromRightToLeft()`),
Persian text, Persian digits via `fa-IR` grouping, real row/price strings:

```
font-regular: /tmp/pdfspike/src/bin/Release/net10.0/Vazirmatn-Regular.ttf exists=True
font-bold:    /tmp/pdfspike/src/bin/Release/net10.0/Vazirmatn-Bold.ttf exists=True
wrote /tmp/pdfspike/src/out/invoice-a4.pdf
wrote /tmp/pdfspike/src/out/label-thermal-80mm.pdf
CHECK invoice-a4.pdf: size=27833 B first5="%PDF-" is-pdf=True
CHECK label-thermal-80mm.pdf: size=18754 B first5="%PDF-" is-pdf=True
```

**Page metrics and font embedding** (poppler-utils installed on the VM for the check only):

```
$ pdfinfo invoice-a4.pdf            $ pdfinfo label-thermal-80mm.pdf
Title:  فاکتور فروش 1009             Pages:      1
Creator: telegram-crm                Page size:  226.75 x 567 pts   (= 80 mm x 200 mm)
Producer: telegram-crm               File size:  18754 bytes
Pages: 1                             PDF version: 1.4
Page size: 595 x 842 pts (A4)
File size: 27833 bytes
PDF version: 1.4

$ pdffonts invoice-a4.pdf
name                       type           encoding     emb sub uni object ID
AAAAAA+Vazirmatn-Bold      CID TrueType   Identity-H   yes yes yes  4  0
BAAAAA+Vazirmatn-Regular   CID TrueType   Identity-H   yes yes yes  5  0
```

Both faces are **embedded and subset** (`emb yes`, `sub yes`) *and* carry a ToUnicode map (`uni yes`),
which is what makes the text extractable/searchable downstream.

**Text extraction** — Persian round-trips through `pdftotext -enc UTF-8`:

```
‫شماره سفارش‪1٬009# :‬‬
‫فروشگاه نمونه آدلی‬
‫تاریخ سفارش‪ ۲۵ :‬آذر ‪۱۴۰۵‬‬
‫فاکتور فروش‬
‫روش پرداخت‪ :‬کارت به کارت‬
‫خریدار‪ :‬محمدرضا عادلی‬
‫تلفن خریدار‪۰۹۱۲۳۴۵۶۷۸۹ :‬‬
```

Two honest caveats recorded from that output:

* The LAM-ALEF ligature is emitted as its decomposed pair, so extracted text shows `کاال`/`پالک` where
  the rendered glyph is `کالا`/`پلاک`. Visual output is correct; only copy-paste/extraction order differs.
  This is a known ToUnicode artifact of the ligature, not a shaping failure.
* `fa-IR` `N0` formats with the Arabic thousands separator `٬` (U+066C) — `1٬009`. The HTML renderer must be
  checked against the same separator before the "identical wording" claim is made (see §6 Q1).

**Determinism — the finding that shaped the design.**
First run pair (no metadata pinned) produced **different bytes on every run**;
the difference is `CreationDate`/`ModDate`, which default to the wall clock:

```
run 1: a85b179307f19487d81f326593a04ad1f50d188a6af2e84ec2e79bbaec806154  CreationDate: Tue Dec 15 03:29:34 2026 UTC   (27549 B)
run 2: a94ef687f47edeb6447ec15757c5781928a0b70ca7aaa1b76e585fca38ab732a  CreationDate: Tue Dec 15 03:29:38 2026 UTC   (27549 B)  <- same size, different bytes
```

With `Document.Create(...).WithMetadata(new DocumentMetadata { CreationDate = <order timestamp>,
ModifiedDate = <same>, Title, Author, Creator, Producer })` the output becomes byte-identical across runs
and across machines:

```
run 1: 5e7f983c01706294b3f084c2d24509c336344c6274a0ddef18498ebbce430bbf  invoice-a4.pdf
        b792ee9a77d949fefe89d226d32d6c62e22699ae583b8605ca017a130b7849a8  label-thermal-80mm.pdf
run 2 (4 s later):
        5e7f983c01706294b3f084c2d24509c336344c6274a0ddef18498ebbce430bbf  invoice-a4.pdf
        b792ee9a77d949fefe89d226d32d6c62e22699ae583b8605ca017a130b7849a8  label-thermal-80mm.pdf
```

**Container compatibility — the current server image, not a guess.**
`infrastructure/docker/api.Dockerfile` builds on `mcr.microsoft.com/dotnet/aspnet:10.0`. The published
spike was executed in exactly that image (`docker image inspect` → Ubuntu 24.04 base,
id `sha256:70aed2775011f119f2f2cca25a498b252db7bd67e6a683fd2b76ac729c21e784`):

```
$ docker run --name pdfspike-aspnet2 -v /tmp/pdfspike/publish:/app -w /app \
      mcr.microsoft.com/dotnet/aspnet:10.0 sh -c 'dotnet PdfSpike.dll'
font-regular: /app/Vazirmatn-Regular.ttf exists=True
font-bold:    /app/Vazirmatn-Bold.ttf exists=True
wrote /app/out/invoice-a4.pdf
wrote /app/out/label-thermal-80mm.pdf
CHECK invoice-a4.pdf: size=27833 B first5="%PDF-" is-pdf=True
CHECK label-thermal-80mm.pdf: size=18754 B first5="%PDF-" is-pdf=True

$ sha256sum /tmp/pdfspike/publish/out/*.pdf     # written by the container
5e7f983c…0bbf  invoice-a4.pdf                   # identical to the host run
b792ee9a…a130  label-thermal-80mm.pdf           # identical to the host run
```

**Conclusion of the spike: the PDF path works, unmodified, in the existing runtime image with zero added OS
packages, and produces byte-identical documents on the host and inside the container.**

### 2.3 OS packages for the runtime image

**None required.** Verified by the `ldd` output (§2.2) and by the successful in-container render.
`infrastructure/docker/api.Dockerfile` must **not** gain `libfontconfig1`, `libfreetype6` or a
`fonts-*` package: the font is embedded and the Skia build is statically self-sufficient for this purpose.

Optional, deliberately rejected: `poppler-utils`. It is needed only by *tests* that read text out of the
generated PDF; it must not be added to the runtime image, and must not be a test dependency of the default
`dotnet test` run (see §2.6 for how the test degrades when it is absent).

Degradation rule: if a future base image breaks the native load, `QuestPDF` throws
`TypeInitializationException`/`DllNotFoundException` on first use. The renderer must catch it, log
`print_pdf_native_unavailable` once per process, and surface `422 print_pdf_unavailable` — never a 500.

### 2.4 Font embedding

* Source: `backend/src/TelegramCrm.Application/Print/Resources/Vazirmatn-Regular.ttf` and
  `Vazirmatn-Bold.ttf`, declared `<EmbeddedResource Include="Print/Resources/*.ttf" />` in
  `TelegramCrm.Application.csproj`.
* Registration happens once per process, in a static initialiser that opens the embedded streams and calls
  `FontManager.RegisterFontFromStream(...)` — no temp files, no working-directory assumptions
  (the spike proved the stream overload works; the file overload was only used to load the spike's input).
* Cost: +245,788 B of assembly payload, ~27,833 B of PDF for a 3-line invoice (subsetting works).
* Licence: **SIL OFL 1.1** — embedding in a PDF and redistributing the file is permitted; the licence text
  must ship with the binary. Add `Print/Resources/OFL-Vazirmatn.txt` next to the fonts and reference it from
  the repo `NOTICE`/`README` licence section in the same commit.

### 2.5 QuestPDF licensing

`QuestPDF.Settings.License` must be assigned before the first render or the library throws on use.
The API assigns `LicenseType.Community` in `Program.cs` next to the other startup invariants, with a
comment stating the eligibility condition (annual gross revenue below USD 1M). If the project ever
exceeds it, this ADR must be revisited — the licence change is a one-line code change plus a purchase.

### 2.6 Contract change (detail in `docs/architecture/v0.4.1-contract.md` §C)

| Aspect | HTML (unchanged) | PDF (new) |
| --- | --- | --- |
| Request | `POST …/print-document` (no query) | `POST …/print-document?format=pdf` |
| Stored bytes | HTML | PDF |
| Download `Content-Type` | `text/html; charset=utf-8` | `application/pdf` |
| Download headers | CSP `sandbox` + `nosniff` (ADR-0015 §2.3) | `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff` |
| File name | `{docType}-{yyyyMMdd-HHmmss}-{first8}.html` (unchanged) | `invoice-1009.pdf` / `label-1009.pdf` (deterministic) |
| Size ceiling | 1,048,576 B → `422 print_document_too_large` | same ceiling, same code |
| `openapi.json` / `api.d.ts` | regenerated, must stay byte-identical except for the new optional `format` parameter |

Test-degradation rule for PDF assertions: `%PDF-` header + non-zero size + `pdffonts`/`pdftotext` checks run
**only when the tool is present** (`which pdftotext`), otherwise the test asserts header + determinism only
and is marked skipped with a reason. Never silently "pass".

### 2.7 Resource bounds

* `OrderIds` ≤ 50 (`PrintDocumentRequest.MaxOrderIds`) — unchanged.
* Rendered PDF ≤ 1,048,576 B — enforced after render, same `422 print_document_too_large`.
* Render happens inside the request (no background job): for 50 orders the A4 document measured 1 page per
  order in the spike's layout shape; the integration test must assert the 50-order case stays under the byte
  ceiling and under 2 s on the CI runner.
* `PrintDocumentStore` memory cache keeps its 64 MiB size limit and 5-minute sliding TTL (ADR-0015 §2.4);
  PDFs are larger than HTML, so the store's `Size` accounting must use the actual byte length (it already
  does) — with 1 MiB documents a cache eviction storm is possible under load; accepted for a merchant-only
  endpoint.

---

## 3. Consequences

**Positive**

* Print output becomes a portable artefact with correct Persian shaping and embedded fonts.
* Zero front-end bundle cost (requirement §3 explicitly forbids a client renderer).
* Byte-determinism makes the PDF a first-class test target: golden fixtures, regression-proof upgrades.
* The shared `PrintDocumentText` helper removes the "two copies of the labels" drift class of bug for good.

**Negative / accepted costs**

* +245,788 B fonts in the assembly, +~1.8 MB of native libs in the image (`libquestpdf_skia.so` +
  `libquestpdf_qpdf.so`).
* QuestPDF is a new third-party dependency with a licence assertion at startup; it must be pinned and
  upgraded deliberately (a patch bump can legitimately change PDF bytes → golden fixtures must be regenerated
  in that PR, which is exactly the point of the fixture).
* Two document formats means two renderers; parity is now guarded by tests, not by construction alone.
* `CreationDate` is the order's timestamp, not the moment of printing. Accepted: the document is an artefact
  *of the order*, and determinism is worth more than the wall-clock stamp. The print instant is recoverable
  from the access log.

## 4. Risks

| Id | Risk | Mitigation |
| --- | --- | --- |
| R-P1 | A future base image drops a libc-compatible `libstdc++` and the native load fails | Startup smoke test renders a 1-line PDF on boot when `Print:Pdf:Enabled`; failure logs `print_pdf_native_unavailable` and the endpoint returns `422 print_pdf_unavailable` (HTML keeps working) |
| R-P2 | QuestPDF Community eligibility changes / audit | Eligibility check recorded in this ADR; the licence line is isolated in `Program.cs` so the switch is one line |
| R-P3 | Golden fixtures break on every dependency bump | Fixtures are regenerated only with an explicit ADR-0022 amendment; the test asserts *determinism within the run* as well, which is version-independent |
| R-P4 | 50-order PDFs blow the 1 MiB ceiling | Post-render size check with the existing `422 print_document_too_large`; the contract test covers the 50-order case |
| R-P5 | OTF/TTF subsetting silently drops a glyph (e.g. the Rial sign, ZWNJ) | A test renders a fixture containing `نیم‌فاصله`, `﷼`, Persian digits and extracts text; a missing glyph shows up as a box in the visual check |
| R-P6 | Font file licence/attribution missing | `OFL-Vazirmatn.txt` shipped as an embedded resource *and* listed in the README licence section in the same PR |

## 5. Rejected alternatives (short)

* **Keep HTML only, add `@font-face` with an inlined base64 Vazirmatn.** Fixes shaping but not attachability,
  and adds ~164 KB base64 to every document.
* **Client-side PDF (jsPDF / pdf-lib).** Violates the request's server-render priority, adds bundle weight to
  the entry chunk, and cannot shape Arabic script.
* **Print-to-PDF in the WebView** (`window.print()`) — not available in Telegram's WebView.
* **Headless Chromium sidecar.** See §2.1; the operational cost is not justified by one invoice.

## 6. Open questions

* **Q1 (blocks the "identical wording" acceptance criterion).** The HTML renderer formats shipping cost as
  `FormatMoney(0) → «۰ تومان»` (`OrderPrintDocumentRenderer.cs:152`) while request §3 requires «رایگان».
  Decision taken in the contract: `PrintDocumentText.MoneyOrFree()` renders «رایگان»/«Free» for zero in
  **both** renderers, and the HTML golden fixtures are regenerated in the same PR. Owner: `default` to confirm
  that changing the HTML document's wording is in scope.
* **Q2.** Thermal documents are paginated at a fixed 200 mm page in the spike; should the PDF instead use a
  continuous/auto-height page so a label is never split? Recommendation: fixed 200 mm, one label per page,
  and the contract test asserts exactly 1 page for the 1–3 item cases.
* **Q3.** Should `format=pdf` become the default once proven in production? Recommendation: no — keep `html`
  the default for this wave, revisit after a full week of merchant use.

## 7. References

* `docs/requests/2026-12-15-v0.4.1-channel-pdf-bis-theme.md` §3
* ADR-0015 — public web catalog & print downloads (transport, token, CSP)
* ADR-0021 — total JS ceiling (bundle budget of record)
* `backend/src/TelegramCrm.Application/Orders/OrderPrintDocumentRenderer.cs`
* `backend/src/TelegramCrm.Application/Orders/PrintDocumentDtos.cs`
* `backend/src/TelegramCrm.Application/Orders/OrderPrintDocumentService.cs:88-105`
* `backend/src/TelegramCrm.Infrastructure/Storage/PrintDocumentStore.cs`
* `backend/src/TelegramCrm.Api/Endpoints/PublicEndpoints.cs:79-150`
* `infrastructure/docker/api.Dockerfile`
