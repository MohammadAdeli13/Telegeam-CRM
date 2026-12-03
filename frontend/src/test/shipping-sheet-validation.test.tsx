import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppProviders } from '@/app/providers';
import { ShippingMethodModal } from '@/features/merchant/ShippingMethodModal';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * M5 (qa-review chunk 5): `freeAboveAmount` used to set `aria-invalid` and render nothing,
 * so typing `abc` invalidated the form with no visible reason. The field now owns an inline
 * error element and an `aria-describedby` link to it.
 */
const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

describe('shipping method sheet — invalid free-above amount is announced', () => {
  beforeEach(() => {
    setAppLanguage('en');
  });

  it('shows a described error instead of silently blocking submit', async () => {
    const user = userEvent.setup();
    render(
      <AppProviders telegram={browserTelegramEnv}>
        <ShippingMethodModal tenantKey="noor-gallery" currency="IRT" editing={null} onClose={() => {}} />
      </AppProviders>,
    );

    const field = await screen.findByLabelText(/Free shipping over/);
    expect(field).toHaveAttribute('aria-invalid', 'false');
    expect(field).not.toHaveAttribute('aria-describedby');

    await user.type(field, 'abc');
    await user.type(screen.getByLabelText('Method name'), 'Courier');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    const error = await screen.findByText(
      'Free-above amount must be a valid non-negative number.',
    );
    expect(error).toHaveAttribute('id', 'ship-free-above-error');
    expect(error).toHaveAttribute('role', 'status');
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
    expect(field).toHaveAttribute('aria-describedby', 'ship-free-above-error');
    expect(screen.getByLabelText('Method name')).not.toHaveAttribute('aria-invalid', 'true');
  });
});
