import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationPreferencesCard } from '@/features/storefront/NotificationPreferencesCard';
import { setAppLanguage } from '@/shared/lib/i18n';
import '@/shared/lib/i18n';
import '@/shared/lib/i18n-v060';

/**
 * v0.6.0 F2b §5.3 — the buyer's promotional-message opt-out.
 *
 * The switch is bound to `GET/PATCH /storefront/{shopSlug}/notification-preferences`,
 * whose wire field is the *opt-out* (`marketingOptOut`), while the visible and
 * announced state is “receive”. The three things that can silently break are all
 * pinned here: the optimistic flip (a mobile switch must not wait for a round trip),
 * the rollback when the write fails (a switch that stays flipped after a failed
 * save lies), and the public-web case (a browser visitor has no Telegram identity,
 * so the card must not even ask).
 */
const telegramState = vi.hoisted(() => ({ inside: true }));

vi.mock('@/shared/lib/telegram', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/lib/telegram')>();
  return {
    ...actual,
    isInsideTelegram: () => telegramState.inside,
    triggerHaptic: vi.fn(),
  };
});

const SHOP = 'nika';
const PREFERENCES_PATH = `/api/v1/storefront/${SHOP}/notification-preferences`;

interface Call {
  method: string;
  url: string;
  body: string | null;
}

const calls: Call[] = [];
let handler: (call: Call) => Promise<Response> | Response = () =>
  new Response(JSON.stringify({ marketingOptOut: false }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const call: Call = {
    method: init?.method ?? 'GET',
    url,
    body: typeof init?.body === 'string' ? init.body : null,
  };
  calls.push(call);
  return handler(call);
});

function renderCard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <NotificationPreferencesCard shopSlug={SHOP} />
    </QueryClientProvider>,
  );
}

/** A PATCH that stays in flight until the test releases it. */
function deferred() {
  let release: (response: Response) => void = () => {};
  const promise = new Promise<Response>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

beforeEach(() => {
  setAppLanguage('en');
  telegramState.inside = true;
  calls.length = 0;
  fetchMock.mockClear();
  handler = () =>
    new Response(JSON.stringify({ marketingOptOut: false }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('buyer notification preferences', () => {
  it('flips optimistically, keeps the exact PATCH payload and confirms through a status', async () => {
    const user = userEvent.setup();
    const gate = deferred();
    handler = (call) =>
      call.method === 'PATCH'
        ? gate.promise
        : new Response(JSON.stringify({ marketingOptOut: false }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });

    renderCard();

    const toggle = await screen.findByRole('switch', {
      name: 'Receive messages and discounts from this shop',
    });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('status')).toHaveTextContent(
      'You get promotional messages from this shop.',
    );

    await user.click(toggle);

    // Optimistic: the announced state changes before the server answers.
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    await waitFor(() => expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1));
    const patch = calls.find((call) => call.method === 'PATCH');
    expect(patch?.url).toContain(PREFERENCES_PATH);
    expect(JSON.parse(patch?.body ?? '{}')).toEqual({ marketingOptOut: true });

    gate.release(
      new Response(JSON.stringify({ marketingOptOut: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await waitFor(() =>
      expect(toggle).toHaveAttribute('aria-checked', 'false'),
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'You no longer get promotional messages from this shop.',
    );
  });

  it('rolls back to the server value and announces the failure when the save dies', async () => {
    const user = userEvent.setup();
    handler = (call) =>
      call.method === 'PATCH'
        ? new Response(JSON.stringify({ code: 'storefront_notification_preferences_failed' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          })
        : new Response(JSON.stringify({ marketingOptOut: false }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });

    renderCard();

    const toggle = await screen.findByRole('switch', {
      name: 'Receive messages and discounts from this shop',
    });
    await user.click(toggle);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The setting was not saved. Try again.',
    );
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
  });

  it('always tells the buyer that order messages still arrive', async () => {
    renderCard();

    expect(
      await screen.findByText(
        'Order updates always arrive. Turning this off only stops promotional messages.',
      ),
    ).toBeInTheDocument();
  });

  it('renders nothing and asks the server nothing for a public-web visitor', async () => {
    telegramState.inside = false;
    const { container } = renderCard();

    await waitFor(() => expect(fetchMock).not.toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    expect(calls).toHaveLength(0);
  });
});
