import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import { FilterChips } from '@/shared/ui/filter-chips';
import { SegmentedControl } from '@/shared/ui/segmented-control';
import { SkeletonGroup } from '@/shared/ui/skeleton';
import { StickyActionBar } from '@/shared/ui/sticky-action-bar';

/**
 * ADR-0004 §3.3.2 – §3.3.5 — shared primitives contract.
 *
 * jsdom has no layout engine, so `StickyActionBar` is exercised through a stub
 * `ResizeObserver` that delivers a synthetic height: the assertion is on the
 * published `--sticky-bar-height` contract, not on pixels.
 */

interface ObserverRecord {
  callback: ResizeObserverCallback;
  observe: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

let observers: ObserverRecord[] = [];

class FakeResizeObserver {
  private readonly record: ObserverRecord;

  constructor(callback: ResizeObserverCallback) {
    this.record = { callback, observe: vi.fn(), disconnect: vi.fn() };
    observers.push(this.record);
  }

  observe(): void {
    this.record.observe();
  }

  unobserve(): void {
    // Not part of the contract under test.
  }

  disconnect(): void {
    this.record.disconnect();
  }
}

function entriesWithHeight(height: number): ResizeObserverEntry[] {
  return [{ contentRect: { height } } as ResizeObserverEntry];
}

const SegmentedOptions = [
  { value: 'products', label: 'محصولات' },
  { value: 'categories', label: 'دسته‌بندی‌ها' },
] as const;

describe('StickyActionBar', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    observers = [];
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders nothing while hidden so two bars never stack (O-9)', () => {
    const { container } = render(
      <StickyActionBar hidden>
        <span>خرید</span>
      </StickyActionBar>,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it('is a labelled group and publishes its height to the scroll container', () => {
    const { unmount } = render(
      <div data-testid="scroller" style={{ overflowY: 'auto', height: '240px' }}>
        <StickyActionBar label="اقدام اصلی">
          <span>خرید</span>
        </StickyActionBar>
      </div>,
    );

    expect(screen.getByRole('group', { name: 'اقدام اصلی' })).toBeInTheDocument();
    const scroller = screen.getByTestId('scroller');
    expect(observers).toHaveLength(1);

    const observer = observers[0];
    expect(observer).toBeDefined();
    act(() => {
      observer?.callback(entriesWithHeight(68), null as unknown as ResizeObserver);
    });

    expect(scroller.style.getPropertyValue('--sticky-bar-height')).toBe('68px');
    expect(observer?.observe).toHaveBeenCalledTimes(1);

    unmount();
    expect(observer?.disconnect).toHaveBeenCalledTimes(1);
    expect(scroller.style.getPropertyValue('--sticky-bar-height')).toBe('');
  });
});

describe('SegmentedControl', () => {
  beforeEach(() => {
    setAppLanguage('fa');
  });

  it('is a radiogroup with a roving tabindex and selects with the arrow keys', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();

    render(
      <SegmentedControl
        ariaLabel="نمای کاتالوگ"
        value="products"
        onChange={onChange}
        options={[...SegmentedOptions]}
      />,
    );

    expect(screen.getByRole('radiogroup', { name: 'نمای کاتالوگ' })).toBeInTheDocument();

    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(2);
    expect(radios[0]).toHaveAttribute('aria-checked', 'true');
    expect(radios[0]).toHaveAttribute('tabindex', '0');
    expect(radios[1]).toHaveAttribute('tabindex', '-1');
    // `md` is the 44 px touch size.
    expect(radios[0]).toHaveClass('min-h-11');

    radios[0]?.focus();
    await user.keyboard('{ArrowRight}');

    expect(onChange).toHaveBeenCalledWith('categories');
  });

  it('skips a disabled option when moving with the keyboard', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();

    render(
      <SegmentedControl
        ariaLabel="روش پرداخت"
        value="first"
        onChange={onChange}
        options={[
          { value: 'first', label: 'اول' },
          { value: 'second', label: 'دوم', disabled: true },
          { value: 'third', label: 'سوم' },
        ]}
      />,
    );

    expect(screen.getByRole('radio', { name: 'دوم' })).toHaveAttribute('aria-disabled', 'true');

    screen.getAllByRole('radio')[0]?.focus();
    await user.keyboard('{ArrowRight}');

    expect(onChange).toHaveBeenCalledWith('third');
  });

  it('renders a same-height skeleton while loading', () => {
    const { container } = render(
      <SegmentedControl
        ariaLabel="نمای کاتالوگ"
        value="products"
        onChange={vi.fn()}
        options={[...SegmentedOptions]}
        loading
      />,
    );

    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
    expect(container.querySelector('.h-\\[52px\\]')).not.toBeNull();
  });
});

describe('FilterChips', () => {
  beforeEach(() => {
    setAppLanguage('fa');
  });

  it('renders aria-pressed chips at ≥ 44 px in multi mode', () => {
    render(
      <FilterChips
        ariaLabel="دسته‌بندی‌ها"
        options={[
          { value: 'coffee', label: 'قهوه' },
          { value: 'tea', label: 'چای' },
        ]}
        selected={['coffee']}
        onToggle={vi.fn()}
      />,
    );

    const group = screen.getByRole('group', { name: 'دسته‌بندی‌ها' });
    // Focusable scroll container so keyboard users can pan the strip.
    expect(group).toHaveAttribute('tabindex', '0');

    const active = screen.getByRole('button', { name: 'قهوه' });
    expect(active).toHaveAttribute('aria-pressed', 'true');
    expect(active).toHaveClass('min-h-11');
    expect(screen.getByRole('button', { name: 'چای' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('renders a «همه» reset chip first when onClear is provided', () => {
    const onClear = vi.fn();

    render(
      <FilterChips
        ariaLabel="دسته‌بندی‌ها"
        options={[{ value: 'coffee', label: 'قهوه' }]}
        selected={[]}
        onToggle={vi.fn()}
        onClear={onClear}
      />,
    );

    const chips = screen.getAllByRole('button');
    expect(chips[0]).toHaveTextContent('همه');
    expect(chips[0]).toHaveAttribute('aria-pressed', 'true');
  });

  it('renders a radiogroup in single mode', () => {
    render(
      <FilterChips
        mode="single"
        ariaLabel="وضعیت سفارش"
        options={[
          { value: 'pending', label: 'در انتظار' },
          { value: 'shipped', label: 'ارسال‌شده' },
        ]}
        selected={['shipped']}
        onToggle={vi.fn()}
      />,
    );

    expect(screen.getByRole('radiogroup', { name: 'وضعیت سفارش' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'در انتظار' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    expect(screen.getByRole('radio', { name: 'ارسال‌شده' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('renders nothing for an empty option list', () => {
    const { container } = render(
      <FilterChips ariaLabel="دسته‌بندی‌ها" options={[]} selected={[]} onToggle={vi.fn()} />,
    );

    expect(container).toBeEmptyDOMElement();
  });
});

describe('SkeletonGroup', () => {
  beforeEach(() => {
    setAppLanguage('fa');
  });

  it('announces a busy status and hides every shape from assistive tech', () => {
    const { container } = render(<SkeletonGroup variant="card" count={2} />);

    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(status).toHaveAccessibleName('در حال بارگذاری...');

    const shapes = container.querySelectorAll('[aria-hidden="true"]');
    expect(shapes.length).toBeGreaterThanOrEqual(2);
    // Decorative shapes are never focusable.
    expect(container.querySelectorAll('[tabindex]')).toHaveLength(0);
  });

  it('accepts an explicit label', () => {
    render(<SkeletonGroup variant="row" label="در حال دریافت سفارش‌ها" />);
    expect(screen.getByRole('status')).toHaveAccessibleName('در حال دریافت سفارش‌ها');
  });
});
