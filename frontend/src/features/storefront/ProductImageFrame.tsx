import { useState, type ImgHTMLAttributes } from 'react';
import { cn } from '@/shared/lib/cn';

const SQUARE_MIN = 0.78;
const SQUARE_MAX = 1.28;

type ProductImageFrameProps = {
  src: string;
  alt: string;
  fit?: 'adaptive' | 'contain';
  imageClassName?: string;
} & Pick<ImgHTMLAttributes<HTMLImageElement>, 'loading' | 'decoding' | 'draggable'>;

/** Dimension-aware image presentation, kept in the lazy storefront feature chunk. */
export function ProductImageFrame({
  src,
  alt,
  fit = 'adaptive',
  imageClassName,
  loading = 'lazy',
  decoding = 'async',
  draggable = false,
}: ProductImageFrameProps) {
  const [measured, setMeasured] = useState<{ src: string; square: boolean } | null>(null);
  const isSquare = measured?.src === src ? measured.square : null;
  const contained = fit === 'contain' || isSquare === false;
  const showBackdrop = fit === 'adaptive' && isSquare === false;

  return (
    <span className="absolute inset-0 block overflow-hidden bg-muted" data-testid="product-image-frame">
      {showBackdrop ? (
        <>
          <img
            src={src}
            alt=""
            aria-hidden="true"
            data-testid="product-image-backdrop"
            className="absolute inset-0 size-full scale-110 object-cover blur-xl opacity-55"
          />
          <span
            aria-hidden="true"
            className="absolute inset-0 bg-background/35 dark:bg-background/55"
          />
        </>
      ) : null}
      <img
        src={src}
        alt={alt}
        loading={loading}
        decoding={decoding}
        draggable={draggable}
        onLoad={(event) => {
          const { naturalWidth, naturalHeight } = event.currentTarget;
          if (naturalWidth <= 0 || naturalHeight <= 0) return;
          const ratio = naturalWidth / naturalHeight;
          setMeasured({ src, square: ratio >= SQUARE_MIN && ratio <= SQUARE_MAX });
        }}
        className={cn(
          'absolute inset-0 size-full',
          contained ? 'object-contain' : 'object-cover',
          imageClassName,
        )}
      />
    </span>
  );
}
