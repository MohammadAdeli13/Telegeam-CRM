import { forwardRef } from 'react';
import { createIcon, type IconProps } from './create-icon';

/**
 * Close glyph — coolicons **Close_MD** (24×24). ADR-0010 maps the shared
 * `X` export to this close glyph, never to a Twitter/X brand mark.
 *
 * The close mark is specified at stroke 2 (it reads as a true ×, not an
 * em-dash pair at small sizes), so the component pins that default while the
 * shared factory still supplies viewBox, `currentColor`, round caps and
 * `aria-hidden` for decorative use.
 */
const CloseMdIcon = createIcon(['M6 6L18 18M18 6L6 18']);

export const X = forwardRef<SVGSVGElement, IconProps>(function X({ strokeWidth = 2, ...props }, ref) {
  return <CloseMdIcon ref={ref} strokeWidth={strokeWidth} {...props} />;
});
