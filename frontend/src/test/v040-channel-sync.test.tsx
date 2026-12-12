import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { ChannelConnectionPanel } from '@/features/merchant/ChannelConnectionPanel';
import { ChannelPublishPanel } from '@/features/merchant/ChannelPublishPanel';
import { MerchantChannelDraftsPage } from '@/features/merchant/MerchantChannelDraftsPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import { setAppLanguage } from '@/shared/lib/i18n';
import '@/shared/lib/i18n';
import type { components } from '@/types/api';

/**
 * v0.4.0 §2.10 (F2) — channel ingestion and publishing, against a mocked typed client.
 *
 * The assertions are user-facing: which control exists, what a rejected connect says,
 * what the completion report shows when the endpoint answers a *partial* success, and
 * that a queued publish is never presented as a delivered one. The request side is
 * asserted on its contract (`ids`, `sourceId`/`targetId`, `Idempotency-Key`) because
 * that is what makes a retry safe.
 */

type RouteResult = { data?: unknown; error?: unknown; status?: number; deferred?: Promise<unknown> };

const routes = vi.hoisted(() => ({
  get: {} as Record<string, RouteResult>,
  post: {} as Record<string, RouteResult>,
  patch: {} as Record<string, RouteResult>,
  del: {} as Record<string, RouteResult>,
}));

/** Recorded `[path, init]` pairs — the typed client's own `mock.calls` is unusable here. */
const calls = vi.hoisted(() => ({
  get: [] as Array<[string, unknown]>,
  post: [] as Array<[string, unknown]>,
  patch: [] as Array<[string, unknown]>,
  del: [] as Array<[string, unknown]>,
}));

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  const answer =
    (verb: keyof typeof routes) => async (path: string, init?: unknown) => {
      calls[verb].push([path, init]);
      const entry = routes[verb][path] ?? {};
      const failed = entry.error !== undefined;
      const data = entry.deferred ? await entry.deferred : (entry.data ?? null);
      return {
        data,
        error: entry.error ?? null,
        response: { status: entry.status ?? (failed ? 400 : 200), headers: { get: () => null } },
      };
    };
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(answer('get')),
      POST: vi.fn(answer('post')),
      PATCH: vi.fn(answer('patch')),
      PUT: vi.fn(async () => ({ data: null, error: null, response: { status: 200 } })),
      DELETE: vi.fn(answer('del')),
    },
  };
});

const get = vi.mocked(apiClient.GET);
const post = vi.mocked(apiClient.POST);
const patch = vi.mocked(apiClient.PATCH);
const del = vi.mocked(apiClient.DELETE);

const FEATURES = '/api/v1/merchant/features';
const CHANNEL = '/api/v1/merchant/channel';
const DRAFTS = '/api/v1/merchant/channel/drafts';
const DRAFT = '/api/v1/merchant/channel/drafts/{id}';
const COMPLETE = '/api/v1/merchant/channel/drafts/complete';
const MERGE = '/api/v1/merchant/channel/drafts/merge';
const CATEGORIES = '/api/v1/merchant/categories';
const POSTS = '/api/v1/merchant/channel/posts';
const PUBLISH = '/api/v1/merchant/channel/posts/publish';

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

const tenant = {
  id: '00000000-0000-0000-0000-000000000002',
  slug: 'noor-gallery',
  name: 'Noor Gallery',
  role: 'MerchantOwner',
  defaultLanguage: 'en',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: null,
};

const session = {
  accessToken: 'header.payload.signature-for-tests',
  expiresAt: '2099-01-01T00:00:00Z',
  user: {
    id: '00000000-0000-0000-0000-000000000001',
    telegramUserId: 1001,
    username: 'noor',
    firstName: 'Noor',
    lastName: null,
    languageCode: 'en',
  },
  tenants: [tenant],
  activeTenant: tenant,
};

const FUTURE = '2099-01-01T00:00:00Z';
const PAST = '2020-01-01T00:00:00Z';

const readyDraft: components['schemas']['ChannelDraftListItemDto'] = {
  id: 'draft-ready-0001',
  status: 'ready',
  title: 'Ceramic mug set',
  price: 250000,
  captionPreview: 'Handmade stoneware, six pieces.',
  mediaCount: 4,
  duplicateOfProductId: null,
  firstMessageId: 41,
  createdAt: '2026-12-01T10:00:00Z',
  expiresAt: FUTURE,
};

const expiredDraft: components['schemas']['ChannelDraftListItemDto'] = {
  ...readyDraft,
  id: 'draft-expired-0002',
  status: 'expired',
  title: 'Old bowl',
  expiresAt: PAST,
};

const collectingDraft: components['schemas']['ChannelDraftListItemDto'] = {
  ...readyDraft,
  id: 'draft-collecting-0003',
  status: 'collecting',
  title: 'Album still arriving',
  duplicateOfProductId: 'product-0001',
};

const postState: components['schemas']['ChannelPostStateDto'] = {
  productId: 'product-0001',
  chatId: '-1001234567890',
  messageIds: [7, 8],
  status: 'published',
  publishedRevision: 3,
  captionHash: 'abc',
  lastError: null,
  updatedAt: '2026-12-02T09:00:00Z',
};

function flags(overrides: Record<string, boolean> = {}) {
  return {
    flags: {
      'channel.ingestion': false,
      'channel.publishing': false,
      'channel.captionSync': false,
      ...overrides,
    },
  };
}

function renderPage(path = '/merchant/channel/drafts') {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={[path]}>
        <MerchantChannelDraftsPage />
      </MemoryRouter>
    </AppProviders>,
  );
}

function renderSettingsPanel() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter>
        <ChannelConnectionPanel />
      </MemoryRouter>
    </AppProviders>,
  );
}

function renderPublishPanel() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter>
        <ChannelPublishPanel productId="product-0001" />
      </MemoryRouter>
    </AppProviders>,
  );
}

/** ConfirmDialog renders `role="dialog"`; the review sheet shares that role, so match on title. */
async function findConfirmDialog(title: string) {
  const dialogs = await screen.findAllByRole('dialog');
  const match = dialogs.find((dialog) => within(dialog).queryByText(title));
  if (!match) {
    throw new Error(`confirm dialog "${title}" did not open`);
  }
  return match;
}

/** A promise the test resolves by hand, so the loading state is observable. */
function defer<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve: (value: T) => resolve(value) };
}

function nth<T>(list: T[], index: number): T {
  const item = list[index];
  if (item === undefined) {
    throw new Error(`expected at least ${index + 1} matching elements, found ${list.length}`);
  }
  return item;
}

beforeEach(() => {
  for (const verb of Object.values(routes)) {
    for (const key of Object.keys(verb)) {
      delete verb[key];
    }
  }
  get.mockClear();
  post.mockClear();
  patch.mockClear();
  del.mockClear();
  for (const list of Object.values(calls)) {
    list.length = 0;
  }
  setAppLanguage('en');
  clearSession();
  setSession(session as never);
  routes.get[FEATURES] = { data: flags({ 'channel.ingestion': true }) };
});

afterEach(() => {
  clearSession();
});

describe('channel drafts inbox', () => {
  it('shows the loading skeleton first and the empty state once the page is empty', async () => {
    const gate = defer<{ items: unknown[]; nextCursor: null }>();
    routes.get[DRAFTS] = { deferred: gate.promise };
    renderPage();

    expect(await screen.findByRole('status')).toBeInTheDocument();

    gate.resolve({ items: [], nextCursor: null });
    expect(
      await screen.findByText('No drafts yet. Post an album in the linked channel.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('renders a ready draft with its TTL, media count and duplicate link', async () => {
    routes.get[DRAFTS] = {
      data: { items: [readyDraft, collectingDraft], nextCursor: null },
    };
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Ceramic mug set' })).toBeInTheDocument();
    const cards = screen.getAllByRole('listitem');
    const readyCard = nth(cards, 0);
    const collectingCard = nth(cards, 1);

    expect(within(readyCard).getByText('Ready')).toBeInTheDocument();
    expect(within(readyCard).getByText(/Kept for/)).toBeInTheDocument();
    expect(within(readyCard).getByText(/4 media files/)).toBeInTheDocument();

    // A collecting draft cannot be completed and says why.
    expect(within(collectingCard).getByText('Collecting')).toBeInTheDocument();
    expect(
      within(collectingCard).getByText(
        'Still collecting: the album is not finished, so it cannot be completed yet.',
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);

    // The duplicate badge deep-links to the product that already exists.
    const duplicate = within(collectingCard).getByRole('link', { name: 'Already a product' });
    expect(duplicate).toHaveAttribute('href', '/merchant/products?product=product-0001');
  });

  it('renders an expired draft read-only with the destructive TTL colour', async () => {
    routes.get[DRAFTS] = { data: { items: [expiredDraft], nextCursor: null } };
    renderPage();

    const ttl = await screen.findByText(/Kept for/);
    expect(ttl.className).toContain('text-destructive');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled();
  });

  it('asks the API for the status filter that lives in the URL', async () => {
    routes.get[DRAFTS] = { data: { items: [], nextCursor: null } };
    renderPage('/merchant/channel/drafts?status=collecting');

    await waitFor(() => expect(calls.get.some(([path]) => path === DRAFTS)).toBe(true));
    const call = calls.get.find(([path]) => path === DRAFTS);
    expect(call?.[1]).toMatchObject({ params: { query: { status: 'collecting' } } });
  });

  it('completes the selected drafts and renders the partial report per draft', async () => {
    routes.get[DRAFTS] = { data: { items: [readyDraft], nextCursor: null } };
    routes.post[COMPLETE] = {
      data: {
        completed: [{ draftId: readyDraft.id, productId: 'product-0009' }],
        failed: [{ draftId: 'draft-other-0004', errorCode: 'draft_category_required' }],
      },
    };
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Complete selected' }));

    await waitFor(() => expect(calls.post.some(([path]) => path === COMPLETE)).toBe(true));
    const call = calls.post.find(([path]) => path === COMPLETE);
    expect(call?.[1]).toMatchObject({ body: { ids: [readyDraft.id] } });

    expect(await screen.findByText('1 completed into products')).toBeInTheDocument();
    expect(screen.getByText('1 could not be completed')).toBeInTheDocument();
    // The failure is explained in the merchant's language, not echoed as a bare code.
    expect(
      screen.getByText('Choose a category before completing the draft.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open product' })).toHaveAttribute(
      'href',
      '/merchant/products?product=product-0009',
    );
  });

  it('reports a loading failure with a retry action', async () => {
    routes.get[DRAFTS] = { error: { code: 'feature_disabled' }, status: 403 };
    renderPage();

    expect(await screen.findByText('The channel link could not be loaded.')).toBeInTheDocument();
  });

  it('merges two drafts from the review sheet after confirmation', async () => {
    routes.get[DRAFTS] = { data: { items: [readyDraft, collectingDraft], nextCursor: null } };
    routes.get[DRAFT] = {
      data: {
        id: readyDraft.id,
        sessionId: 'session-1',
        status: 'ready',
        mediaGroupId: null,
        sourceChatId: '-1001234567890',
        sourceMessageIds: [41],
        caption: 'Handmade stoneware, six pieces.',
        title: 'Ceramic mug set',
        price: 250000,
        description: null,
        categoryId: null,
        media: [{ kind: 'photo', position: 0, stored: true, error: null }],
        duplicateOfProductId: null,
        duplicateOfDraftId: null,
        productId: null,
        createdAt: '2026-12-01T10:00:00Z',
        expiresAt: FUTURE,
      },
    };
    routes.get[CATEGORIES] = { data: { items: [] } };
    routes.post[MERGE] = { data: { id: collectingDraft.id } };

    const user = userEvent.setup();
    renderPage();

    await user.click(nth(await screen.findAllByRole('button', { name: 'Review' }), 0));
    const dialog = nth(await screen.findAllByRole('dialog'), 0);

    await user.selectOptions(within(dialog).getByLabelText('Merge into'), collectingDraft.id);
    await user.click(within(dialog).getByRole('button', { name: 'Merge drafts' }));
    const confirm = await findConfirmDialog('Merge these two drafts?');
    await user.click(within(confirm).getByRole('button', { name: 'Merge drafts' }));

    await waitFor(() => expect(calls.post.some(([path]) => path === MERGE)).toBe(true));
    const call = calls.post.find(([path]) => path === MERGE);
    expect(call?.[1]).toMatchObject({
      body: { sourceId: readyDraft.id, targetId: collectingDraft.id },
    });
  });
});

describe('channel connection panel', () => {
  it('stays hidden when channel ingestion is off', () => {
    routes.get[FEATURES] = { data: flags() };
    renderSettingsPanel();

    expect(screen.queryByRole('button', { name: 'Connect channel' })).not.toBeInTheDocument();
  });

  it('surfaces channel_permission_denied from the connect call instead of faking success', async () => {
    routes.get[CHANNEL] = {
      data: { link: null, session: null, flags: { ingestion: true, publishing: false, captionSync: false } },
    };
    routes.post['/api/v1/merchant/channel/connect'] = {
      error: { code: 'channel_permission_denied' },
      status: 403,
    };
    const user = userEvent.setup();
    renderSettingsPanel();

    await user.type(await screen.findByLabelText('Channel handle or id'), '@noor_gallery');
    await user.click(screen.getByRole('button', { name: 'Connect channel' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The bot cannot post to this channel. Make it an administrator and try again.',
    );
    expect(screen.queryByText(/is connected\./)).not.toBeInTheDocument();
  });

  it('sends the canonical reference: a t.me link becomes a bare handle with @, an id becomes a number', async () => {
    routes.get[CHANNEL] = {
      data: { link: null, session: null, flags: { ingestion: true, publishing: false, captionSync: false } },
    };
    routes.post['/api/v1/merchant/channel/connect'] = {
      data: { chatId: '-1001234567890', username: 'jarasapp_official', title: 'Jaras', isActive: true },
    };
    const user = userEvent.setup();
    renderSettingsPanel();

    await user.type(
      await screen.findByLabelText('Channel handle or id'),
      'https://t.me/jarasapp_official',
    );
    await user.click(screen.getByRole('button', { name: 'Connect channel' }));

    // v0.5.0 item 3 — the production shape: the handle travels WITH the leading `@`
    // (a bare name is ambiguous server-side) and the id is a JSON number.
    await waitFor(() =>
      expect(
        calls.post.find(([path]) => path === '/api/v1/merchant/channel/connect')?.[1],
      ).toMatchObject({ body: { chatId: null, handle: '@jarasapp_official' } }),
    );

    // A numeric reference is the other branch of the same parser.
    post.mockClear();
    calls.post.length = 0;
    await user.clear(screen.getByLabelText('Channel handle or id'));
    await user.type(screen.getByLabelText('Channel handle or id'), '-1001234567890');
    await user.click(screen.getByRole('button', { name: 'Connect channel' }));

    await waitFor(() =>
      expect(
        calls.post.find(([path]) => path === '/api/v1/merchant/channel/connect')?.[1],
      ).toMatchObject({ body: { chatId: -1001234567890, handle: null } }),
    );
  });

  it('lists the current link and unlinks it only after confirmation', async () => {
    routes.get[CHANNEL] = {
      data: {
        link: { chatId: '-1001234567890', username: 'noor_gallery', title: 'Noor Gallery', isActive: true },
        session: null,
        flags: { ingestion: true, publishing: true, captionSync: true },
      },
    };
    routes.del['/api/v1/merchant/channel/link'] = { data: null };
    const user = userEvent.setup();
    renderSettingsPanel();

    expect(await screen.findByText('Noor Gallery')).toBeInTheDocument();
    expect(screen.getByText('@noor_gallery')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Unlink channel' }));
    const confirm = await findConfirmDialog('Unlink this channel?');
    expect(within(confirm).getByText(/Drafts you already completed stay as shop products/)).toBeInTheDocument();
    expect(del).not.toHaveBeenCalled();

    await user.click(within(confirm).getByRole('button', { name: 'Unlink channel' }));
    await waitFor(() =>
      expect(calls.del.map(([path]) => path)).toContain('/api/v1/merchant/channel/link'),
    );
  });

  it('shows the publishing dependency as a read-only hint when publishing is off', async () => {
    routes.get[CHANNEL] = {
      data: { link: null, session: null, flags: { ingestion: true, publishing: false, captionSync: false } },
    };
    renderSettingsPanel();

    expect(
      await screen.findByText(
        'Publishing to the channel stays off until channel ingestion is enabled for this shop.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });
});

describe('publish and caption sync', () => {
  it('offers no publish control while channel.publishing is off', () => {
    renderPublishPanel();
    expect(screen.queryByRole('button', { name: 'Publish to channel' })).not.toBeInTheDocument();
  });

  it('queues a publish with an idempotency key and shows the persisted status, not the click', async () => {
    routes.get[FEATURES] = {
      data: flags({ 'channel.ingestion': true, 'channel.publishing': true, 'channel.captionSync': true }),
    };
    routes.get[POSTS] = { data: postState };
    routes.post[PUBLISH] = { data: { productId: 'product-0001', revision: 4, queuedAt: '2026-12-03T08:00:00Z' } };
    const user = userEvent.setup();
    renderPublishPanel();

    expect(await screen.findByText('Published')).toBeInTheDocument();
    expect(screen.getByText('2 messages')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Publish to channel' }));

    await waitFor(() => expect(calls.post.some(([path]) => path === PUBLISH)).toBe(true));
    const call = calls.post.find(([path]) => path === PUBLISH);
    expect(call?.[1]).toMatchObject({ body: { productId: 'product-0001' } });
    const options = call?.[1] as { headers: Record<string, string> };
    expect(options.headers['Idempotency-Key']).toEqual(expect.any(String));

    expect(
      await screen.findByText(/Queued at revision 4\. The status below shows what the bot has saved so far\./),
    ).toBeInTheDocument();
  });

  it('shows the caption-sync hint and the last persisted error together', async () => {
    routes.get[FEATURES] = {
      data: flags({ 'channel.ingestion': true, 'channel.publishing': true, 'channel.captionSync': true }),
    };
    routes.get[POSTS] = {
      data: { ...postState, status: 'failed', lastError: 'channel_permission_denied' },
    };
    renderPublishPanel();

    expect(await screen.findByText('Failed')).toBeInTheDocument();
    // v0.5.0 item 2 — the hint states the behaviour only, without the internal
    // "the badge shows the saved status" clause.
    expect(
      screen.getByText('Price and stock edits update the published channel post automatically.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Make it an administrator and try again\.$/),
    ).toBeInTheDocument();
  });
});
