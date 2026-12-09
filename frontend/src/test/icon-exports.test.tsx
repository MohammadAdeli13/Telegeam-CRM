import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import * as icons from '@/shared/ui/icons';

describe('vendored icon exports', () => {
  it.each(Object.entries(icons))('%s renders a named, color-inheriting SVG', (name, Icon) => {
    render(<Icon title={name} />);
    const svg = screen.getByRole('img', { name });
    expect(svg).toHaveAttribute('viewBox', '0 0 24 24');
    expect(svg).toHaveAttribute('fill', 'none');
    expect(svg).toHaveAttribute('stroke', 'currentColor');
    // `X` is the one documented exception: the close glyph is specified at stroke 2
    // (a true × stays legible at 16 px), see ADR-0010 and `icons/x.tsx`.
    expect(svg).toHaveAttribute('stroke-width', name === 'X' ? '2' : '1.75');
    expect(svg).toHaveAttribute('stroke-linecap', 'round');
    expect(svg).toHaveAttribute('stroke-linejoin', 'round');
    expect(svg.querySelectorAll('path').length).toBeGreaterThan(0);
    expect(svg.querySelector('use, image, style, script')).toBeNull();
    for (const path of svg.querySelectorAll('path')) {
      expect(path).toHaveAttribute('d');
      expect(path).not.toHaveAttribute('fill');
      expect(path).not.toHaveAttribute('stroke');
    }
  });
});
