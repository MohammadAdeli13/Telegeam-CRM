import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ProductImageFrame } from '@/features/storefront/ProductImageFrame';

function loadWithDimensions(image: HTMLElement, width: number, height: number) {
  const img = image as HTMLImageElement;
  Object.defineProperties(img, {
    naturalWidth: { configurable: true, value: width },
    naturalHeight: { configurable: true, value: height },
  });
  fireEvent.load(img);
}

describe('ProductImageFrame', () => {
  it('uses cover for a near-square image without a backdrop', () => {
    render(<ProductImageFrame src="/square.jpg" alt="Square item" />);
    const image = screen.getByRole('img', { name: 'Square item' });
    loadWithDimensions(image, 1000, 1000);
    expect(image).toHaveClass('object-cover');
    expect(screen.queryByTestId('product-image-backdrop')).not.toBeInTheDocument();
  });

  it('keeps the cover decision inside the 0.78..1.28 near-square band', () => {
    const { rerender } = render(<ProductImageFrame src="/wide-edge.jpg" alt="Edge item" />);
    const image = screen.getByRole('img', { name: 'Edge item' });
    loadWithDimensions(image, 780, 1000);
    expect(image).toHaveClass('object-cover');

    rerender(<ProductImageFrame src="/outside-edge.jpg" alt="Edge item" />);
    const nextImage = screen.getByRole('img', { name: 'Edge item' });
    loadWithDimensions(nextImage, 770, 1000);
    expect(nextImage).toHaveClass('object-contain');
    expect(screen.getByTestId('product-image-backdrop')).toBeInTheDocument();
  });

  it('contains a wide image and paints a blurred decorative same-image backdrop plus contrast layer', () => {
    render(<ProductImageFrame src="/wide.jpg" alt="Wide item" />);
    const image = screen.getByRole('img', { name: 'Wide item' });
    loadWithDimensions(image, 1600, 900);
    expect(image).toHaveClass('object-contain');
    const backdrop = screen.getByTestId('product-image-backdrop');
    expect(backdrop).toHaveAttribute('src', '/wide.jpg');
    expect(backdrop).toHaveAttribute('alt', '');
    expect(backdrop).toHaveAttribute('aria-hidden', 'true');
    expect(backdrop).toHaveClass('scale-110', 'blur-xl', 'opacity-55', 'object-cover');
    const contrast = backdrop.nextElementSibling;
    expect(contrast).toHaveClass('bg-background/35', 'dark:bg-background/55');
  });

  it('contains a tall image and shows the same backdrop treatment', () => {
    render(<ProductImageFrame src="/tall.jpg" alt="Tall item" />);
    const image = screen.getByRole('img', { name: 'Tall item' });
    loadWithDimensions(image, 700, 1800);
    expect(image).toHaveClass('object-contain');
    expect(screen.getByTestId('product-image-backdrop')).toHaveAttribute('src', '/tall.jpg');
  });

  it('keeps explicit PDP containment without an adaptive backdrop', () => {
    render(<ProductImageFrame src="/tall.jpg" alt="Product detail" fit="contain" />);
    const image = screen.getByRole('img', { name: 'Product detail' });
    loadWithDimensions(image, 600, 1200);
    expect(image).toHaveClass('object-contain');
    expect(screen.queryByTestId('product-image-backdrop')).not.toBeInTheDocument();
  });

  it('drops the old classification when the image source changes', () => {
    const { rerender } = render(<ProductImageFrame src="/tall.jpg" alt="Item" />);
    loadWithDimensions(screen.getByRole('img', { name: 'Item' }), 600, 1200);
    expect(screen.getByTestId('product-image-backdrop')).toBeInTheDocument();

    rerender(<ProductImageFrame src="/square.jpg" alt="Item" />);
    const nextImage = screen.getByRole('img', { name: 'Item' });
    expect(nextImage).toHaveClass('object-cover');
    expect(screen.queryByTestId('product-image-backdrop')).not.toBeInTheDocument();
  });
});
