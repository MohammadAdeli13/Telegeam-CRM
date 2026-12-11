import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CustomerAddressModal } from '@/features/storefront/CustomerAddressModal';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import type { components } from '@/types/api';

/**
 * Wave 2A — customer address form (`TASKS.md` row 2.5; ADR-0004 §3.8).
 *
 * The form now lives in a `BottomSheet`, keeps the six primary fields visible and
 * moves the address label, unit, postal code and the default flag into a collapsed
 * «تنظیمات پیشرفته» disclosure that is never persisted. Field names, validation
 * rules and the submit payload are unchanged.
 *
 * v0.3.5-a F1-4 replaced the two free-text province/city inputs with the shared
 * searchable picker. The request body is untouched: the picker hands back the plain
 * province/city *names*, never an id.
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
const patchMock = vi.mocked(apiClient.PATCH);

type SavedAddress = components['schemas']['CustomerAddressDto'];

const savedAddress: SavedAddress = {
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
  createdAt: '2026-01-05T10:00:00Z',
  updatedAt: '2026-01-05T10:00:00Z',
};

function renderSheet(onSaved = vi.fn(), editing: SavedAddress | null = null) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <CustomerAddressModal
        shopSlug="demo-shop"
        editing={editing}
        onSaved={onSaved}
        onClose={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

/** Province/city are searchable comboboxes: open, type, click the row. */
async function chooseOption(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
  text: string,
): Promise<void> {
  const input = screen.getByLabelText(label);
  await user.click(input);
  await user.type(input, text);
  const options = await screen.findAllByRole('option');
  const match = options.find((option) => option.textContent?.includes(text));
  if (!match) {
    throw new Error(`no "${label}" option matching "${text}"`);
  }
  await user.click(match);
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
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
    await chooseOption(user, 'استان', 'تهران');
    await chooseOption(user, 'شهر', 'تهران');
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
    await chooseOption(user, 'استان', 'تهران');
    await chooseOption(user, 'شهر', 'تهران');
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

  it('offers the selected province’s cities only and clears a city from another province', async () => {
    const user = userEvent.setup();
    renderSheet();

    // No province yet ⇒ the city picker is disabled and says why.
    const cityInput = screen.getByLabelText('شهر');
    expect(cityInput).toBeDisabled();
    expect(screen.getByText('ابتدا استان را انتخاب کنید')).toBeInTheDocument();

    await chooseOption(user, 'استان', 'تهران');
    await chooseOption(user, 'شهر', 'تهران');
    expect(cityInput).toHaveValue('تهران');

    // A city outside the newly chosen province cannot survive the switch.
    await chooseOption(user, 'استان', 'فارس');
    expect(screen.getByLabelText('شهر')).toHaveValue('');

    const farsCities = screen.getByLabelText('شهر');
    await user.click(farsCities);
    const list = await screen.findByRole('listbox');
    expect(within(list).getByText('شیراز')).toBeInTheDocument();
    expect(within(list).queryByText('تهران')).toBeNull();
  });

  // F1-4 — an address stored before the location table existed (or typed elsewhere)
  // must stay visible and selected while editing; it is only replaced on an explicit
  // choice, and the POST keeps sending the plain legacy strings.
  it('keeps a legacy province/city visible and submits it unchanged', async () => {
    const user = userEvent.setup();
    patchMock.mockReset();
    patchMock.mockImplementation(
      async () => ({ data: savedAddress, response: new Response() }) as never,
    );
    renderSheet(vi.fn(), { ...savedAddress, province: 'Tehran', city: 'Tehran' });

    expect(screen.getByLabelText('استان')).toHaveValue('Tehran');
    expect(screen.getByLabelText('شهر')).toHaveValue('Tehran');

    await user.click(screen.getByRole('button', { name: 'ذخیره' }));

    const init = patchMock.mock.calls[0]?.[1] as unknown as {
      body?: Record<string, unknown>;
    };
    expect(init?.body).toMatchObject({ province: 'Tehran', city: 'Tehran' });
  });

  it('drops a legacy city when its province is cleared', async () => {
    const user = userEvent.setup();
    renderSheet(vi.fn(), { ...savedAddress, province: 'Tehran', city: 'Tehran' });

    await user.click(screen.getByRole('button', { name: 'پاک کردن استان' }));

    expect(screen.getByLabelText('استان')).toHaveValue('');
    expect(screen.getByLabelText('شهر')).toHaveValue('');
    expect(screen.getByLabelText('شهر')).toBeDisabled();
  });
});
