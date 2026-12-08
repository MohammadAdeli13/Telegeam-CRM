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
    expect(svg).toHaveAttribute('stroke-width', '1.75');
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
