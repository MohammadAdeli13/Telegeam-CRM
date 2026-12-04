import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeSharedPhone, requestContact } from '@/shared/lib/telegram';

/**
 * W5-3 — «شماره من» in the real client.
 *
 * `WebApp.requestContact(cb)` posts `web_app_request_phone` and the script calls
 * back as `cb(shared, webViewEvent)`. On a slow Android client the script's own
 * 3 s budget expires before the contact reaches its servers, so the payload
 * carries `status: 'sent'` and no phone at all. The number then only arrives
 * through stage 2 — the `getRequestedContact` custom method posted on
 * `window.Telegram.WebView` — or through the later `contactRequested` event.
 *
 * These tests pin that order: payload first, then the raw bridge, then the
 * event. One promise settles exactly once and unregisters both listeners.
 */

const INIT_DATA = 'query_id=AAH&auth_date=1733000000&hash=deadbeef';
const PHONE = '+989121234567';
/** The real stage-2 shape: a web-app query string whose `contact` member is JSON. */
const CONTACT_QUERY =
  'contact=%7B%22phone_number%22%3A%22%2B989121234567%22%7D&auth_date=1&hash=x';

type Listener = (...args: unknown[]) => void;
type ViewListener = (eventType: string, eventData?: unknown) => void;
type RequestContactCallback = (shared: boolean, payload?: unknown) => void;

function telegramBridge() {
  const appListeners = new Map<string, Listener>();
  const viewListeners = new Map<string, ViewListener>();

  const requestContactBridge = vi.fn();
  const postEvent = vi.fn();
  const appOnEvent = vi.fn((type: string, callback: Listener) => {
    appListeners.set(type, callback);
  });
  const appOffEvent = vi.fn((type: string, callback: Listener) => {
    if (appListeners.get(type) === callback) {
      appListeners.delete(type);
    }
  });
  const viewOnEvent = vi.fn((type: string, callback: ViewListener) => {
    viewListeners.set(type, callback);
  });
  const viewOffEvent = vi.fn((type: string, callback: ViewListener) => {
    if (viewListeners.get(type) === callback) {
      viewListeners.delete(type);
    }
  });

  window.Telegram = {
    WebApp: {
      initData: INIT_DATA,
      requestContact: requestContactBridge,
      onEvent: appOnEvent,
      offEvent: appOffEvent,
    },
    WebView: {
      postEvent,
      onEvent: viewOnEvent,
      offEvent: viewOffEvent,
    },
  };

  return {
    requestContactBridge,
    postEvent,
    appOffEvent,
    viewOffEvent,
    /** Answers the request synchronously, the way the script does. */
    answer(shared: boolean, payload?: unknown) {
      requestContactBridge.mockImplementation((callback: RequestContactCallback) => {
        callback(shared, payload);
      });
    },
    emitContactRequested(payload: unknown) {
      appListeners.get('contactRequested')?.(payload);
    },
    /** WebView listeners are called as `(eventType, eventData)` by the script. */
    emitCustomMethod(payload: unknown) {
      viewListeners.get('custom_method_invoked')?.('custom_method_invoked', payload);
    },
    lastRequest(): { req_id?: string; method?: string; params?: unknown } {
      const call = postEvent.mock.calls[0] as unknown[] | undefined;
      return (call?.[2] ?? {}) as { req_id?: string; method?: string; params?: unknown };
    },
    appListenerCount: () => appListeners.size,
    viewListenerCount: () => viewListeners.size,
  };
}

beforeEach(() => {
  delete window.Telegram;
});

afterEach(() => {
  delete window.Telegram;
  vi.useRealTimers();
});

describe('requestContact (W5-3)', () => {
  it('asks the WebView for the contact and resolves its query-string result', async () => {
    const bridge = telegramBridge();
    bridge.answer(true, { status: 'sent' });

    const pending = requestContact();

    const call = bridge.postEvent.mock.calls[0] as unknown[];
    expect(call[0]).toBe('web_app_invoke_custom_method');
    expect(call[1]).toBe(false);
    const request = bridge.lastRequest();
    expect(request.method).toBe('getRequestedContact');
    expect(request.params).toEqual({});
    expect(typeof request.req_id).toBe('string');
    expect(request.req_id).not.toBe('');

    bridge.emitCustomMethod({ req_id: request.req_id, result: CONTACT_QUERY });

    await expect(pending).resolves.toBe(PHONE);
    expect(bridge.viewOffEvent).toHaveBeenCalledWith('custom_method_invoked', expect.any(Function));
    expect(bridge.appOffEvent).toHaveBeenCalledWith('contactRequested', expect.any(Function));
    expect(bridge.viewListenerCount()).toBe(0);
    expect(bridge.appListenerCount()).toBe(0);
  });

  it('takes the phone straight from the payload and never posts stage 2', async () => {
    const bridge = telegramBridge();
    bridge.answer(true, {
      status: 'sent',
      responseUnsafe: { contact: { phone_number: PHONE } },
    });

    await expect(requestContact()).resolves.toBe(PHONE);
    expect(bridge.postEvent).not.toHaveBeenCalled();
    expect(bridge.viewListenerCount()).toBe(0);
    expect(bridge.appListenerCount()).toBe(0);
  });

  it('accepts a plain phone_number from an older client', async () => {
    const bridge = telegramBridge();
    bridge.answer(true, { phone_number: '0912 123 4567' });

    await expect(requestContact()).resolves.toBe(PHONE);
    expect(bridge.postEvent).not.toHaveBeenCalled();
  });

  it('parses a response string with the quotes still on it', async () => {
    const bridge = telegramBridge();
    bridge.answer(true, {
      status: 'sent',
      response: '"contact=%7B%22phone_number%22%3A%22%2B989121234567%22%7D&hash=x"',
    });

    await expect(requestContact()).resolves.toBe(PHONE);
    expect(bridge.postEvent).not.toHaveBeenCalled();
  });

  it('settles null on a declined share without ever posting stage 2', async () => {
    const bridge = telegramBridge();
    bridge.answer(false, { status: 'cancelled' });

    await expect(requestContact()).resolves.toBeNull();
    expect(bridge.postEvent).not.toHaveBeenCalled();
    expect(bridge.viewOffEvent).toHaveBeenCalledWith('custom_method_invoked', expect.any(Function));
    expect(bridge.appOffEvent).toHaveBeenCalledWith('contactRequested', expect.any(Function));
    expect(bridge.viewListenerCount()).toBe(0);
    expect(bridge.appListenerCount()).toBe(0);
  });

  it('fails at once when the matching req_id answers with an error', async () => {
    const bridge = telegramBridge();
    bridge.answer(true, { status: 'sent' });

    const pending = requestContact();
    bridge.emitCustomMethod({ req_id: bridge.lastRequest().req_id, error: 'CONTACT_UNAVAILABLE' });

    await expect(pending).resolves.toBeNull();
    expect(bridge.viewListenerCount()).toBe(0);
    expect(bridge.appListenerCount()).toBe(0);
  });

  it('retries the custom method and gives up at the 8 s budget', async () => {
    vi.useFakeTimers();
    const bridge = telegramBridge();
    bridge.answer(true, { status: 'sent' });

    const pending = requestContact();
    expect(bridge.postEvent).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(8_000);
    await expect(pending).resolves.toBeNull();

    const calls = bridge.postEvent.mock.calls.length;
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(bridge.viewListenerCount()).toBe(0);
    expect(bridge.appListenerCount()).toBe(0);

    // The retry interval is cleared with the promise: no further posts.
    vi.advanceTimersByTime(2_000);
    expect(bridge.postEvent.mock.calls.length).toBe(calls);
  });

  it('ignores a custom_method_invoked answer that belongs to another req_id', async () => {
    const bridge = telegramBridge();
    bridge.answer(true, { status: 'sent' });

    const pending = requestContact();
    bridge.emitCustomMethod({ req_id: 'somebody-else', result: CONTACT_QUERY });

    // Still waiting: the foreign answer was dropped.
    expect(bridge.viewListenerCount()).toBe(1);
    bridge.emitContactRequested({ status: 'cancelled' });

    await expect(pending).resolves.toBeNull();
    expect(bridge.viewListenerCount()).toBe(0);
    expect(bridge.appListenerCount()).toBe(0);
  });

  it('settles from the answer to an earlier retry post (B1)', async () => {
    vi.useFakeTimers();
    const bridge = telegramBridge();
    bridge.answer(true, { status: 'sent' });

    const pending = requestContact();
    expect(bridge.postEvent).toHaveBeenCalledTimes(1);
    const firstReqId = (bridge.postEvent.mock.calls[0]?.[2] as { req_id: string }).req_id;

    // Two retries go out while the native round-trip is still in flight…
    vi.advanceTimersByTime(600);
    expect(bridge.postEvent.mock.calls.length).toBeGreaterThanOrEqual(3);
    const laterReqId = (bridge.postEvent.mock.calls[1]?.[2] as { req_id: string }).req_id;
    expect(laterReqId).not.toBe(firstReqId);

    // …and an answer correlated to the FIRST post must still settle the promise: a single
    // mutable req_id dropped exactly this answer, which is the field symptom itself.
    bridge.emitCustomMethod({ req_id: firstReqId, result: CONTACT_QUERY });

    await expect(pending).resolves.toBe(PHONE);
    expect(bridge.viewListenerCount()).toBe(0);
    expect(bridge.appListenerCount()).toBe(0);
  });

  it('settles from the contactRequested event, the third source', async () => {
    const bridge = telegramBridge();
    // A client that never calls the callback still emits the event.
    bridge.requestContactBridge.mockImplementation(() => undefined);

    const pending = requestContact();
    bridge.emitContactRequested({
      status: 'sent',
      responseUnsafe: { contact: { phone_number: PHONE } },
    });

    await expect(pending).resolves.toBe(PHONE);
    expect(bridge.postEvent).not.toHaveBeenCalled();
    expect(bridge.appListenerCount()).toBe(0);
  });

  it('does not settle on a phone-less "sent" event and keeps waiting for the budget', async () => {
    vi.useFakeTimers();
    const bridge = telegramBridge();
    bridge.requestContactBridge.mockImplementation(() => undefined);

    const pending = requestContact();
    bridge.emitContactRequested({ status: 'sent', response: '' });

    // No number yet: both listeners are still armed.
    expect(bridge.appListenerCount()).toBe(1);
    expect(bridge.viewListenerCount()).toBe(1);

    vi.advanceTimersByTime(8_000);
    await expect(pending).resolves.toBeNull();
    expect(bridge.appListenerCount()).toBe(0);
  });

  it('never throws and stays null outside Telegram', async () => {
    delete window.Telegram;
    await expect(requestContact()).resolves.toBeNull();
  });
});

describe('normalizeSharedPhone (W4-3)', () => {
  it.each([
    ['+98 912 123 4567', PHONE],
    ['09121234567', PHONE],
    ['989121234567', PHONE],
    ['00989121234567', PHONE],
    ['912 123 4567', PHONE],
    ['۰۹۱۲۱۲۳۴۵۶۷', PHONE],
    ['(0912) 123-4567', PHONE],
  ])('maps %s to %s', (raw, expected) => {
    expect(normalizeSharedPhone(raw)).toBe(expected);
  });

  it('leaves a tail that is not the ten-digit mobile shape untouched', () => {
    // `98` + nine digits cannot be a +98 mobile number; reshaping it would emit a
    // 13-digit value the checkout then rejects.
    expect(normalizeSharedPhone('98912123456')).toBe('98912123456');
    expect(normalizeSharedPhone('009891212345')).toBe('009891212345');
  });

  it('returns a non-Iranian number trimmed, and null for an empty value', () => {
    expect(normalizeSharedPhone(' +44 20 7946 0958 ')).toBe('+44 20 7946 0958');
    expect(normalizeSharedPhone('   ')).toBeNull();
  });
});
