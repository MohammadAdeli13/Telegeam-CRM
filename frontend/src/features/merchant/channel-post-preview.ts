/**
 * Pre-send preview of the channel post — a deterministic HTML → block-model parser.
 *
 * v0.4.1 contract §A.8 (preview parity), v0.8.1 §A.2 stock line. The server
 * composer (`ChannelPostCaption.Compose`, §A.2) emits Telegram HTML with a fixed
 * grammar (corrected §A.2 layout — the header lines sit OUTSIDE every quote):
 *
 *   <b>{title}</b>
 *   [<b>{price heading}: {price}</b> | <b>{sold-out label}</b>]
 *   <b>{stock status}</b>
 *   [<s>{compare-at heading}: {compare-at}</s>]
 *   <blockquote><b>{variants heading}</b>• <b>{label}:</b> {value}…</blockquote>
 *   <blockquote><b>{specs heading}</b>• <b>{label}:</b> {value}…</blockquote>
 *   <blockquote expandable><b>{description heading}</b>{description}</blockquote>
 *   <a href="{deepLink}"><b>{cta}</b></a>
 *
 * The stock-status line is v0.8.1: the server always emits ONE bold line right
 * after the price (or sold-out) line and before the compare-at line — its own
 * text, «✅ موجود» / «❌ ناموجود» (`✅ In stock` / `❌ Out of stock`), owned by the
 * server labels, never composed here. Every heading and label is server copy too:
 * the fa variant quote heading is «گزینه‌ها», the fa specs heading «مشخصات».
 *
 * Blocks are separated by exactly one blank line and never contain one. The
 * preview therefore does **not** re-compose anything: it parses the HTML the
 * server will actually send and returns the same blocks Telegram renders, so the
 * merchant can never see a "markdown-ish" approximation of their own post.
 *
 * The parser is an allowlist tokenizer, not an HTML parser:
 *
 *  - tags: `b`, `strong`, `i`, `em`, `s`, `u`, `code`, `a`, `blockquote`
 *    (`expandable`) and `br`. Anything else — `<div>`, `<script>`, an unclosed
 *    attribute quote — is *text*: it lands in a run and React escapes it. There
 *    is no `dangerouslySetInnerHTML` anywhere in this path, by construction.
 *  - entities are decoded (`&amp;`, `&#39;`, `&#x27;`, …) so the merchant sees
 *    the character the server escaped, and only the text a reader would see.
 *  - an `<a href>` is kept only when `isAllowedLinkHref` accepts it
 *    (https on `t.me` / `telegram.me`). A `javascript:` or `data:` href loses its
 *    link and stays inert text, so the label is still readable.
 *
 * The model is immutable (`readonly` + `Object.freeze`) and presentation-free:
 * the renderer (`ChannelPostMessage`) owns the styling, this module owns the
 * structure. `captionText` is *not* touched — it is still the string
 * «کپی متن پست» / the share payload copy.
 */

/** A single styled span of a line. Only the flags the server's markup can set. */
export interface PreviewRun {
  readonly text: string;
  readonly bold?: true;
  readonly strike?: true;
  /** True when the run sat inside an `<a>`, even when the href was rejected. */
  readonly link?: true;
  /** Validated href; absent for plain text and for rejected links. */
  readonly href?: string;
}

/**
 * `bullet` is a `• ` line inside a quote, `text` is everything else (including a
 * rejected anchor's label, which keeps its `link` run flag but stays inert).
 */
export type PreviewLineKind = 'bullet' | 'text';

/** One visual line of a message. */
export interface PreviewLine {
  readonly kind: PreviewLineKind;
  readonly runs: readonly PreviewRun[];
}

/** A Telegram quote box: one per specs block, one per description block, one for the price. */
export interface PreviewQuote {
  /** The bold first line of the quote when it is a heading (`مشخصات`, `توضیحات`, …). */
  readonly heading: PreviewLine | null;
  /** Remaining lines in document order (`bullet` and `text`). */
  readonly body: readonly PreviewLine[];
  /** `<blockquote expandable>` — long text that Telegram collapses behind «show more». */
  readonly expandable: boolean;
}

/** One structural block of a message, in the order it appears. */
export type PreviewBlock =
  | { readonly kind: 'line'; readonly line: PreviewLine }
  | { readonly kind: 'quote'; readonly quote: PreviewQuote };

/** The CTA that sits outside every quote (§A.2 G7). */
export interface PreviewAnchor {
  readonly href: string;
  readonly label: string;
}

/** One message: the media caption, or the follow-up. Never both. */
export interface PreviewMessage {
  readonly blocks: readonly PreviewBlock[];
  readonly cta: PreviewAnchor | null;
}

export interface ChannelPostPreview {
  /** The caption that rides on the media. */
  readonly caption: PreviewMessage;
  /** The follow-up message, or `null` when everything fitted in the caption. */
  readonly followUp: PreviewMessage | null;
}

export interface ChannelPostPreviewInput {
  readonly captionHtml?: string | null;
  readonly captionText?: string | null;
  /** `ChannelPostDto.followUpHtml` once the backend exposes it (§A.8). */
  readonly followUpHtml?: string | null;
  /** `ChannelPostDto.followUpText`, the plain twin of the follow-up. */
  readonly followUpText?: string | null;
}

const MAX_TAG_LENGTH = 2048;

/**
 * The only markup the server's composer emits (§A.2): bold, strikethrough,
 * anchors, quote boxes and line breaks. Anything else in the string is text.
 */
const ALLOWED_TAGS = new Set(['b', 's', 'a', 'blockquote', 'br']);

const ALLOWED_LINK_HOSTS = new Set(['t.me', 'telegram.me']);

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  zwnj: '\u200C',
};

/**
 * The link allowlist (§A.8, §A.9): absolute `https` links on `t.me` or
 * `telegram.me` — the only two shapes the composer can emit, and the shape of
 * every `ChannelPostDto.deepLink`. `javascript:`, `data:`, `http:` and
 * protocol-relative URLs are rejected.
 */
export function isAllowedLinkHref(raw: string | null | undefined): raw is string {
  try {
    const url = new URL(raw ?? '');
    return url.protocol === 'https:' && ALLOWED_LINK_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Decodes the entities the composer escapes (`&amp;`, `&lt;`, `&gt;`, `&quot;`,
 * `&apos;`), the ZWNJ the Persian copy uses, and decimal/hex numeric references
 * (`&#39;`, `&#x1F1EE;`) so emoji flags and punctuation render as the character
 * the server produced. Invalid numeric references degrade to U+FFFD instead of
 * throwing or producing a lone surrogate; unknown named entities stay literal.
 */
function decodeEntities(text: string): string {
  return text.replace(
    /&(?:#([0-9]+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos|zwnj));/gi,
    (raw: string, decimal: string | undefined, hexadecimal: string | undefined, named: string | undefined) => {
      if (decimal !== undefined || hexadecimal !== undefined) {
        const value = Number.parseInt(decimal ?? hexadecimal ?? '', decimal !== undefined ? 10 : 16);
        if (!Number.isFinite(value) || value <= 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) {
          return '\uFFFD';
        }
        return String.fromCodePoint(value);
      }
      return NAMED_ENTITIES[(named ?? '').toLowerCase()] ?? raw;
    },
  );
}

interface RawTag {
  readonly name: string;
  /** Index just past the closing `>`. */
  readonly end: number;
  readonly closing: boolean;
  readonly attributes: string;
}

/**
 * Recognises one allowlisted tag and measures it. `null` means the `<` opens
 * nothing we render, so it is ordinary text (never markup we would trust).
 */
function readTag(html: string, index: number): RawTag | null {
  const close = html.indexOf('>', index + 1);
  if (close < 0 || close - index > MAX_TAG_LENGTH) {
    return null;
  }
  const match = /^(\/?)\s*([a-zA-Z][a-zA-Z0-9]*)([\s\S]*)$/.exec(html.slice(index + 1, close));
  if (!match) {
    return null;
  }
  const [, slash = '', rawName = '', attributes = ''] = match;
  const name = rawName.toLowerCase();
  if (!ALLOWED_TAGS.has(name)) {
    return null;
  }
  // `<br>` is a text break; a stray `/` inside `<b />` is harmless.
  return { name, end: close + 1, closing: slash === '/', attributes };
}

/** The only href the composer writes: `<a href="https://t.me/…">`, double-quoted. */
function hrefOf(attributes: string): string | null {
  const match = /href\s*=\s*"([^"]*)"/i.exec(attributes);
  return match?.[1] !== undefined ? decodeEntities(match[1]) : null;
}

function freezeLine(kind: PreviewLineKind, runs: readonly PreviewRun[]): PreviewLine {
  return Object.freeze({ kind, runs: Object.freeze([...runs]) });
}

function freezeBlock(block: PreviewBlock): PreviewBlock {
  return Object.freeze(block);
}

/**
 * A quote's first line is its heading when it is bold-and-nothing-else — which is
 * exactly the `<b>{heading}</b>` line the composer opens a box with.
 */
function toQuote(lines: readonly PreviewLine[], expandable: boolean): PreviewQuote {
  const [first] = lines;
  const heading =
    lines.length > 1 &&
    first?.kind === 'text' &&
    first.runs.length > 0 &&
    first.runs.every((run) => run.bold === true && run.strike !== true && run.link !== true)
      ? first
      : null;
  const body = heading ? lines.slice(1) : [...lines];
  return Object.freeze({ heading, body: Object.freeze(body), expandable });
}

/**
 * Parses the caption HTML the server composed into the block model Telegram
 * renders. Deterministic: the same string always yields the same model, with no
 * dependency on the DOM, on a parser library, or on the current UI language.
 */
export function parseCaptionHtml(html: string): PreviewMessage {
  const style = { bold: 0, strike: 0 };
  /** Open anchors; `null` marks a rejected href so the label stays inert. */
  const links: (string | null)[] = [];

  const blocks: PreviewBlock[] = [];
  let cta: PreviewAnchor | null = null;
  let quote: { lines: PreviewLine[]; expandable: boolean } | null = null;
  /** Mutable while a line is being built; frozen into `PreviewRun[]` at flush. */
  let line: {
    text: string;
    bold?: true;
    strike?: true;
    link?: true;
    href?: string;
  }[] = [];

  const makeRun = (text: string) => {
    const href = links[links.length - 1] ?? undefined;
    return {
      text,
      ...(style.bold > 0 ? { bold: true as const } : {}),
      ...(style.strike > 0 ? { strike: true as const } : {}),
      ...(links.length > 0 ? { link: true as const } : {}),
      ...(href ? { href } : {}),
    };
  };

  const flushLine = (): void => {
    if (line.length === 0) {
      return;
    }
    const runs = line;
    line = [];
    const text = runs.map((run) => run.text).join('');
    if (text.trim().length === 0) {
      return;
    }
    const kind: PreviewLineKind = text.trimStart().startsWith('•') ? 'bullet' : 'text';
    const linkOnly = runs.every((run) => run.link === true);
    const href = runs[0]?.href;

    if (quote) {
      quote.lines.push(freezeLine(kind, runs));
      return;
    }

    if (linkOnly && href && cta === null) {
      // The composer's footer: one anchor, no surrounding text.
      cta = Object.freeze({ href, label: text.trim() });
      return;
    }

    // A rejected href (`javascript:`, an off-site host) falls through here: the
    // label stays readable, the run keeps `link` set, and no href survives.
    blocks.push(freezeBlock({ kind: 'line', line: freezeLine(kind, runs) }));
  };

  const appendText = (raw: string): void => {
    const parts = decodeEntities(raw).split('\n');
    for (let index = 0; index < parts.length; index += 1) {
      if (index > 0) {
        flushLine();
      }
      const part = parts[index] ?? '';
      if (part.length > 0) {
        line.push(makeRun(part));
      }
    }
  };

  const closeQuote = (): void => {
    if (!quote) {
      return;
    }
    flushLine();
    const open = quote;
    quote = null;
    blocks.push(freezeBlock({ kind: 'quote', quote: toQuote(open.lines, open.expandable) }));
  };

  const applyTag = (tag: RawTag): void => {
    if (tag.name === 'br') {
      // `<br>` is a line break, never a paragraph break: the block grammar has
      // no blank lines, so flushing one line is exactly Telegram's rendering.
      flushLine();
      return;
    }

    if (tag.name === 'blockquote') {
      if (tag.closing) {
        closeQuote();
        return;
      }
      flushLine();
      if (!quote) {
        quote = { lines: [], expandable: /\bexpandable\b/i.test(tag.attributes) };
      }
      return;
    }

    const delta = tag.closing ? -1 : 1;
    if (tag.name === 'a') {
      if (tag.closing) {
        links.pop();
      } else {
        const href = hrefOf(tag.attributes);
        links.push(isAllowedLinkHref(href) ? href : null);
      }
      return;
    }
    // Only `b` and `s` reach here: the allowlist has five names, four are handled above.
    if (tag.name === 'b') {
      style.bold = Math.max(0, style.bold + delta);
    } else {
      style.strike = Math.max(0, style.strike + delta);
    }
  };

  let buffer = '';
  let index = 0;
  while (index < html.length) {
    if (html[index] === '<') {
      const tag = readTag(html, index);
      if (tag) {
        if (buffer.length > 0) {
          appendText(buffer);
          buffer = '';
        }
        applyTag(tag);
        index = tag.end;
        continue;
      }
    }
    buffer += html[index];
    index += 1;
  }
  if (buffer.length > 0) {
    appendText(buffer);
  }
  flushLine();
  closeQuote();

  return Object.freeze({ blocks: Object.freeze(blocks), cta });
}

/**
 * A message with no markup needs no second path: `parseCaptionHtml` already breaks
 * on every `\n` and renders no quote box unless a `<blockquote>` opened one, so a
 * plain `captionText` runs through the same tokenizer and comes out as flat lines.
 */
function sourceOf(html: string | null | undefined, text: string | null | undefined): string {
  return (html ?? '').trim() || (text ?? '').trim();
}

/**
 * Reads the follow-up fields a newer backend adds to `ChannelPostDto` (§A.8)
 * without waiting for a regenerated `api.d.ts`: the front end must not crash on
 * an unknown-but-optional field, and must light up the moment it appears. The
 * keys match `ChannelPostPreviewInput`, so the result spreads straight in.
 */
export function readComposedFollowUp(post: unknown): {
  followUpHtml: string | null;
  followUpText: string | null;
} {
  const record = (post ?? {}) as Record<string, unknown>;
  const pick = (key: string): string | null => {
    const value = record[key];
    return typeof value === 'string' && value.trim().length > 0 ? value : null;
  };
  return { followUpHtml: pick('followUpHtml'), followUpText: pick('followUpText') };
}

/**
 * Builds the whole preview from the payload the server returned.
 *
 * The message boundary is the server's, never the client's: `captionHtml` is the
 * message that rides on the media, `followUpHtml` is the second message the
 * composer emitted, and when the server sends no follow-up there is none to
 * preview. Re-deriving a split from `captionText` here would be the exact bug
 * QA review 2026-12-14 §M1 removed — the preview would then claim a second
 * message Telegram never sends.
 */
export function buildChannelPostPreview(input: ChannelPostPreviewInput): ChannelPostPreview {
  const followUp = sourceOf(input.followUpHtml, input.followUpText);

  return Object.freeze({
    caption: parseCaptionHtml(sourceOf(input.captionHtml, input.captionText)),
    followUp: followUp ? parseCaptionHtml(followUp) : null,
  });
}

