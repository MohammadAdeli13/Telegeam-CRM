import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { ShippingMethodModal } from '@/features/merchant/ShippingMethodModal';
import { problemMessage } from '@/shared/api/client';
import i18n, { setAppLanguage } from '@/shared/lib/i18n';

/**
 * D-C5-8 — safe error copy.
 *
 * The server's problem `detail`/`title` is English, unlocalized and can leak
 * internals, so it must never become visible text. `problemMessage` maps an
 * allow-listed `code` to `errors.<code>` and everything else to the localized
 * `app.errorGeneric`. The one remaining place the raw string may appear is the
 * `data-error-detail` diagnostics attribute.
 */
const RAW_DETAIL = 'The slug x is already in use.';

const { postMock } = vi.hoisted(() => ({ postMock: vi.fn() }));

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      ...actual.apiClient,
      POST: postMock,
    },
  };
});

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

const t = (key: string) => i18n.t(key);

/** Every allow-listed code, with the exact locale copy the UI must show. */
const ALLOWED: Array<[string, string, string]> = [
  ['slug_taken', 'That address is already in use.', 'این نشانی قبلاً استفاده شده است.'],
  [
    'shop_limit_reached',
    'Each Telegram account can create up to 10 shops.',
    'هر حساب تلگرام حداکثر می‌تواند ۱۰ فروشگاه بسازد.',
  ],
  [
    'concurrency_conflict',
    'This item was changed by another session. The list was refreshed.',
    'این مورد هم‌زمان توسط کاربر دیگری تغییر کرد؛ فهرست به‌روزرسانی شد.',
  ],
  ['insufficient_stock', 'Not enough stock.', 'موجودی کافی نیست.'],
  ['invalid_status_transition', 'That status change is not allowed.', 'این تغییر وضعیت مجاز نیست.'],
  ['forbidden', 'You do not have permission to do this.', 'اجازهٔ انجام این کار را ندارید.'],
  ['tenant_isolation_violation', 'You do not have access to this shop.', 'دسترسی به این فروشگاه مجاز نیست.'],
  [
    'file_read_failed',
    'The image could not be read on this device. Choose another image or save it again.',
    'خواندن فایل تصویر روی دستگاه ممکن نشد. تصویر دیگری انتخاب کنید یا آن را دوباره ذخیره کنید.',
  ],
  [
    'unsupported_media_type',
    'This image format is not supported. Use JPG, PNG, or WebP.',
    'فرمت تصویر پشتیبانی نمی‌شود. از JPG، PNG یا WebP استفاده کنید.',
  ],
];

describe('problemMessage — allow-listed codes only', () => {
  it.each(ALLOWED)('%s renders its localized copy in both locales', async (code, en, fa) => {
    await i18n.changeLanguage('en');
    expect(problemMessage({ code, detail: RAW_DETAIL }, t)).toBe(en);
    await i18n.changeLanguage('fa');
    expect(problemMessage({ code, detail: RAW_DETAIL }, t)).toBe(fa);
  });

  it('falls back to the localized generic string for an unmapped code', async () => {
    await i18n.changeLanguage('fa');
    expect(problemMessage({ code: 'some_unmapped_code', detail: RAW_DETAIL }, t)).toBe(
      t('app.errorGeneric'),
    );
    expect(problemMessage({ detail: RAW_DETAIL, title: 'Raw title' }, t)).toBe(t('app.errorGeneric'));
    expect(problemMessage(null, t)).toBe(t('app.errorGeneric'));
  });

  it('honours a caller-supplied fallback key', async () => {
    await i18n.changeLanguage('en');
    expect(problemMessage({ code: 'unmapped' }, t, 'app.errorTitle')).toBe('Something went wrong');
  });
});

describe('the rendered surface shows localized copy, never the raw detail', () => {
  beforeEach(async () => {
    postMock.mockReset();
    postMock.mockResolvedValue({ error: { code: 'slug_taken', detail: RAW_DETAIL } });
    await i18n.changeLanguage('en');
    setAppLanguage('en');
  });

  it('renders errors.slug_taken in the sheet and keeps the detail in data-error-detail', async () => {
    const user = userEvent.setup();
    render(
      <AppProviders telegram={browserTelegramEnv}>
        <ShippingMethodModal tenantKey="noor-gallery" currency="IRT" editing={null} onClose={() => {}} />
      </AppProviders>,
    );

    await user.type(await screen.findByLabelText('Method name'), 'Courier');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    const banner = await screen.findByText('That address is already in use.');
    expect(document.body.textContent ?? '').not.toContain(RAW_DETAIL);
    expect(document.body.textContent ?? '').not.toContain('slug x');
    // Diagnostics stay available, just not as visible text.
    expect(banner).toHaveAttribute('data-error-detail', RAW_DETAIL);
  });
});
