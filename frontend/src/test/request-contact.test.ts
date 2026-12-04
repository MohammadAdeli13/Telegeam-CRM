import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeSharedPhone, requestContact } from '@/shared/lib/telegram';

/**
 * W4-3 — «شماره من» in the real client.
 *
 * `requestContact` answers through the `contactRequested` event as often as
 * through the callback, and the event payload differs per client version:
 * `responseUnsafe.contact.phone_number` on recent ones, a raw query string
 * (`contact={"phone_number":"+98…"}`) on older ones. One promise settles from
 * whichever arrives first, then releases the listener and the 60 s timer.
 */

const INIT_DATA = 'query_id=AAH&auth_date=1733000000&hash=deadbeef';

type ContactListener = (payload?: unknown) => void;

function contactBridge() {
  const listeners = new Map<string, ContactListener>();
  const onEvent = vi.fn((type: string, callback: ContactListener) => {
    listeners.set(type, callback);
  });
  const offEvent = vi.fn((type: string, callback: ContactListener) => {
    if (listeners.get(type) === callback) {
      listeners.delete(type);
    }
  });
  const requestContactBridge = vi.fn();

  window.Telegram = {
    WebApp: {
      initData: INIT_DATA,
      requestContact: requestContactBridge,
      onEvent,
      offEvent,
    },
  };

  return {
    requestContactBridge,
    onEvent,
    offEvent,
    emit(payload: unknown) {
      listeners.get('contactRequested')?.(payload);
    },
    listenerCount() {
      return listeners.size;
    },
  };
}

beforeEach(() => {
  delete window.Telegram;
});

afterEach(() => {
  delete window.Telegram;
});

describe('requestContact (W4-3)', () => {
  it('resolves from the callback and normalizes the number to +98', async () => {
    const bridge = contactBridge();
    bridge.requestContactBridge.mockImplementation(
      (callback: (shared: boolean, contact?: { phone_number?: string }) => void) => {
        callback(true, { phone_number: '0912 345 6789' });
      },
    );

    await expect(requestContact()).resolves.toBe('+989123456789');
    expect(bridge.onEvent).toHaveBeenCalledWith('contactRequested', expect.any(Function));
    // Settled through the callback: the event listener is released again.
    expect(bridge.offEvent).toHaveBeenCalledWith('contactRequested', expect.any(Function));
    expect(bridge.listenerCount()).toBe(0);
  });

  it('resolves from responseUnsafe when the callback never fires', async () => {
    const bridge = contactBridge();
    const pending = requestContact();

    bridge.emit({
      status: 'sent',
      responseUnsafe: { contact: { phone_number: '+98 912 345 6789' } },
    });

    await expect(pending).resolves.toBe('+989123456789');
    expect(bridge.listenerCount()).toBe(0);
  });

  it('parses the raw query-string response when the client sends no responseUnsafe', async () => {
    const bridge = contactBridge();
    const pending = requestContact();

    bridge.emit({
      status: 'sent',
      response: 'contact=%7B%22phone_number%22%3A%22%2B989123456789%22%7D',
    });

    await expect(pending).resolves.toBe('+989123456789');
  });

  it('parses a raw-JSON response and an unencoded contact value', async () => {
    const jsonBridge = contactBridge();
    const first = requestContact();
    jsonBridge.emit({ status: 'sent', response: '{"phone_number":"+989123456789"}' });
    await expect(first).resolves.toBe('+989123456789');

    const formBridge = contactBridge();
    const second = requestContact();
    formBridge.emit({ status: 'sent', response: 'contact={"phone_number":"+98 912 345 6789"}' });
    await expect(second).resolves.toBe('+989123456789');
  });

  it('settles immediately when the callback reports a declined share', async () => {
    const bridge = contactBridge();
    bridge.requestContactBridge.mockImplementation(
      (callback: (shared: boolean, contact?: { phone_number?: string }) => void) => {
        callback(false, undefined);
      },
    );

    // A decline must not wait for the 60 s budget: the caller shows its hint now.
    await expect(requestContact()).resolves.toBeNull();
    expect(bridge.listenerCount()).toBe(0);
  });

  it('resolves null when the user cancels the request', async () => {
    const bridge = contactBridge();
    const pending = requestContact();

    bridge.emit({ status: 'cancelled' });

    await expect(pending).resolves.toBeNull();
    expect(bridge.listenerCount()).toBe(0);
  });

  it('resolves null when the event carries no number at all', async () => {
    const bridge = contactBridge();
    const pending = requestContact();

    bridge.emit({ status: 'sent', response: '' });

    // No number → the promise stays open for the rest of the event/budget window.
    expect(bridge.listenerCount()).toBe(1);
    bridge.emit({ status: 'cancelled' });
    await expect(pending).resolves.toBeNull();
  });

  it('never throws and stays null outside Telegram', async () => {
    delete window.Telegram;
    await expect(requestContact()).resolves.toBeNull();
  });
});

describe('normalizeSharedPhone (W4-3)', () => {
  it.each([
    ['+98 912 345 6789', '+989123456789'],
    ['09123456789', '+989123456789'],
    ['989123456789', '+989123456789'],
    ['00989123456789', '+989123456789'],
    ['912 345 6789', '+989123456789'],
    ['۰۹۱۲۳۴۵۶۷۸۹', '+989123456789'],
    ['(0912) 345-6789', '+989123456789'],
  ])('maps %s to %s', (raw, expected) => {
    expect(normalizeSharedPhone(raw)).toBe(expected);
  });

  it('leaves a tail that is not the ten-digit mobile shape untouched', () => {
    // `98` + nine digits cannot be a +98 mobile number; reshaping it would emit a
    // 13-digit value the checkout then rejects.
    expect(normalizeSharedPhone('98912345678')).toBe('98912345678');
    expect(normalizeSharedPhone('009891234567')).toBe('009891234567');
  });

  it('returns a non-Iranian number trimmed, and null for an empty value', () => {
    expect(normalizeSharedPhone(' +44 20 7946 0958 ')).toBe('+44 20 7946 0958');
    expect(normalizeSharedPhone('   ')).toBeNull();
  });
});
