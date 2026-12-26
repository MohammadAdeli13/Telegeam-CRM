import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { OrderBulkBar } from '@/features/merchant/OrderBulkBar';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

describe('OrderBulkBar (S5-05)', () => {
  it('stays reachable at desktop widths, offset past the sidebar', () => {
    setAppLanguage('en', { explicit: false });
    render(
      <OrderBulkBar
        selectedCount={2}
        onClearSelection={vi.fn()}
        onChangeStatus={vi.fn()}
        onPrint={vi.fn()}
      />,
    );
    const bar = screen.getByRole('region');
    expect(bar.className).not.toContain('lg:hidden');
    expect(bar.className).toContain('lg:start-64');
    expect(bar.className).toContain('lg:bottom-0');
    expect(screen.getByRole('button', { name: /print/i })).toBeInTheDocument();
  });
});
