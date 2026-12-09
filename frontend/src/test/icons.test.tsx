import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ArrowLeft, Check, X, type IconComponent } from '@/shared/ui/icons';

 describe('local icon contract', () => {
  it('is decorative by default and keeps the standard SVG geometry', () => {
    const { container } = render(<Check />);
    const svg = container.querySelector('svg');
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('viewBox', '0 0 24 24');
    expect(svg).toHaveAttribute('fill', 'none');
    expect(svg).toHaveAttribute('stroke', 'currentColor');
    expect(svg).toHaveAttribute('stroke-width', '1.75');
    expect(svg).toHaveAttribute('stroke-linecap', 'round');
    expect(svg).toHaveAttribute('stroke-linejoin', 'round');
    expect(svg).toHaveAttribute('width', '24');
    expect(svg).toHaveAttribute('height', '24');
  });

  it('exposes a title as an accessible image name and forwards SVG props/ref', () => {
    const Icon: IconComponent = Check;
    const ref = createRef<SVGSVGElement>();
    render(<Icon ref={ref} title="Completed" size={20} strokeWidth={2} className="size-5" data-status="done" />);
    const icon = screen.getByRole('img', { name: 'Completed' });
    expect(icon).not.toHaveAttribute('aria-hidden');
    expect(icon).toHaveAttribute('width', '20');
    expect(icon).toHaveAttribute('height', '20');
    expect(icon).toHaveAttribute('stroke-width', '2');
    expect(icon).toHaveClass('size-5');
    expect(icon).toHaveAttribute('data-status', 'done');
    expect(ref.current).toBe(icon);
  });

  it('leaves keyboard activation and accessible names with the host button', () => {
    const onClick = vi.fn();
    render(<button onClick={onClick}><Check />Save</button>);
    const button = screen.getByRole('button', { name: 'Save' });
    button.focus();
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('uses the Close_MD glyph for the X export', () => {
    const { container } = render(<X />);
    expect(container.querySelector('path')).toHaveAttribute('d', 'M6 6L18 18M18 6L6 18');
  });

  it.each(['rtl', 'ltr'])('does not mutate directional glyphs in %s', (dir) => {
    const { container } = render(<section dir={dir}><ArrowLeft className="rtl:rotate-180" /></section>);
    const icon = container.querySelector('svg');
    expect(icon).toHaveClass('rtl:rotate-180');
    expect(icon).not.toHaveAttribute('transform');
    expect(icon?.querySelector('path')).toHaveAttribute('d', 'M10 7L5 12L10 17M5 12H19');
  });
});
