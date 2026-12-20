import { fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ProductImageFrame } from '@/features/storefront/ProductImageFrame';

type DimensionMap = Record<string, { width: number; height: number }>;

let cachedDimensions: DimensionMap = {};
let originalDescriptors: Record<string, PropertyDescriptor | undefined> = {};
let originalGetContext: typeof HTMLCanvasElement.prototype.getContext;

/**
 * Cached-image simulation (Telegram WebView): the browser reports the decoded
 * bitmap before React mounts, so `complete` is true and the natural size is
 * available without a `load` event ever firing.
 */
beforeAll(() => {
  originalGetContext = HTMLCanvasElement.prototype.getContext;
  const proto = HTMLImageElement.prototype;
  originalDescriptors = {
    complete: Object.getOwnPropertyDescriptor(proto, 'complete'),
    naturalWidth: Object.getOwnPropertyDescriptor(proto, 'naturalWidth'),
    naturalHeight: Object.getOwnPropertyDescriptor(proto, 'naturalHeight'),
  };
  Object.defineProperty(proto, 'complete', {
    configurable: true,
    get() {
      return true;
    },
  });
  Object.defineProperty(proto, 'naturalWidth', {
    configurable: true,
    get() {
      const src = (this as HTMLImageElement).getAttribute('src') ?? '';
      return cachedDimensions[src]?.width ?? 0;
    },
  });
  Object.defineProperty(proto, 'naturalHeight', {
    configurable: true,
    get() {
      const src = (this as HTMLImageElement).getAttribute('src') ?? '';
      return cachedDimensions[src]?.height ?? 0;
    },
  });
});

afterAll(() => {
  HTMLCanvasElement.prototype.getContext = originalGetContext;
  const proto = HTMLImageElement.prototype;
  for (const [key, descriptor] of Object.entries(originalDescriptors)) {
    if (descriptor) {
      Object.defineProperty(proto, key, descriptor);
    } else {
      delete (proto as unknown as Record<string, unknown>)[key];
    }
  }
});

beforeEach(() => {
  cachedDimensions = {};
  // jsdom has no canvas implementation; the component must fall back to bg-card.
  HTMLCanvasElement.prototype.getContext = (() =>
    null) as unknown as typeof HTMLCanvasElement.prototype.getContext;
});

afterEach(() => {
  HTMLCanvasElement.prototype.getContext = originalGetContext;
});

type EdgeRgb = [number, number, number];

function canvasReturning(edges: Array<{ x: number; y: number; rgb: EdgeRgb; alpha: number }>) {
  const data = new Uint8ClampedArray(16 * 16 * 4);
  for (const { x, y, rgb, alpha } of edges) {
    const offset = (y * 16 + x) * 4;
    data[offset] = rgb[0];
    data[offset + 1] = rgb[1];
    data[offset + 2] = rgb[2];
    data[offset + 3] = alpha;
  }
  return {
    drawImage() {},
    getImageData() {
      return { data, width: 16, height: 16 };
    },
  };
}

function mockCanvas(edges: Array<{ x: number; y: number; rgb: EdgeRgb; alpha: number }>) {
  HTMLCanvasElement.prototype.getContext = (() =>
    canvasReturning(edges)) as unknown as typeof HTMLCanvasElement.prototype.getContext;
}

function tallEdgePixels(left: EdgeRgb, right: EdgeRgb, alpha = 255) {
  const edges: Array<{ x: number; y: number; rgb: EdgeRgb; alpha: number }> = [];
  for (let y = 0; y < 16; y += 1) {
    edges.push({ x: 0, y, rgb: left, alpha }, { x: 15, y, rgb: right, alpha });
  }
  return edges;
}

function loadWithDimensions(image: HTMLElement, width: number, height: number) {
  const img = image as HTMLImageElement;
  Object.defineProperties(img, {
    naturalWidth: { configurable: true, value: width },
    naturalHeight: { configurable: true, value: height },
  });
  fireEvent.load(img);
}

function frame() {
  return screen.getByTestId('product-image-frame');
}

/** In-window image: full-bleed cover on the muted mat, single media element. */
function expectCoverLayout(image: HTMLElement) {
  const root = frame();
  expect(root).toHaveClass('absolute', 'inset-0', 'block', 'overflow-hidden', 'bg-muted');
  expect(root).not.toHaveClass('bg-card', 'p-1.5');
  expect(image).toHaveClass('object-cover', 'object-center');
  expect(image).not.toHaveClass('object-contain');
  expect(root.children).toHaveLength(1);
  expect(root.firstElementChild).toBe(image);
}

/** Out-of-window image: uncropped contain, inset by the card's padding via a centered flex box. */
function expectContainLayout(image: HTMLElement) {
  const root = frame();
  expect(root).toHaveClass(
    'absolute',
    'inset-0',
    'flex',
    'items-center',
    'justify-center',
    'overflow-hidden',
    'bg-card',
    'p-1.5',
  );
  expect(root).not.toHaveClass('bg-muted', 'block');
  expect(image).toHaveClass(
    'max-h-full',
    'max-w-full',
    'rounded-lg',
    'object-contain',
    'object-center',
  );
  expect(image).not.toHaveClass('object-cover', 'absolute', 'inset-0', 'size-full');
  expect(root.children).toHaveLength(1);
  expect(root.firstElementChild).toBe(image);
}

describe('ProductImageFrame', () => {
  it('defaults to full-bleed cover on the muted mat before the image is measured', () => {
    render(<ProductImageFrame src="/unknown.jpg" alt="Undecided item" />);
    const image = screen.getByRole('img', { name: 'Undecided item' });
    expectCoverLayout(image);
  });

  it('covers every ratio inside the 0.72..1.65 window', () => {
    const inWindow: Array<[number, number]> = [
      [1000, 1000], // 1:1
      [720, 1000], // 3:4 — lower boundary 0.72
      [800, 1000], // 4:5
      [1200, 900], // 4:3
      [1500, 1000], // 3:2
      [1600, 1000], // 16:10
      [1650, 1000], // upper boundary 1.65
    ];

    for (const [width, height] of inWindow) {
      const { unmount } = render(
        <ProductImageFrame src={`/in-${width}x${height}.jpg`} alt="In-window item" />,
      );
      const image = screen.getByRole('img', { name: 'In-window item' });
      loadWithDimensions(image, width, height);
      expectCoverLayout(image);
      unmount();
    }
  });

  it('contains a tall mockup below 0.72 on the card surface with inner padding', () => {
    render(<ProductImageFrame src="/mockup-tall.jpg" alt="Tall mockup" />);
    const image = screen.getByRole('img', { name: 'Tall mockup' });
    loadWithDimensions(image, 600, 1200);
    expectContainLayout(image);
  });

  it('contains at 0.71, just below the lower boundary', () => {
    render(<ProductImageFrame src="/just-tall.jpg" alt="Just-tall item" />);
    const image = screen.getByRole('img', { name: 'Just-tall item' });
    loadWithDimensions(image, 710, 1000);
    expectContainLayout(image);
  });

  it('contains a wide banner above 1.65 on the card surface with inner padding', () => {
    render(<ProductImageFrame src="/banner-wide.jpg" alt="Wide banner" />);
    const image = screen.getByRole('img', { name: 'Wide banner' });
    loadWithDimensions(image, 1600, 900);
    expectContainLayout(image);
  });

  it('contains at 1.66, just above the upper boundary', () => {
    render(<ProductImageFrame src="/just-wide.jpg" alt="Just-wide item" />);
    const image = screen.getByRole('img', { name: 'Just-wide item' });
    loadWithDimensions(image, 1660, 1000);
    expectContainLayout(image);
  });

  it('measures a cached image on mount without waiting for a load event', () => {
    cachedDimensions['/cached-tall.jpg'] = { width: 600, height: 1200 };
    cachedDimensions['/cached-square.jpg'] = { width: 1000, height: 1000 };

    const { unmount } = render(
      <ProductImageFrame src="/cached-tall.jpg" alt="Cached tall item" />,
    );
    const tallImage = screen.getByRole('img', { name: 'Cached tall item' });
    expectContainLayout(tallImage);
    unmount();

    render(<ProductImageFrame src="/cached-square.jpg" alt="Cached square item" />);
    const squareImage = screen.getByRole('img', { name: 'Cached square item' });
    expectCoverLayout(squareImage);
  });

  it('keeps explicit fit="contain" on the card surface for any ratio', () => {
    const { rerender } = render(
      <ProductImageFrame src="/pdp-square.jpg" alt="Product detail" fit="contain" />,
    );
    const image = screen.getByRole('img', { name: 'Product detail' });
    expectContainLayout(image);

    rerender(<ProductImageFrame src="/pdp-square.jpg" alt="Product detail" fit="contain" />);
    loadWithDimensions(screen.getByRole('img', { name: 'Product detail' }), 1000, 1000);
    expectContainLayout(screen.getByRole('img', { name: 'Product detail' }));
  });

  it('ignores the previous measurement when the image source changes', () => {
    const { rerender } = render(<ProductImageFrame src="/tall.jpg" alt="Item" />);
    const tallImage = screen.getByRole('img', { name: 'Item' });
    loadWithDimensions(tallImage, 600, 1200);
    expectContainLayout(tallImage);

    // Browsers clear the decoded bitmap when `src` changes on the same element.
    delete (tallImage as unknown as Record<string, unknown>).naturalWidth;
    delete (tallImage as unknown as Record<string, unknown>).naturalHeight;

    // New source, no load fired yet: back to the undecided cover default.
    rerender(<ProductImageFrame src="/square.jpg" alt="Item" />);
    const nextImage = screen.getByRole('img', { name: 'Item' });
    expectCoverLayout(nextImage);

    // Once the new source reports in-window dimensions it stays cover.
    loadWithDimensions(nextImage, 1000, 1000);
    expectCoverLayout(screen.getByRole('img', { name: 'Item' }));
  });

  it('preserves consumer image classes and renders a single media element', () => {
    render(
      <ProductImageFrame
        src="/square.jpg"
        alt="Consumer item"
        imageClassName="pointer-events-none"
        loading="eager"
        decoding="sync"
      />,
    );
    const image = screen.getByRole('img', { name: 'Consumer item' });
    loadWithDimensions(image, 1000, 1000);
    expect(image).toHaveClass('pointer-events-none', 'object-cover');
    expect(image).toHaveAttribute('loading', 'eager');
    expect(image).toHaveAttribute('decoding', 'sync');
    expect(frame().children).toHaveLength(1);
  });

  it('ignores zero natural dimensions without classifying the image', () => {
    render(<ProductImageFrame src="/broken.jpg" alt="Broken item" />);
    const image = screen.getByRole('img', { name: 'Broken item' });
    fireEvent.load(image);
    expectCoverLayout(image);
  });

  it('fills the contain frame with the median edge colour and drops inner padding', () => {
    // Left edge 10/20/30, right edge 30/40/50 → median 20/30/40 (not the first pixel).
    mockCanvas(tallEdgePixels([10, 20, 30], [30, 40, 50]));
    render(<ProductImageFrame src="/white-mockup.jpg" alt="White mockup" />);
    const image = screen.getByRole('img', { name: 'White mockup' });
    loadWithDimensions(image, 600, 1200);

    const root = frame();
    expect(root.style.backgroundColor.replace(/\s+/g, '')).toBe('rgb(20,30,40)');
    expect(root).toHaveClass('flex', 'items-center', 'justify-center', 'overflow-hidden');
    expect(root).not.toHaveClass('bg-card', 'bg-muted', 'p-1.5');
    expect(image).toHaveClass('object-contain', 'object-center');
    expect(image).not.toHaveClass('rounded-lg', 'object-cover', 'absolute');
  });

  it('applies the edge fill when a cached contain image mounts', () => {
    cachedDimensions['/cached-edge.jpg'] = { width: 600, height: 1200 };
    mockCanvas(tallEdgePixels([240, 240, 240], [240, 240, 240]));
    render(<ProductImageFrame src="/cached-edge.jpg" alt="Cached edge item" />);
    const image = screen.getByRole('img', { name: 'Cached edge item' });

    expect(frame().style.backgroundColor.replace(/\s+/g, '')).toBe('rgb(240,240,240)');
    expect(frame()).not.toHaveClass('bg-card', 'p-1.5');
    expect(image).not.toHaveClass('rounded-lg');
  });

  it('keeps bg-card when most edge pixels are transparent', () => {
    mockCanvas(tallEdgePixels([10, 20, 30], [30, 40, 50], 20));
    render(<ProductImageFrame src="/transparent.png" alt="Transparent item" />);
    const image = screen.getByRole('img', { name: 'Transparent item' });
    loadWithDimensions(image, 600, 1200);

    expectContainLayout(image);
    expect(frame().style.backgroundColor).toBe('');
  });

  it('falls back to bg-card when the canvas API throws', () => {
    HTMLCanvasElement.prototype.getContext = (() => {
      throw new Error('canvas unavailable');
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    render(<ProductImageFrame src="/tainted.jpg" alt="Cross-origin item" />);
    const image = screen.getByRole('img', { name: 'Cross-origin item' });
    loadWithDimensions(image, 600, 1200);

    expectContainLayout(image);
    expect(frame().style.backgroundColor).toBe('');
  });
});
