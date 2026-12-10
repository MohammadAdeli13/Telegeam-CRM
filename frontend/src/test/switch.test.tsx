import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Switch } from '@/shared/ui/switch';

/**
 * P2-3 — the switch contract.
 *
 * The checked thumb must be the WHITE fill label (`--primary-foreground`) on
 * the accent track — never a dark dot on a light accent. The theme engine now
 * guarantees that pair (`telegram-theme-engine.test.ts` pins
 * `primary-foreground === #ffffff` and `primary-foreground/primary >= 4.5:1`
 * for every palette in the matrix), and this suite pins the class wiring.
 */
function renderSwitch(props: Partial<Parameters<typeof Switch>[0]> = {}) {
  return render(
    <Switch checked={false} onCheckedChange={vi.fn()} ariaLabel="کد فعال باشد" {...props} />,
  );
}

describe('Switch (P2-3)', () => {
  it('is a real switch with keyboard activation', async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    renderSwitch({ onCheckedChange });

    const control = screen.getByRole('switch', { name: 'کد فعال باشد' });
    expect(control).toHaveAttribute('aria-checked', 'false');
    expect(control.tagName).toBe('BUTTON');

    await user.click(control);
    expect(onCheckedChange).toHaveBeenNthCalledWith(1, true);
    await user.keyboard(' ');
    expect(onCheckedChange).toHaveBeenNthCalledWith(2, true);
    expect(onCheckedChange).toHaveBeenCalledTimes(2);
  });

  it('paints the checked thumb with the white fill label on the accent track', () => {
    renderSwitch({ checked: true });

    const control = screen.getByRole('switch', { name: 'کد فعال باشد' });
    expect(control).toHaveAttribute('aria-checked', 'true');
    const track = control.firstElementChild as HTMLElement;
    const thumb = track.firstElementChild as HTMLElement;
    // P2-3 — light thumb on the coloured track, both from semantic tokens.
    expect(thumb).toHaveClass('bg-primary-foreground');
    expect(track).toHaveClass('bg-primary');
  });

  it('paints the unchecked thumb on the muted track', () => {
    renderSwitch({ checked: false });

    const control = screen.getByRole('switch', { name: 'کد فعال باشد' });
    const track = control.firstElementChild as HTMLElement;
    const thumb = track.firstElementChild as HTMLElement;
    expect(thumb).toHaveClass('bg-card');
    expect(track).toHaveClass('bg-muted');
  });

  it('stays a 44px touch target and honours disabled', () => {
    renderSwitch({ disabled: true });
    const control = screen.getByRole('switch', { name: 'کد فعال باشد' });
    expect(control).toHaveClass('min-h-11');
    expect(control).toHaveClass('min-w-11');
    expect(control).toBeDisabled();
  });
});
