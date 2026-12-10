import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Sheet,
  SheetClose,
  SheetCloseButton,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';

/**
 * DESIGN_SPEC v1 — the eight primitives in `src/components/ui`.
 *
 * Assertions are user-centric (roles, labels, text) plus the deliberate class
 * contracts the spec pins (touch target, 16px input text, token-only colours).
 * No app code imports this layer yet; the barrel is exercised indirectly by the
 * direct imports above.
 */

describe('Button', () => {
  it('renders a semantic button with the 44px hit area and primary token colours', () => {
    render(<Button>ذخیره</Button>);

    const button = screen.getByRole('button', { name: 'ذخیره' });
    expect(button).toHaveClass('min-h-11', 'rounded-control');
    expect(button).toHaveClass('bg-primary', 'text-primary-foreground');
    expect(button).toHaveClass('focus-visible:ring-2', 'focus-visible:ring-ring');
    expect(button).toHaveClass('active:scale-[0.98]', 'motion-reduce:transition-none');
  });

  it('applies variant and size classes', () => {
    render(
      <Button variant="outline" size="lg">
        لغو
      </Button>,
    );

    const button = screen.getByRole('button', { name: 'لغو' });
    expect(button).toHaveClass('border', 'border-border', 'bg-card');
    expect(button).toHaveClass('min-h-12', 'px-5');
    // §3 `text-input` = 16px/1.5/400. Guards B1: the class must resolve to the
    // type role, not the `--input` border colour — tokens.css deliberately has
    // no `--color-input` (pinned by `tokens-v2.test.ts`).
    expect(button).toHaveClass('text-input');
    expect(button).not.toHaveClass('text-body');
  });

  it('renders the icon size as an 11-unit square', () => {
    render(
      <Button size="icon" aria-label="جستجو">
        <span aria-hidden="true">+</span>
      </Button>,
    );

    expect(screen.getByRole('button', { name: 'جستجو' })).toHaveClass('size-11');
  });

  it('asChild renders the child element instead of a button', () => {
    render(
      <Button asChild>
        <a href="/products">محصولات</a>
      </Button>,
    );

    const link = screen.getByRole('link', { name: 'محصولات' });
    expect(link).toHaveClass('bg-primary');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('Input and Label', () => {
  it('renders a 16px input with the control boundary token', () => {
    render(<Input placeholder="نام محصول" />);

    const input = screen.getByPlaceholderText('نام محصول');
    // The canonical `@/shared/ui/input` reaches the same 44px box as `h-11` via
    // `min-h-11` + `py-2` (contract §3: no rendered difference), so the 44px
    // assertion follows the shared implementation, not the deleted duplicate.
    // Both halves are pinned: `text-base` (16px x 1.5 = 24px) + `py-2` (16px) = 40px,
    // so `min-h-11` is what actually resolves the box to 44px — dropping either
    // class would silently change the field height.
    expect(input).toHaveClass('text-base', 'min-h-11', 'py-2', 'rounded-control');
    expect(input).toHaveClass('border-input', 'bg-background');
    expect(input).not.toHaveClass('shadow-sm');
    expect(input).not.toHaveClass('h-11');
  });

  it('labels the input through htmlFor', () => {
    render(
      <>
        <Label htmlFor="product-name">نام محصول</Label>
        <Input id="product-name" />
      </>,
    );

    expect(screen.getByLabelText('نام محصول')).toBe(screen.getByRole('textbox'));
  });
});

describe('Badge', () => {
  it.each([
    ['default', ['bg-primary-soft', 'text-primary-soft-foreground']],
    ['success', ['bg-success-soft', 'text-success-foreground']],
    ['warning', ['bg-warning-soft', 'text-warning-foreground']],
    ['destructive', ['bg-destructive-soft', 'text-destructive-soft-foreground']],
    ['outline', ['border', 'border-border', 'bg-card']],
  ] as const)('renders the %s variant with token colours', (variant, classes) => {
    render(<Badge variant={variant}>موجود</Badge>);

    const badge = screen.getByText('موجود');
    expect(badge).toHaveClass('rounded-badge', 'text-caption');
    expect(badge).toHaveClass(...classes);
  });
});

describe('Card', () => {
  it('renders the neutral card surface with its header, content and footer', () => {
    render(
      <Card data-testid="card">
        <CardHeader>
          <CardTitle>اطلاعات محصول</CardTitle>
          <CardDescription>۲ محصول</CardDescription>
        </CardHeader>
        <CardContent>بدنه</CardContent>
        <CardFooter>پاورقی</CardFooter>
      </Card>,
    );

    const card = screen.getByTestId('card');
    expect(card).toHaveClass('rounded-card', 'border', 'border-border', 'bg-card', 'text-card-foreground');
    expect(screen.getByRole('heading', { name: 'اطلاعات محصول' })).toHaveClass('text-card-title');
    expect(screen.getByText('۲ محصول')).toHaveClass('text-caption', 'text-muted-foreground');
    expect(screen.getByText('پاورقی')).toHaveClass('flex', 'items-center', 'gap-2', 'p-4', 'pt-0');
  });
});

describe('Tabs', () => {
  it('switches panels on click and keeps every trigger keyboard reachable', async () => {
    const user = userEvent.setup();
    render(
      <Tabs defaultValue="all">
        <TabsList>
          <TabsTrigger value="all">همه</TabsTrigger>
          <TabsTrigger value="paid">پرداختشده</TabsTrigger>
        </TabsList>
        <TabsContent value="all">فهرست همه</TabsContent>
        <TabsContent value="paid">فهرست پرداختشده</TabsContent>
      </Tabs>,
    );

    const allTab = screen.getByRole('tab', { name: 'همه' });
    expect(allTab).toHaveAttribute('data-state', 'active');
    expect(allTab).toHaveClass('min-h-11', 'text-caption', 'data-[state=active]:text-primary-soft-foreground');
    expect(screen.getByText('فهرست همه')).toBeVisible();

    await user.click(screen.getByRole('tab', { name: /پرداخت/ }));

    // §6.3 active pill: both halves of the soft-blue treatment must still be on
    // the active trigger's class list (jsdom has no CSS, so this is the only
    // assertion that can catch the variant being dropped).
    const activeTab = screen.getByRole('tab', { name: /پرداخت/ });
    expect(activeTab).toHaveAttribute('data-state', 'active');
    expect(activeTab.className).toContain('data-[state=active]:bg-primary-soft');
    expect(activeTab.className).toContain('data-[state=active]:text-primary-soft-foreground');
    // …and the previously active trigger must no longer be marked active (the
    // variant classes are static on every trigger; `data-state` is what gates
    // them, so that is the real assertion).
    expect(allTab).toHaveAttribute('data-state', 'inactive');

    expect(screen.getByText(/فهرست پرداخت/)).toBeVisible();
    expect(screen.queryByText('فهرست همه')).not.toBeInTheDocument();
  });

  it('cycles tabs with the keyboard', async () => {
    const user = userEvent.setup();
    render(
      <Tabs defaultValue="one">
        <TabsList>
          <TabsTrigger value="one">یک</TabsTrigger>
          <TabsTrigger value="two">دو</TabsTrigger>
        </TabsList>
        <TabsContent value="one">پنل یک</TabsContent>
        <TabsContent value="two">پنل دو</TabsContent>
      </Tabs>,
    );

    await user.click(screen.getByRole('tab', { name: 'یک' }));
    await user.keyboard('{ArrowLeft}');

    expect(screen.getByRole('tab', { name: 'دو' })).toHaveAttribute('data-state', 'active');
  });
});

describe('Sheet', () => {
  it('opens as a modal dialog, closes on Escape and on the close button', async () => {
    const user = userEvent.setup();
    render(
      <Sheet>
        <SheetTrigger>ویرایش</SheetTrigger>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>ویرایش محصول</SheetTitle>
            <SheetDescription>تغییرات را ذخیره کنید</SheetDescription>
          </SheetHeader>
          <SheetFooter>پاورقی</SheetFooter>
          <SheetCloseButton />
        </SheetContent>
      </Sheet>,
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'ویرایش' }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAttribute('data-state', 'open');
    expect(dialog).toHaveClass('z-40', 'bg-card', 'text-card-foreground', 'border-s');
    expect(screen.getByRole('heading', { name: 'ویرایش محصول' })).toHaveClass('text-section-title');
    expect(screen.getByRole('button', { name: 'بستن' })).toHaveClass('size-11');

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Reopen and close through the explicit control.
    await user.click(screen.getByRole('button', { name: 'ویرایش' }));
    await user.click(await screen.findByRole('button', { name: 'بستن' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('renders the start variant with logical borders', async () => {
    const user = userEvent.setup();
    render(
      <Sheet>
        <SheetTrigger>باز کردن</SheetTrigger>
        <SheetContent side="start">
          <SheetTitle>پنل</SheetTitle>
        </SheetContent>
      </Sheet>,
    );

    await user.click(screen.getByRole('button', { name: 'باز کردن' }));
    expect(await screen.findByRole('dialog')).toHaveClass('start-0', 'border-e');
  });

  it('gives every trigger and close wrapper the §4 44px hit area', async () => {
    const user = userEvent.setup();
    render(
      <Sheet>
        <SheetTrigger>گشودن پنل</SheetTrigger>
        <SheetContent>
          <SheetTitle>پنل</SheetTitle>
          <SheetClose>انصراف</SheetClose>
          <SheetCloseButton />
        </SheetContent>
      </Sheet>,
    );

    const trigger = screen.getByRole('button', { name: 'گشودن پنل' });
    expect(trigger).toHaveClass('min-h-11', 'min-w-11', 'inline-flex', 'items-center', 'justify-center', 'px-3');
    expect(trigger).toHaveClass('active:scale-[0.98]');

    await user.click(trigger);

    const close = await screen.findByRole('button', { name: 'انصراف' });
    expect(close).toHaveClass('min-h-11', 'min-w-11', 'inline-flex', 'items-center', 'justify-center', 'px-3');
    expect(close).toHaveClass('active:scale-[0.98]', 'disabled:opacity-50');

    expect(screen.getByRole('button', { name: 'بستن' })).toHaveClass('size-11', 'min-h-11', 'min-w-11');

    await user.click(close);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('renders the bottom variant with the safe-area footer padding', async () => {
    render(
      <Sheet open>
        <SheetContent side="bottom">
          <SheetTitle>پنل</SheetTitle>
        </SheetContent>
      </Sheet>,
    );

    const bottom = await screen.findByRole('dialog');
    expect(bottom).toHaveClass('inset-x-0', 'bottom-0', 'rounded-t-card');
    expect(bottom.className).toContain('pt-[var(--app-safe-top)]');
    expect(bottom.className).toContain('pb-[max(0.75rem,var(--app-safe-bottom))]');
  });
});

describe('Accordion', () => {
  it('toggles data-state and reveals the panel content', async () => {
    const user = userEvent.setup();
    render(
      <Accordion type="single" collapsible>
        <AccordionItem value="order-1">
          <AccordionTrigger>سفارش ۱</AccordionTrigger>
          <AccordionContent>جزئیات سفارش</AccordionContent>
        </AccordionItem>
      </Accordion>,
    );

    const trigger = screen.getByRole('button', { name: /سفارش ۱/ });
    expect(trigger).toHaveAttribute('data-state', 'closed');
    expect(trigger).toHaveClass('min-h-11', 'w-full', 'text-start', 'text-card-title');
    expect(screen.queryByText('جزئیات سفارش')).not.toBeInTheDocument();

    await user.click(trigger);

    expect(trigger).toHaveAttribute('data-state', 'open');
    expect(screen.getByText('جزئیات سفارش')).toBeVisible();

    await user.click(trigger);

    expect(trigger).toHaveAttribute('data-state', 'closed');
    await waitFor(() => expect(screen.queryByText('جزئیات سفارش')).not.toBeInTheDocument());
  });
});

describe('cn() with the §3 typography roles', () => {
  const ROLES = [
    'page-title',
    'section-title',
    'card-title',
    'body',
    'input',
    'label',
    'caption',
    'kpi',
  ] as const;

  it.each(ROLES)('keeps text-%s when a colour is merged alongside it', (role) => {
    expect(cn(`text-${role}`, 'text-primary-text')).toBe(`text-${role} text-primary-text`);
  });

  it('lets a later size override an earlier one', () => {
    expect(cn('text-body', 'text-caption')).toBe('text-caption');
  });

  it('keeps non-text utilities untouched', () => {
    expect(cn('min-h-11', 'rounded-control', 'bg-card')).toBe('min-h-11 rounded-control bg-card');
  });
});
