import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import { FilterSheet, FilterToolbar, SortMenu, type SortOption } from '@/shared/ui/filter-toolbar';

/**
 * Wave 9 §3.1/§3.2 — the shared single-row filter toolbar.
 *
 * The toolbar is consumed by both Phase-1 lanes, so the contract is pinned here:
 * the sort popover is a real `role="menu"` of `role="menuitemradio"` items, the
 * count badge only appears when filters are active, and the sheet footer wires
 * clear/apply. Keyboard Escape and outside-click dismissal are covered too.
 */
const OPTIONS: SortOption[] = [
  { value: 'newest', label: 'جدیدترین' },
  { value: 'priceAsc', label: 'ارزان‌ترین' },
  { value: 'priceDesc', label: 'گران‌ترین' },
  { value: 'biggestDiscount', label: 'بیشترین تخفیف' },
];

function renderToolbar(overrides: Partial<Parameters<typeof FilterToolbar>[0]> = {}) {
  const onSortChange = vi.fn();
  const onOpenFilters = vi.fn();
  const result = render(
    <FilterToolbar
      sortOptions={OPTIONS}
      sortValue="newest"
      onSortChange={onSortChange}
      activeCount={0}
      onOpenFilters={onOpenFilters}
      {...overrides}
    />,
  );
  return { ...result, onSortChange, onOpenFilters };
}

describe('FilterToolbar', () => {
  beforeEach(() => {
    setAppLanguage('fa');
  });

  it('renders the sort trigger and the filters control in one row', () => {
    renderToolbar({ trailing: <span>۱۲ کالا</span> });

    expect(screen.getByRole('button', { name: 'مرتب‌سازی' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /فیلترها/ })).toBeInTheDocument();
    expect(screen.getByText('۱۲ کالا')).toBeInTheDocument();
  });

  it('opens the menu with the current sort checked', async () => {
    const user = userEvent.setup();
    renderToolbar({ sortValue: 'priceAsc' });

    await user.click(screen.getByRole('button', { name: 'مرتب‌سازی' }));

    const menu = screen.getByRole('menu', { name: 'مرتب‌سازی' });
    expect(menu).toBeInTheDocument();
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(OPTIONS.length);
    expect(screen.getByRole('menuitemradio', { name: 'ارزان‌ترین' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByRole('menuitemradio', { name: 'جدیدترین' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    for (const item of screen.getAllByRole('menuitemradio')) {
      expect(item).toHaveClass('min-h-11');
    }
  });

  it('anchors the popover to the logical start edge so it never leaves the viewport (Wave 10 A-3)', async () => {
    const user = userEvent.setup();
    renderToolbar();

    await user.click(screen.getByRole('button', { name: 'مرتب‌سازی' }));

    const menu = screen.getByRole('menu', { name: 'مرتب‌سازی' });
    const tokens = (menu.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);

    // `end-0` painted the menu off the right edge in RTL; the logical start edge
    // opens it inward in both directions.
    expect(tokens).toContain('start-0');
    expect(tokens).not.toContain('end-0');
    // And it can never be wider than the viewport minus the page gutter.
    expect(tokens).toContain('max-w-[calc(100vw-2rem)]');
    expect(tokens).toContain('z-30');
    expect(tokens).toContain('mt-1');
    expect(tokens).toContain('bg-popover');
    expect(tokens).toContain('rounded-control');
    expect(tokens).toContain('border-border');
    expect(tokens).toContain('shadow-lg');
  });

  it('selects an option, reports it and closes the menu', async () => {
    const user = userEvent.setup();
    const { onSortChange } = renderToolbar();

    await user.click(screen.getByRole('button', { name: 'مرتب‌سازی' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'گران‌ترین' }));

    expect(onSortChange).toHaveBeenCalledWith('priceDesc');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('closes the menu on Escape', async () => {
    const user = userEvent.setup();
    renderToolbar();

    await user.click(screen.getByRole('button', { name: 'مرتب‌سازی' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('closes the menu on an outside pointer press', async () => {
    const user = userEvent.setup();
    renderToolbar();

    await user.click(screen.getByRole('button', { name: 'مرتب‌سازی' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();

    fireEvent.pointerDown(document.body);

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('shows the active-count badge only when at least one filter is active', () => {
    const { rerender, onSortChange, onOpenFilters } = renderToolbar();
    expect(screen.queryByText('۲')).not.toBeInTheDocument();

    rerender(
      <FilterToolbar
        sortOptions={OPTIONS}
        sortValue="newest"
        onSortChange={onSortChange}
        activeCount={2}
        onOpenFilters={onOpenFilters}
      />,
    );

    expect(screen.getByText('۲')).toBeInTheDocument();
    expect(screen.getByText('۲ فیلتر فعال')).toBeInTheDocument();
  });

  it('opens the filter sheet from the filters control', async () => {
    const user = userEvent.setup();
    const { onOpenFilters } = renderToolbar();

    await user.click(screen.getByRole('button', { name: /فیلترها/ }));

    expect(onOpenFilters).toHaveBeenCalledTimes(1);
  });
});

describe('FilterSheet', () => {
  beforeEach(() => {
    setAppLanguage('fa');
  });

  it('composes the bottom sheet with the standard footer', async () => {
    const user = userEvent.setup();
    const onClear = vi.fn();
    const onApply = vi.fn();

    render(
      <FilterSheet open onClose={vi.fn()} title="فیلترها" onClear={onClear} onApply={onApply}>
        <p>کنترل‌های صفحه</p>
      </FilterSheet>,
    );

    expect(screen.getByRole('dialog', { name: 'فیلترها' })).toBeInTheDocument();
    expect(screen.getByText('کنترل‌های صفحه')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'پاک‌سازی' }));
    expect(onClear).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'اعمال فیلتر' }));
    expect(onApply).toHaveBeenCalledTimes(1);
  });

  it('renders nothing while closed', () => {
    render(
      <FilterSheet open={false} onClose={vi.fn()} title="فیلترها" onClear={vi.fn()} onApply={vi.fn()}>
        <p>کنترل‌های صفحه</p>
      </FilterSheet>,
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('SortMenu', () => {
  beforeEach(() => {
    setAppLanguage('fa');
  });

  it('is reusable on its own with a controlled value', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<SortMenu options={OPTIONS} value="newest" onChange={onChange} />);

    await user.click(screen.getByRole('button', { name: 'مرتب‌سازی' }));
    expect(screen.getByRole('menuitemradio', { name: 'جدیدترین' })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    await user.click(screen.getByRole('menuitemradio', { name: 'بیشترین تخفیف' }));
    expect(onChange).toHaveBeenCalledWith('biggestDiscount');
  });
});
