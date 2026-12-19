import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  buildChannelPostPreview,
  isAllowedLinkHref,
  parseCaptionHtml,
  readComposedFollowUp,
  type PreviewBlock,
  type PreviewLine,
  type PreviewMessage,
} from '@/features/merchant/channel-post-preview';
import { ChannelPostMessage } from '@/features/merchant/ChannelPostMessage';
import {
  EN_DEEP_LINK,
  EN_FIXTURE,
  FA_DEEP_LINK,
  FA_FIXTURE,
  LRM,
  composePost,
} from './channel-post-fixtures';

/**
 * v0.4.1 §A.8 — preview parity.
 *
 * The merchant approves a post by looking at this preview, so the preview has to
 * be the server's composed markup read back, not a client-side re-composition.
 * These tests pin the corrected composer layout (a header of plain lines — title,
 * price, the v0.8.1 stock-status line, compare-at — outside every box, then the
 * specs, variants and description quote boxes, then the CTA), the failure modes
 * (unknown tag, injected value, `javascript:` href) and the follow-up split.
 */

const EN = composePost(EN_FIXTURE);
const FA = composePost(FA_FIXTURE);

function linesOf(message: PreviewMessage): PreviewLine[] {
  return message.blocks.filter((block) => block.kind === 'line').map((block) => block.line);
}

function quotesOf(message: PreviewMessage) {
  return message.blocks.filter((block) => block.kind === 'quote').map((block) => block.quote);
}

function textOf(line: PreviewLine): string {
  return line.runs.map((run) => run.text).join('');
}

describe('parseCaptionHtml — the composer grammar', () => {
  it('reads the English post into a four-line header, the specs box, the description box and the CTA', () => {
    const message = parseCaptionHtml(EN.captionHtml);

    // The header is plain lines: title, price, the stock-status line (v0.8.1),
    // compare-at — no quote box around the price, which is the corrected §A.2 layout.
    const lines = linesOf(message);
    expect(lines.map(textOf)).toEqual([
      'Ceramic mug',
      'Price: 245,000 Toman',
      '✅ In stock',
      'Was: 300,000 Toman',
    ]);
    expect(lines[0]?.runs.every((run) => run.bold === true)).toBe(true);
    expect(lines[1]?.runs.every((run) => run.bold === true)).toBe(true);
    expect(lines[2]?.runs.every((run) => run.bold === true)).toBe(true);
    expect(lines[2]?.runs[0]?.strike).toBeUndefined();
    expect(lines[3]?.runs[0]?.strike).toBe(true);
    expect(lines[3]?.runs[0]?.bold).toBeUndefined();
    // Blocks are in document order: header lines, then the two boxes.
    expect(message.blocks.map((block) => block.kind)).toEqual([
      'line',
      'line',
      'line',
      'line',
      'quote',
      'quote',
    ]);

    const quotes = quotesOf(message);
    expect(quotes).toHaveLength(2);

    // Specs box: bold heading + one `• ` bullet per row.
    expect(quotes[0]?.heading?.runs[0]?.text).toBe('Specifications');
    expect(quotes[0]?.body.map((line) => line.kind)).toEqual(['bullet', 'bullet']);
    expect(quotes[0]?.body.map(textOf)).toEqual(['• Material: Ceramic', '• Capacity: 350 ml']);
    expect(quotes[0]?.body[0]?.runs[1]?.bold).toBe(true);
    expect(quotes[0]?.expandable).toBe(false);

    // Description box: bold heading + prose.
    expect(quotes[1]?.heading?.runs[0]?.text).toBe('Description');
    expect(quotes[1]?.body.map(textOf)).toEqual(['A handcrafted mug with a celadon glaze.']);
    expect(quotes[1]?.expandable).toBe(false);

    expect(message.cta).toEqual({ href: EN_DEEP_LINK, label: 'View & buy product' });
    // The CTA is never duplicated as a block of text.
    expect(linesOf(message).map(textOf)).not.toContain('View & buy product');
  });

  it('keeps the Persian post RTL-shaped, with an isolated LTR value inside a bullet', () => {
    const message = parseCaptionHtml(FA.captionHtml);

    expect(linesOf(message).map(textOf)).toEqual([
      'ماگ سرامیکی دست‌ساز',
      'قیمت: ۲٬۴۵۰٬۰۰۰ تومان',
      '✅ موجود',
      'قیمت پیشین: ۳٬۰۰۰٬۰۰۰ تومان',
    ]);

    const quotes = quotesOf(message);
    expect(quotes[0]?.heading?.runs[0]?.text).toBe('مشخصات');
    expect(quotes[0]?.body.map(textOf)).toEqual([
      '• جنس: سرامیک',
      `• پردازنده: ${LRM}Core i7 1150P${LRM}`,
    ]);
    expect(quotes[1]?.heading?.runs[0]?.text).toBe('توضیحات');
    expect(quotes[1]?.expandable).toBe(true);
    expect(message.cta).toEqual({ href: FA_DEEP_LINK, label: 'مشاهده و خرید محصول' });
  });

  it('renders the v0.8.1 fa variant quote heading «گزینه‌ها» and the «✅ موجود» status line', () => {
    const html = [
      '<b>ماگ سرامیکی دست‌ساز</b>',
      '<b>قیمت: ۲٬۴۵۰٬۰۰۰ تومان</b>',
      '<b>✅ موجود</b>',
      '<s>قیمت پیشین: ۳٬۰۰۰٬۰۰۰ تومان</s>',
      '',
      '<blockquote><b>گزینه‌ها</b>\n• <b>رنگ:</b> قرمز\n• <b>اندازه:</b> بزرگ</blockquote>',
      '',
      `<a href="${FA_DEEP_LINK}"><b>مشاهده و خرید محصول</b></a>`,
    ].join('\n');
    const message = parseCaptionHtml(html);

    // The status line sits directly between the price and the compare-at lines.
    expect(linesOf(message).map(textOf)).toEqual([
      'ماگ سرامیکی دست‌ساز',
      'قیمت: ۲٬۴۵۰٬۰۰۰ تومان',
      '✅ موجود',
      'قیمت پیشین: ۳٬۰۰۰٬۰۰۰ تومان',
    ]);

    // The variant block is an ordinary quote box whose heading is server copy.
    const quotes = quotesOf(message);
    expect(quotes).toHaveLength(1);
    expect(quotes[0]?.heading?.runs[0]?.text).toBe('گزینه‌ها');
    expect(quotes[0]?.expandable).toBe(false);
    expect(quotes[0]?.body.map(textOf)).toEqual(['• رنگ: قرمز', '• اندازه: بزرگ']);
  });

  it('reads an out-of-stock caption into its bold «❌ ناموجود» status line', () => {
    const html = [
      '<b>ماگ سرامیکی دست‌ساز</b>',
      '<b>ناموجود</b>',
      '<b>❌ ناموجود</b>',
      '',
      `<a href="${FA_DEEP_LINK}"><b>مشاهده و خرید محصول</b></a>`,
    ].join('\n');
    const lines = linesOf(parseCaptionHtml(html));

    expect(lines.map(textOf)).toEqual(['ماگ سرامیکی دست‌ساز', 'ناموجود', '❌ ناموجود']);
    expect(lines[2]?.runs.every((run) => run.bold === true)).toBe(true);
  });

  it('handles specs-only, description-only, both and neither', () => {
    const specsOnly = composePost({ ...EN_FIXTURE, description: null });
    const descriptionOnly = composePost({ ...EN_FIXTURE, specs: [] });
    const both = composePost(EN_FIXTURE);
    const neither = composePost({ ...EN_FIXTURE, specs: [], description: null });

    expect(quotesOf(parseCaptionHtml(specsOnly.captionHtml))).toHaveLength(1);
    expect(quotesOf(parseCaptionHtml(descriptionOnly.captionHtml))).toHaveLength(1);
    expect(quotesOf(parseCaptionHtml(both.captionHtml))).toHaveLength(2);
    // Neither: title + price + compare-at + CTA, and no empty quote box invented.
    const bare = parseCaptionHtml(neither.captionHtml);
    expect(quotesOf(bare)).toHaveLength(0);
    expect(linesOf(bare)[0]?.runs[0]?.text).toBe('Ceramic mug');
    expect(bare.cta?.href).toBe(EN_DEEP_LINK);
  });

  it('decodes the entities the composer escapes and never re-parses them as markup', () => {
    const html = [
      '<b>Mug &amp; lid</b>',
      '<blockquote><b>Specifications</b>',
      '• <b>Finish:</b> &lt;b&gt;glossy&lt;/b&gt; &amp; smooth</blockquote>',
    ].join('\n');
    const message = parseCaptionHtml(html);

    expect(textOf(linesOf(message)[0] as PreviewLine)).toBe('Mug & lid');
    expect(textOf(quotesOf(message)[0]?.body[0] as PreviewLine)).toBe('• Finish: <b>glossy</b> & smooth');
    // The decoded `<b>` is text, not a second bold run.
    expect(quotesOf(message)[0]?.body[0]?.runs).toHaveLength(3);
    expect(quotesOf(message)[0]?.body[0]?.runs[1]?.bold).toBe(true);
    expect(quotesOf(message)[0]?.body[0]?.runs[2]?.bold).toBeUndefined();
  });

  it('decodes decimal and hexadecimal numeric entities as text without re-parsing markup', () => {
    const message = parseCaptionHtml(
      '<b>&#x1F1EE;&#x1F1F7; &#x1F1FA;&#x1F1F8; &#127465;&#x1F1EA;</b> &#x2705; &#x3C;b&#x3E;options&#x3C;/b&#x3E;',
    );
    const line = linesOf(message)[0] as PreviewLine;
    expect(textOf(line)).toBe('🇮🇷 🇺🇸 🇩🇪 ✅ <b>options</b>');
    expect(line.runs).toHaveLength(2);
    expect(line.runs[0]).toEqual({ text: '🇮🇷 🇺🇸 🇩🇪', bold: true });
    expect(line.runs[1]).toEqual({ text: ' ✅ <b>options</b>' });
  });

  it('replaces invalid numeric code points safely', () => {
    const message = parseCaptionHtml('&#0; &#xD800; &#x110000;');
    expect(textOf(linesOf(message)[0] as PreviewLine)).toBe('� � �');
  });

  it('treats every tag the composer does not emit as text', () => {
    const message = parseCaptionHtml(
      '<i>slanted</i><u>underlined</u><code>coded</code><strong>strong</strong><b>bold</b>',
    );
    const line = linesOf(message)[0] as PreviewLine;

    expect(textOf(line)).toBe('<i>slanted</i><u>underlined</u><code>coded</code><strong>strong</strong>bold');
    // Only the `<b>` run is bold; the rest is one plain run of escaped text.
    expect(line.runs).toHaveLength(2);
    expect(line.runs[0]).toEqual({
      text: '<i>slanted</i><u>underlined</u><code>coded</code><strong>strong</strong>',
    });
    expect(line.runs[1]).toEqual({ text: 'bold', bold: true });
  });

  it('is deterministic and immutable', () => {
    const first = parseCaptionHtml(EN.captionHtml);
    const second = parseCaptionHtml(EN.captionHtml);
    expect(second).toEqual(first);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.blocks)).toBe(true);
    expect(() => {
      (first.blocks as unknown as PreviewBlock[]).push({
        kind: 'line',
        line: { kind: 'text', runs: [{ text: 'x' }] },
      });
    }).toThrow(TypeError);
  });
});

describe('parseCaptionHtml — degraded input', () => {
  it('treats unknown tags as text instead of trusting them', () => {
    const html = [
      '<b>Title</b>',
      '<blockquote><b>Specifications</b>',
      '• <b>Material:</b> <script>alert(1)</script><img src=x onerror=alert(1)></blockquote>',
    ].join('\n');
    const message = parseCaptionHtml(html);
    const bullet = quotesOf(message)[0]?.body[0] as PreviewLine;

    expect(textOf(bullet)).toContain('<script>alert(1)</script>');
    expect(textOf(bullet)).toContain('<img src=x onerror=alert(1)>');
    expect(bullet.runs.every((run) => run.href === undefined)).toBe(true);
  });

  it('drops a href outside the https/t.me allowlist but keeps the label readable', () => {
    for (const href of [
      'javascript:alert(1)',
      'javascript:void(0)',
      'data:text/html;base64,PHNjcmlwdD4=',
      'http://t.me/audit_bot/app',
      'https://evil.example/phish',
      '//t.me/audit_bot/app',
      'tg://resolve?domain=audit_bot',
      '',
    ]) {
      expect(isAllowedLinkHref(href), href).toBe(false);
      const message = parseCaptionHtml(`<a href="${href}"><b>View & buy product</b></a>`);
      expect(message.cta, href).toBeNull();
      // The label survives as inert text, so the merchant still sees the footer.
      expect(linesOf(message).map(textOf)).toEqual(['View & buy product']);
      expect(linesOf(message)[0]?.runs[0]?.href).toBeUndefined();
      expect(linesOf(message)[0]?.runs[0]?.link).toBe(true);
    }
  });

  it('accepts the production deep link, including telegram.me', () => {
    expect(isAllowedLinkHref(EN_DEEP_LINK)).toBe(true);
    expect(isAllowedLinkHref('https://telegram.me/audit_bot/app?startapp=p-1')).toBe(true);
    expect(isAllowedLinkHref('https://shop.example/share/p/1')).toBe(false);
    expect(isAllowedLinkHref('javascript:alert(1)')).toBe(false);
  });

  it('renders an unbalanced payload without throwing away the content', () => {
    const message = parseCaptionHtml('<b>Title</b>\n<blockquote><b>Specifications</b>\n• <b>Material:</b> Ceramic');
    expect(textOf(linesOf(message)[0] as PreviewLine)).toBe('Title');
    // The quote never closed: its lines are still shown, inside the quote.
    expect(quotesOf(message)[0]?.body.map(textOf)).toEqual(['• Material: Ceramic']);
    expect(quotesOf(message)[0]?.heading?.runs[0]?.text).toBe('Specifications');
  });
});

describe('buildChannelPostPreview — caption vs follow-up', () => {
  it('shows no follow-up when the whole post fitted in the caption', () => {
    const preview = buildChannelPostPreview({
      captionHtml: EN.captionHtml,
      captionText: EN.captionText,
      followUpHtml: EN.followUpHtml,
      followUpText: EN.followUpText,
    });
    expect(preview.followUp).toBeNull();
    expect(preview.caption.cta?.label).toBe('View & buy product');
  });

  it('parses the follow-up html the server sends when the caption had to compact', () => {
    const compact = composePost({ ...EN_FIXTURE, compact: true });
    const preview = buildChannelPostPreview({
      captionHtml: compact.captionHtml,
      captionText: compact.captionText,
      followUpHtml: compact.followUpHtml,
      followUpText: compact.followUpText,
    });

    expect(preview.followUp).not.toBeNull();
    // The caption keeps the header and the CTA…
    expect(quotesOf(preview.caption)).toHaveLength(0);
    expect(linesOf(preview.caption)).toHaveLength(4);
    expect(preview.caption.cta?.href).toBe(EN_DEEP_LINK);
    // …and the follow-up carries the quote boxes that moved out.
    const followUp = preview.followUp as PreviewMessage;
    const followUpQuotes = quotesOf(followUp);
    expect(followUpQuotes).toHaveLength(2);
    expect(followUpQuotes[0]?.heading?.runs[0]?.text).toBe('Specifications');
    expect(followUpQuotes[1]?.heading?.runs[0]?.text).toBe('Description');
    expect(followUp.cta).toBeNull();
  });

  it('renders a compacted caption as it was sent when the payload carries no follow-up', () => {
    const compact = composePost({ ...EN_FIXTURE, compact: true });
    const preview = buildChannelPostPreview({
      captionHtml: compact.captionHtml,
      captionText: compact.captionText,
    });

    // The message boundary belongs to the server: no second card is invented, and
    // the preview shows exactly the caption Telegram would receive.
    expect(preview.followUp).toBeNull();
    expect(quotesOf(preview.caption)).toHaveLength(0);
    expect(preview.caption.cta?.href).toBe(EN_DEEP_LINK);
  });

  it('falls back to the plain text when the server sends no html at all', () => {
    const preview = buildChannelPostPreview({ captionHtml: null, captionText: 'Mug\n245,000 Toman' });
    expect(preview.caption.cta).toBeNull();
    expect(linesOf(preview.caption).map(textOf)).toEqual(['Mug', '245,000 Toman']);
    expect(quotesOf(preview.caption)).toHaveLength(0);
    expect(preview.followUp).toBeNull();
  });

  it('reads follow-up fields a newer backend adds without a regenerated api.d.ts', () => {
    expect(readComposedFollowUp({ followUpHtml: '<b>x</b>', followUpText: 'x' })).toEqual({
      followUpHtml: '<b>x</b>',
      followUpText: 'x',
    });
    expect(readComposedFollowUp({ followUpHtml: '   ', followUpText: null })).toEqual({
      followUpHtml: null,
      followUpText: null,
    });
    expect(readComposedFollowUp(null)).toEqual({ followUpHtml: null, followUpText: null });
    expect(readComposedFollowUp({ followUpHtml: 42 })).toEqual({ followUpHtml: null, followUpText: null });
  });

  it('keeps the fa caption intact and links it, with no phantom follow-up', () => {
    const preview = buildChannelPostPreview({
      captionHtml: FA.captionHtml,
      captionText: FA.captionText,
    });
    expect(preview.followUp).toBeNull();
    expect(preview.caption.cta?.label).toBe('مشاهده و خرید محصول');
    expect(preview.caption.cta?.href).toBe(FA_DEEP_LINK);
    expect(quotesOf(preview.caption)).toHaveLength(2);
  });
});

describe('ChannelPostMessage — rendering parity', () => {
  it('draws two quote boxes, keeps the header outside them, and puts the CTA outside too', () => {
    const { container } = render(<ChannelPostMessage message={parseCaptionHtml(EN.captionHtml)} testId="preview" />);

    const root = screen.getByTestId('preview');
    const quotes = root.querySelectorAll('blockquote');
    expect(quotes).toHaveLength(2);

    // Inset vertical rule on the start edge + subtle surface, all from tokens.
    for (const quote of quotes) {
      expect(quote.className).toContain('border-s-2');
      expect(quote.className).toContain('bg-muted');
    }

    // Header: four paragraphs that are direct children of the root, so the price,
    // the stock status and the compare-at are demonstrably not inside a box.
    const headerLines = Array.from(root.querySelectorAll(':scope > p'));
    expect(headerLines.map((line) => line.textContent)).toEqual([
      'Ceramic mug',
      'Price: 245,000 Toman',
      '✅ In stock',
      'Was: 300,000 Toman',
    ]);
    expect(headerLines[1]?.querySelector('strong')?.textContent).toBe('Price: 245,000 Toman');
    expect(headerLines[1]?.closest('blockquote')).toBeNull();
    // The stock-status line is the bold paragraph right after the price and right
    // before the compare-at, and carries no strike-through of its own.
    expect(headerLines[2]?.querySelector('strong')?.textContent).toBe('✅ In stock');
    expect(headerLines[2]?.querySelector('s')).toBeNull();
    expect(headerLines[2]?.closest('blockquote')).toBeNull();
    const compareAt = headerLines[3]?.querySelector('s');
    expect(compareAt?.textContent).toBe('Was: 300,000 Toman');
    expect(compareAt?.className).toContain('text-muted-foreground');

    const specsQuote = quotes[0] as HTMLElement;
    expect(specsQuote.querySelector('strong')?.textContent).toBe('Specifications');
    // Telegram draws `• ` rows as quote lines, not as a list, so the preview does the same.
    const specLines = Array.from(specsQuote.querySelectorAll('p'));
    expect(specLines.map((line) => line.textContent)).toEqual([
      '• Material: Ceramic',
      '• Capacity: 350 ml',
    ]);
    expect(specLines[0]?.textContent?.startsWith('• ')).toBe(true);
    expect(specsQuote.querySelectorAll('li')).toHaveLength(0);

    // The CTA is not inside a quote box.
    const anchor = screen.getByTestId('preview-link');
    expect(anchor.closest('blockquote')).toBeNull();
    expect(anchor).toHaveAttribute('href', EN_DEEP_LINK);
    expect(anchor).toHaveAttribute('target', '_blank');
    expect(anchor).toHaveAttribute('rel', 'noopener noreferrer');
    expect(anchor).toHaveTextContent('View & buy product');
    expect(anchor.className).toContain('min-h-11');

    // No raw URL leaks into the visible text.
    expect(container.textContent ?? '').not.toContain(EN_DEEP_LINK);
  });

  it('renders an expandable description as a native disclosure, open by default', () => {
    const { container } = render(<ChannelPostMessage message={parseCaptionHtml(FA.captionHtml)} testId="fa" />);

    const expandable = container.querySelector('blockquote[data-expandable="true"]');
    expect(expandable).not.toBeNull();
    const details = (expandable as HTMLElement).querySelector('details');
    expect(details).not.toBeNull();
    expect(details?.hasAttribute('open')).toBe(true);
    expect((expandable as HTMLElement).querySelector('summary')?.textContent).toBe('توضیحات');
    // v0.8.2 §3 — the disclosure row is a ≥44 px touch target (ui-visual-audit TOUCH_SELECTOR).
    expect((expandable as HTMLElement).querySelector('summary')).toHaveClass('min-h-11');
    expect(expandable).toHaveTextContent('لعاب سلادون');
    // The specs box is not a disclosure.
    expect(container.querySelectorAll('blockquote details')).toHaveLength(1);
  });

  it('keeps the RTL bullet order with the LTR value isolated inside it', () => {
    const { container } = render(<ChannelPostMessage message={parseCaptionHtml(FA.captionHtml)} testId="fa" />);
    const items = Array.from(container.querySelectorAll('blockquote p'));

    const bullet = items.find((item) => item.textContent?.includes('Core i7 1150P'));
    expect(bullet).toBeDefined();
    // DOM order is label → value, so an RTL paragraph renders «پردازنده: Core i7 1150P».
    expect(bullet?.textContent).toBe(`• پردازنده: ${LRM}Core i7 1150P${LRM}`);
    expect(bullet?.firstElementChild?.textContent).toBe('• ');
    expect(bullet?.className).toContain('[unicode-bidi:isolate]');
    // The LRM pair the server inserted survives the parser.
    expect(bullet?.textContent?.indexOf(LRM)).toBeLessThan(bullet?.textContent?.indexOf('Core') ?? -1);
  });

  it('never mounts script or img elements from a specification value', () => {
    const html = [
      '<b>Title</b>',
      '<blockquote><b>Specifications</b>',
      '• <b>Material:</b> &lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;</blockquote>',
    ].join('\n');
    const { container } = render(<ChannelPostMessage message={parseCaptionHtml(html)} testId="preview" />);

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByTestId('preview')).toHaveTextContent('<script>alert(1)</script>');
  });

  it('renders a plain-text draft without inventing quote boxes', () => {
    const preview = buildChannelPostPreview({ captionHtml: null, captionText: 'دست‌ساز\nبا لعاب سلادون' });
    const { container } = render(<ChannelPostMessage message={preview.caption} testId="draft" />);

    expect(container.querySelector('blockquote')).toBeNull();
    expect(container.querySelectorAll('p')).toHaveLength(2);
    expect(screen.getByTestId('draft')).toHaveTextContent('دست‌ساز');
    expect(screen.getByTestId('draft')).toHaveTextContent('با لعاب سلادون');
    // No anchor is invented for a message that has no CTA.
    expect(screen.queryByTestId('draft-link')).toBeNull();
  });

  it('uses the fallback anchor only when the parsed message has no CTA', () => {
    const withoutCta = parseCaptionHtml('<b>Title</b>\n<blockquote><b>Specifications</b>\n• <b>Material:</b> Ceramic</blockquote>');
    render(
      <ChannelPostMessage
        message={withoutCta}
        testId="preview"
        ctaFallback={{ href: EN_DEEP_LINK, label: 'View & buy product' }}
      />,
    );
    expect(screen.getByTestId('preview-link')).toHaveAttribute('href', EN_DEEP_LINK);
  });
});
