import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantProductsPage } from '@/features/merchant/MerchantProductsPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import { uploadProductImage } from '@/shared/api/uploads';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * Wave-2 item 3 — the multi-image upload queue on `/merchant/products`.
 *
 * Covers the queue contract from the request doc: append + dedupe, per-file validation,
 * the ten-file cap, no upload before the button, sequential uploads with `uploading i/n`,
 * a failed file staying queued while the rest continue, the `k of n` summary, the batch
 * alt text, object-URL revocation on remove/unmount, and per-file remove labelling.
 */
const { mockRoutes } = vi.hoisted(() => ({
  mockRoutes: {} as Record<string, unknown>,
}));

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(async (path: string) => ({
        data: mockRoutes[path] ?? null,
        response: new Response(),
      })),
      POST: vi.fn(async () => ({ data: null, response: new Response() })),
      PATCH: vi.fn(async () => ({ data: null, response: new Response() })),
      DELETE: vi.fn(async () => ({ data: null, response: new Response() })),
    },
  };
});

vi.mock('@/shared/api/uploads', () => ({
  uploadProductImage: vi.fn(),
}));

const uploadMock = vi.mocked(uploadProductImage);

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

const TENANT_ID = '00000000-0000-0000-0000-000000000002';
const CATEGORY_ID = '00000000-0000-0000-0000-000000000010';
const PRODUCT_ID = '00000000-0000-0000-0000-000000000020';

const product = {
  id: PRODUCT_ID,
  categoryId: CATEGORY_ID,
  name: 'Handmade mug',
  nameEn: null,
  description: null,
  price: 250000,
  stock: 7,
  isActive: true,
  primaryImageUrl: null,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  shortId: 'AbCdEfGhIjKlMnOpQrStUv',
  miniAppProductUrl: null,
};

const uploadedImage = {
  id: '00000000-0000-0000-0000-000000000030',
  url: 'https://files.test/mug.png',
  altText: 'Mug series',
  sortOrder: 0,
  isPrimary: false,
};

function seedMerchantSession() {
  setSession({
    accessToken: 'test-token',
    expiresAt: '2099-01-01T00:00:00Z',
    user: {
      id: '00000000-0000-0000-0000-000000000001',
      telegramUserId: 1001,
      username: 'noor',
      firstName: 'Noor',
      lastName: null,
      languageCode: 'fa',
    },
    tenants: [
      {
        id: TENANT_ID,
        slug: 'noor-gallery',
        name: 'Noor Gallery',
        role: 'MerchantOwner',
        defaultLanguage: 'fa',
        currency: 'IRT',
        logoUrl: null,
        defaultProductImageUrl: null,
        miniAppUrl: null,
      },
    ],
    activeTenant: {
      id: TENANT_ID,
      slug: 'noor-gallery',
      name: 'Noor Gallery',
      role: 'MerchantOwner',
      defaultLanguage: 'fa',
      currency: 'IRT',
      logoUrl: null,
      defaultProductImageUrl: null,
      miniAppUrl: null,
    },
  });
}

function imageFile(name: string, type = 'image/png'): File {
  return new File(['pixels'], name, { type, lastModified: 1733000000000 });
}

async function openRowMenu(user: ReturnType<typeof userEvent.setup>) {
  // W6-7 — the row's secondary actions live behind one labelled «⋯» sheet. The row's own
  // «Manage images» action (F4) shares the label, so scope the sheet copy to the dialog.
  await user.click(await screen.findByRole('button', { name: /^More:/ }));
  const sheet = await screen.findByRole('dialog');
  await user.click(within(sheet).getByRole('button', { name: 'Manage images' }));
}

async function openImagesPanel() {
  const user = userEvent.setup();
  render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter>
        <MerchantProductsPage />
      </MemoryRouter>
    </AppProviders>,
  );

  await openRowMenu(user);
  await screen.findByRole('dialog');
  const input = document.getElementById('image-file') as HTMLInputElement;
  return { user, input };
}

function queuedNames(): string[] {
  const queue = screen.getByTestId('image-queue');
  return within(queue)
    .getAllByRole('listitem')
    .map((item) => item.querySelector('bdi')?.textContent ?? '');
}

const createObjectURL = vi.fn(() => 'blob:queued-preview');
const revokeObjectURL = vi.fn();

beforeEach(() => {
  setAppLanguage('en', { explicit: false });
  mockRoutes['/api/v1/merchant/categories'] = {
    items: [
      {
        id: CATEGORY_ID,
        name: 'Mug',
        nameEn: 'Mugs',
        slug: 'cat-abc123',
        sortOrder: 0,
        isActive: true,
        createdAt: '2026-11-01T00:00:00Z',
        updatedAt: '2026-11-01T00:00:00Z',
      },
    ],
    page: 1,
    pageSize: 100,
    total: 1,
  };
  mockRoutes['/api/v1/merchant/products'] = {
    items: [product],
    page: 1,
    pageSize: 20,
    total: 1,
  };
  mockRoutes['/api/v1/merchant/products/{productId}/images'] = [];
  window.Telegram = {
    WebApp: {
      initData: 'query_id=AAH&hash=deadbeef',
      HapticFeedback: {
        notificationOccurred: vi.fn(),
        impactOccurred: vi.fn(),
        selectionChanged: vi.fn(),
      },
    },
  };
  seedMerchantSession();
  uploadMock.mockReset();
  uploadMock.mockResolvedValue({ data: uploadedImage } as never);
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  Object.defineProperty(URL, 'createObjectURL', {
    value: createObjectURL,
    configurable: true,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    value: revokeObjectURL,
    configurable: true,
  });
  vi.mocked(apiClient.GET).mockClear();
});

afterEach(() => {
  delete window.Telegram;
  clearSession();
});

describe('merchant image upload queue', () => {
  it('appends a new selection, dedupes the same name+size+lastModified, and uploads nothing before the button', async () => {
    const { user, input } = await openImagesPanel();
    const first = imageFile('mug-front.png');
    const second = imageFile('mug-back.png');

    await user.upload(input, [first, second]);

    expect(await screen.findByText('mug-front.png')).toBeInTheDocument();
    expect(screen.getByText('mug-back.png')).toBeInTheDocument();
    expect(queuedNames()).toEqual(['mug-front.png', 'mug-back.png']);
    // Nothing reached the endpoint yet: the CTA is the only trigger.
    expect(uploadMock).not.toHaveBeenCalled();

    // The same file re-picked does not duplicate its row.
    await user.upload(input, first);
    expect(queuedNames()).toEqual(['mug-front.png', 'mug-back.png']);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it('validates each file with the existing limits and keeps the valid ones', async () => {
    const user = userEvent.setup({ applyAccept: false });
    render(
      <AppProviders telegram={browserTelegramEnv}>
        <MemoryRouter>
          <MerchantProductsPage />
        </MemoryRouter>
      </AppProviders>,
    );
    await openRowMenu(user);
    await screen.findByRole('dialog');
    const input = document.getElementById('image-file') as HTMLInputElement;

    await user.upload(input, [imageFile('notes.txt', 'text/plain'), imageFile('mug-photo.png')]);

    expect(
      await screen.findByText('Unsupported file type. Use JPEG, PNG, WebP, or GIF.'),
    ).toBeInTheDocument();
    expect(queuedNames()).toEqual(['mug-photo.png']);
  });

  it('caps the queue at ten files and reports the localized limit copy', async () => {
    const { user, input } = await openImagesPanel();

    const eleven = Array.from({ length: 11 }, (_, index) => imageFile(`photo-${index}.png`));
    await user.upload(input, eleven);

    expect(await screen.findByText('You can queue up to 10 images at once.')).toBeInTheDocument();
    expect(queuedNames()).toHaveLength(10);
    expect(queuedNames()[9]).toBe('photo-9.png');
  });

  it('labels each remove control with its file name and revokes the preview URL', async () => {
    const { user, input } = await openImagesPanel();

    await user.upload(input, imageFile('mug-front.png'));
    await screen.findByText('mug-front.png');
    expect(createObjectURL).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Remove mug-front.png from queue' }));

    await waitFor(() => expect(screen.queryByText('mug-front.png')).toBeNull());
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:queued-preview');
    expect(screen.queryByTestId('image-queue')).toBeNull();
  });

  it('revokes any remaining preview URL when the panel unmounts', async () => {
    const user = userEvent.setup();
    const view = render(
      <AppProviders telegram={browserTelegramEnv}>
        <MemoryRouter>
          <MerchantProductsPage />
        </MemoryRouter>
      </AppProviders>,
    );

    await openRowMenu(user);
    const input = document.getElementById('image-file') as HTMLInputElement;
    await user.upload(input, imageFile('mug-side.png'));
    await screen.findByText('mug-side.png');

    view.unmount();

    expect(revokeObjectURL).toHaveBeenCalledWith('blob:queued-preview');
  });

  it('uploads sequentially with an i/n progress label, keeps the failed file and reports k of n', async () => {
    const { user, input } = await openImagesPanel();

    const gate: { release: () => void } = { release: () => undefined };
    const firstUploadGate = new Promise<void>((resolve) => {
      gate.release = resolve;
    });

    uploadMock
      .mockImplementationOnce(async () => {
        await firstUploadGate;
        return { data: uploadedImage } as never;
      })
      .mockImplementationOnce(async () => ({
        error: { code: 'internal_error', status: 500 },
      }) as never)
      .mockImplementationOnce(async () => ({ data: uploadedImage }) as never);

    await user.upload(input, [
      imageFile('mug-1.png'),
      imageFile('mug-2.png'),
      imageFile('mug-3.png'),
    ]);
    await screen.findByText('mug-1.png');

    await user.type(screen.getByLabelText('Short image description (optional)'), 'Mug series');
    await user.click(screen.getByRole('button', { name: 'Upload images' }));

    // Progress is visible while the first request is in flight.
    expect(await screen.findByRole('button', { name: 'Uploading 1/3' })).toBeInTheDocument();

    gate.release();

    expect(await screen.findByText('2 of 3 images uploaded.')).toBeInTheDocument();

    // Every file carried the batch alt text, in queue order.
    expect(uploadMock).toHaveBeenCalledTimes(3);
    expect(uploadMock.mock.calls.map((call) => (call[1] as File).name)).toEqual([
      'mug-1.png',
      'mug-2.png',
      'mug-3.png',
    ]);
    for (const call of uploadMock.mock.calls) {
      expect(call[0]).toBe(PRODUCT_ID);
      expect(call[2]).toBe('Mug series');
    }

    // Successes left the queue; the failed file stayed with its badge.
    await waitFor(() => expect(queuedNames()).toEqual(['mug-2.png']));
    expect(screen.getByText('Failed')).toBeInTheDocument();
  });

  it('resets the picker value on open, never while the change handler reads the Files', async () => {
    const { input } = await openImagesPanel();

    // Spy on the DOM value setter so the assertion is about *when* it is cleared.
    const writes: string[] = [];
    let value = '';
    Object.defineProperty(input, 'value', {
      configurable: true,
      get: () => value,
      set: (next: string) => {
        writes.push(next);
        value = next;
      },
    });

    fireEvent.change(input, { target: { files: [imageFile('mug-front.png')] } });

    // The Android WebView defect: clearing here invalidated the content:// URI
    // before `handleFiles` created the preview and the upload could read it.
    expect(writes).toEqual([]);
    expect(queuedNames()).toEqual(['mug-front.png']);

    fireEvent.click(input);

    // Re-selecting the same file still triggers `change`, because the reset
    // happens when the picker opens instead.
    expect(writes).toEqual(['']);
  });
});
