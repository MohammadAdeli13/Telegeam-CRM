import { forwardRef, type SVGProps } from 'react';

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'strokeWidth'> {
  size?: number;
  strokeWidth?: number;
  title?: string;
}

export type IconComponent = ReturnType<typeof createIcon>;

/** Shared SVG defaults; glyph coordinates stay independent of language. */
export function createIcon(paths: readonly string[]) {
  return forwardRef<SVGSVGElement, IconProps>(function Icon(
    { size = 24, strokeWidth = 1.75, title, children, ...props },
    ref,
  ) {
    return (
      <svg
        ref={ref}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden={title ? undefined : true}
        role={title ? 'img' : undefined}
        {...props}
      >
        {title ? <title>{title}</title> : null}
        {paths.map((d, index) => <path key={index} d={d} />)}
        {children}
      </svg>
    );
  });
}
