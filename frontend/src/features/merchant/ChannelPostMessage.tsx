import type { ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';
import type {
  PreviewAnchor,
  PreviewLine,
  PreviewMessage,
  PreviewQuote,
  PreviewRun,
} from './channel-post-preview';

/**
 * Renders one composed channel message (the caption, or the follow-up) the way
 * Telegram draws it — §A.8 preview parity.
 *
 *  - the bold header line, the price line and the CTA live outside any box;
 *  - every `<blockquote>` becomes a quote box: an inset rule on the start edge
 *    and a subtle surface, both from design tokens;
 *  - `<blockquote expandable>` becomes a native `<details>`, open by default, so
 *    the merchant sees the collapsed text *and* the affordance Telegram shows;
 *  - the CTA is one anchor, outside the boxes, 44 px tall, always
 *    `rel="noopener noreferrer"` + `target="_blank"`.
 *
 * Presentation only: this file never parses HTML (`parseCaptionHtml` does) and
 * never uses `dangerouslySetInnerHTML`, so an injected `<script>` in a
 * specification stays text.
 *
 * Layout: 375 px first (single column, `break-words`, no fixed width); the quote
 * rule uses logical properties (`border-s`, `ps`, `pe`) so fa/en parity holds.
 */

export interface ChannelPostMessageProps {
  readonly message: PreviewMessage;
  /** `data-testid` of the root element; the CTA derives `<testId>-link`. */
  readonly testId: string;
  /** Anchor used when the parsed message carries no CTA (older payloads). */
  readonly ctaFallback?: PreviewAnchor | null;
  /** Opens the link through the Telegram WebApp API instead of a browser tab. */
  readonly onActivateLink?: (href: string) => void;
}

/**
 * `[unicode-bidi:isolate]` stops a line from re-ordering against its neighbours,
 * so the LRM pairs the server put around an LTR value keep working inside an RTL
 * bullet instead of the browser resolving the whole paragraph at once.
 */
const ISOLATE = '[unicode-bidi:isolate]';

function renderRun(run: PreviewRun, index: number): ReactNode {
  let node: ReactNode = run.text;
  if (run.strike) {
    node = <s className="text-muted-foreground">{node}</s>;
  }
  if (run.bold) {
    node = <strong className="font-semibold">{node}</strong>;
  }
  return <span key={index}>{node}</span>;
}

function renderLine(line: PreviewLine, index: number): ReactNode {
  // Telegram draws `• ` rows as ordinary quote lines, so every line of a quote —
  // bullet or prose — is the same paragraph. A `<ul>` here would announce a list
  // the channel does not have.
  return (
    <p key={index} className={cn('break-words text-body text-foreground', ISOLATE, 'whitespace-pre-line')}>
      {line.runs.map((run, runIndex) => renderRun(run, runIndex))}
    </p>
  );
}

/** The quote box Telegram draws: inset rule on the start edge, subtle surface, all tokens. */
const SURFACE = 'rounded-control border-s-2 border-border bg-muted py-2 ps-3 pe-2 text-start';
const HEADING_BLOCK = cn('block', 'font-semibold text-foreground', ISOLATE);

function renderQuote(quote: PreviewQuote, index: number): ReactNode {
  const body = (
    <div className={cn('space-y-1', quote.heading && 'mt-1')}>
      {quote.body.map((line, lineIndex) => renderLine(line, lineIndex))}
    </div>
  );
  const heading = quote.heading ? (
    <strong className={HEADING_BLOCK}>
      {quote.heading.runs.map((run, runIndex) => renderRun(run, runIndex))}
    </strong>
  ) : null;

  // Telegram's expandable quote is a disclosure: `<details>` gives the affordance
  // and the keyboard support for free, open so the merchant sees the text too.
  if (!quote.expandable) {
    return (
      <blockquote key={index} className={SURFACE}>
        {heading}
        {body}
      </blockquote>
    );
  }
  return (
    <blockquote key={index} data-expandable="true" className={SURFACE}>
      <details open>
        {/* v0.8.2 §3 — the disclosure header is a real touch target: the ui-visual-audit
            44×44 ruler measures <summary> (TOUCH_SELECTOR) and the bare line box was 27 px
            tall, so the prepared-post sheet failed `touch-targets` at 360/375. Match the
            MerchantSettingsPage disclosure: flex + min-h-11, text centred on the 44 px row. */}
        <summary className="flex min-h-11 cursor-pointer items-center">{heading}</summary>
        {body}
      </details>
    </blockquote>
  );
}

export function ChannelPostMessage({ message, testId, ctaFallback = null, onActivateLink }: ChannelPostMessageProps) {
  const cta = message.cta ?? ctaFallback;

  return (
    <div data-testid={testId} className="space-y-2">
      {message.blocks.map((block, index) =>
        block.kind === 'quote' ? renderQuote(block.quote, index) : renderLine(block.line, index),
      )}
      {cta ? (
        <a
          data-testid={`${testId}-link`}
          href={cta.href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={
            onActivateLink
              ? (event) => {
                  event.preventDefault();
                  onActivateLink(cta.href);
                }
              : undefined
          }
          className="inline-flex min-h-11 items-center break-all rounded-control text-body font-medium text-primary underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {cta.label}
        </a>
      ) : null}
    </div>
  );
}
