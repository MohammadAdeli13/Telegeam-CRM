import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CustomerAddressModal } from '@/features/storefront/CustomerAddressModal';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * Wave 2A — customer address form (`TASKS.md` row 2.5; ADR-0004 §3.8).
 *
 * The form now lives in a `BottomSheet`, keeps the six primary fields visible and
 * moves the address label, unit, postal code and the default flag into a collapsed
 * «تنظیمات پیشرفته» disclosure that is never persisted. Field names, validation
 * rules and the submit payload are unchanged.
 */
vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(),
      POST: vi.fn(),
      PATCH: vi.fn(),
      DELETE: vi.fn(),
    },
  };
});

const postMock = vi.mocked(apiClient.POST);

const savedAddress = {
  id: '22222222-2222-2222-2222-222222222222',
  title: 'زهرا محمدی',
  recipientName: 'زهرا محمدی',
  phone: null,
  province: 'تهران',
  city: 'تهران',
  addressLine: 'خیابان آزادی، کوچه ۱۲، پلاک ۵',
  plaque: '5',
  unit: null,
  postalCode: null,
  isDefault: true,
};

function renderSheet(onSaved = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <CustomerAddressModal
        shopSlug="demo-shop"
        editing={null}
        onSaved={onSaved}
        onClose={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

describe('CustomerAddressModal on BottomSheet (v0.2.5 Wave 2A)', () => {
  beforeEach(() => {
    setAppLanguage('fa', { explicit: false });
    postMock.mockReset();
    postMock.mockImplementation(
      async () => ({ data: savedAddress, response: new Response() }) as never,
    );
  });

  it('opens as a labelled dialog with the advanced section collapsed', () => {
    renderSheet();

    expect(screen.getByRole('dialog')).toHaveAccessibleName('افزودن آدرس جدید');

    const toggle = screen.getByRole('button', { name: 'تنظیمات پیشرفته' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    const regionId = toggle.getAttribute('aria-controls');
    expect(regionId).toBeTruthy();
    expect(document.getElementById(regionId ?? '')).not.toBeNull();

    // Advanced controls exist but are hidden, so nothing has to be opened to submit.
    expect(screen.getByLabelText('عنوان آدرس')).not.toBeVisible();
    expect(screen.getByLabelText('کد پستی (اختیاری)')).not.toBeVisible();
  });

  it('applies the ADR §3.8 inputMode / autoComplete matrix', async () => {
    const user = userEvent.setup();
    renderSheet();

    const recipient = screen.getByLabelText('نام و نام خانوادگی گیرنده');
    expect(recipient).toHaveAttribute('autocomplete', 'name');
    expect(recipient).toHaveAttribute('inputmode', 'text');

    const addressLine = screen.getByLabelText('نشانی کامل');
    expect(addressLine.tagName).toBe('TEXTAREA');
    expect(addressLine).toHaveAttribute('autocomplete', 'address-line1');

    await user.click(screen.getByRole('button', { name: 'تنظیمات پیشرفته' }));

    const postal = screen.getByLabelText('کد پستی (اختیاری)');
    expect(postal).toHaveAttribute('inputmode', 'numeric');
    expect(postal).toHaveAttribute('autocomplete', 'postal-code');
    expect(postal).toHaveAttribute('maxlength', '10');
    expect(postal).toHaveAttribute('dir', 'ltr');
  });

  it('toggles the disclosure without persisting its state', async () => {
    const user = userEvent.setup();
    renderSheet();

    const toggle = screen.getByRole('button', { name: 'تنظیمات پیشرفته' });
    await user.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('عنوان آدرس')).toBeVisible();
    expect(screen.getByLabelText('کد پستی (اختیاری)')).toBeVisible();

    // The disclosure is local UI state only: it adds no storage key of its own.
    const keys = Array.from(
      { length: window.sessionStorage.length },
      (_, index) => window.sessionStorage.key(index) ?? '',
    );
    expect(keys.some((key) => /address|advanced|disclosure/i.test(key))).toBe(false);
    expect(window.localStorage.length).toBe(0);
  });

  // W5-2 — the contact phone is captured once, in the checkout «شماره تماس» step. The
  // address sheet must not render the field or the «شماره من» shortcut, and the body
  // it POSTs must not carry a `phone` member at all.
  it('no longer captures a contact phone (W5-2)', async () => {
    const user = userEvent.setup();
    renderSheet();

    expect(screen.queryByLabelText('شماره تماس گیرنده')).toBeNull();
    expect(screen.queryByRole('button', { name: 'شماره من' })).toBeNull();
    expect(document.getElementById('addr-phone')).toBeNull();

    await user.type(screen.getByLabelText('نام و نام خانوادگی گیرنده'), 'زهرا محمدی');
    await user.type(screen.getByLabelText('استان'), 'تهران');
    await user.type(screen.getByLabelText('شهر'), 'تهران');
    await user.type(screen.getByLabelText('نشانی کامل'), 'خیابان آزادی، کوچه ۱۲، پلاک ۵');

    await user.click(screen.getByRole('button', { name: 'ذخیره' }));

    expect(postMock).toHaveBeenCalledTimes(1);
    const init = postMock.mock.calls[0]?.[1] as unknown as { body?: object } | undefined;
    expect(init?.body).not.toHaveProperty('phone');
  });

  it('submits the address payload without phone, deriving the label when it is left blank', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    renderSheet(onSaved);

    await user.type(screen.getByLabelText('نام و نام خانوادگی گیرنده'), 'زهرا محمدی');
    await user.type(screen.getByLabelText('استان'), 'تهران');
    await user.type(screen.getByLabelText('شهر'), 'تهران');
    await user.type(screen.getByLabelText('نشانی کامل'), 'خیابان آزادی، کوچه ۱۲، پلاک ۵');
    await user.type(screen.getByLabelText('پلاک (اختیاری)'), '5');

    await user.click(screen.getByRole('button', { name: 'ذخیره' }));

    expect(postMock).toHaveBeenCalledTimes(1);
    const path = postMock.mock.calls[0]?.[0];
    const init = postMock.mock.calls[0]?.[1] as unknown as { body?: unknown } | undefined;
    expect(String(path)).toBe('/api/v1/storefront/{shopSlug}/addresses');
    expect(init?.body).toEqual({
      title: 'زهرا محمدی',
      recipientName: 'زهرا محمدی',
      province: 'تهران',
      city: 'تهران',
      addressLine: 'خیابان آزادی، کوچه ۱۲، پلاک ۵',
      plaque: '5',
      unit: null,
      postalCode: null,
      isDefault: true,
    });
    expect(init?.body).not.toHaveProperty('phone');
    expect(onSaved).toHaveBeenCalledWith(savedAddress);
  });
});
