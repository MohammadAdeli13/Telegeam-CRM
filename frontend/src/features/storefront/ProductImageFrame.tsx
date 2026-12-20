import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ImgHTMLAttributes } from 'react';
import { cn } from '@/shared/lib/cn';

// Adaptive cover window (naturalWidth / naturalHeight): 3:4 .. 16:10.
const ADAPTIVE_MIN_RATIO = 0.72;
const ADAPTIVE_MAX_RATIO = 1.65;
const EDGE_SAMPLES = 16;

type ProductImageFrameProps = {
  src: string;
  alt: string;
  fit?: 'adaptive' | 'contain';
  imageClassName?: string;
} & Pick<ImgHTMLAttributes<HTMLImageElement>, 'loading' | 'decoding' | 'draggable'>;

type Measurement = { src: string; contained: boolean };
type EdgeFill = { src: string; color: string };

/** Median RGB of the photo's outer edge, or null when it cannot be sampled. */
function edgeColor(img: HTMLImageElement): string | null {
  try {
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (w <= 0 || h <= 0) return null;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = EDGE_SAMPLES;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, EDGE_SAMPLES, EDGE_SAMPLES);
    const data = ctx.getImageData(0, 0, EDGE_SAMPLES, EDGE_SAMPLES).data;
    const tall = w < h;
    const rs: number[] = [];
    const gs: number[] = [];
    const bs: number[] = [];
    const push = (x: number, y: number) => {
      const offset = (y * EDGE_SAMPLES + x) * 4;
      if (data[offset + 3]! < 128) return;
      rs.push(data[offset]!);
      gs.push(data[offset + 1]!);
      bs.push(data[offset + 2]!);
    };
    for (let i = 0; i < EDGE_SAMPLES; i += 1) {
      if (tall) {
        push(0, i);
        push(EDGE_SAMPLES - 1, i);
      } else {
        push(i, 0);
        push(i, EDGE_SAMPLES - 1);
      }
    }
    if (rs.length * 2 <= EDGE_SAMPLES * 2) return null;
    const median = (values: number[]) => {
      values.sort((a, b) => a - b);
      const mid = values.length >> 1;
      return values.length % 2
        ? values[mid]!
        : Math.round((values[mid - 1]! + values[mid]!) / 2);
    };
    // Sampled from the photo edge; the frame must match it instead of a token.
    return `rgb(${median(rs)},${median(gs)},${median(bs)})`; // design-tokens-allow
  } catch {
    return null;
  }
}

/** Returns true when the image must be contained (outside the adaptive window). */
function classifyDimensions(naturalWidth: number, naturalHeight: number): boolean | null {
  if (naturalWidth <= 0 || naturalHeight <= 0) return null;
  const ratio = naturalWidth / naturalHeight;
  return ratio < ADAPTIVE_MIN_RATIO || ratio > ADAPTIVE_MAX_RATIO;
}

/** Cached images (Telegram WebView) may already be decoded before mount. */
function classifyCachedImage(img: HTMLImageElement): boolean | null {
  if (!img.complete) return null;
  return classifyDimensions(img.naturalWidth, img.naturalHeight);
}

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
  const imgRef = useRef<HTMLImageElement>(null);
  const [measured, setMeasured] = useState<Measurement | null>(null);
  const [edgeFill, setEdgeFill] = useState<EdgeFill | null>(null);
  const decided = measured?.src === src ? measured.contained : null;
  const contained = fit === 'contain' || decided === true;
  const edge = contained && edgeFill?.src === src ? edgeFill.color : null;

  const applyEdgeFill = useCallback(
    (img: HTMLImageElement) => {
      const outOfWindow = classifyDimensions(img.naturalWidth, img.naturalHeight);
      if (fit !== 'contain' && outOfWindow !== true) {
        if (outOfWindow === false) setEdgeFill(null);
        return;
      }
      const color = edgeColor(img);
      setEdgeFill(color ? { src, color } : null);
    },
    [fit, src],
  );

  const measureCachedImage = useCallback(() => {
    const img = imgRef.current;
    if (!img) return;
    const outOfWindow = classifyCachedImage(img);
    if (outOfWindow === null) return;
    setMeasured((prev) =>
      prev && prev.src === src && prev.contained === outOfWindow
        ? prev
        : { src, contained: outOfWindow },
    );
    applyEdgeFill(img);
  }, [applyEdgeFill, src]);

  useLayoutEffect(() => {
    measureCachedImage();
  }, [measureCachedImage]);

  useEffect(() => {
    measureCachedImage();
  }, [measureCachedImage]);

  return (
    <span
      className={cn(
        'absolute inset-0 overflow-hidden',
        contained
          ? cn(
              'flex items-center justify-center',
              !edge && 'bg-card p-1.5',
            )
          : 'block bg-muted',
      )}
      style={edge ? { backgroundColor: edge } : undefined}
      data-testid="product-image-frame"
    >
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        loading={loading}
        decoding={decoding}
        draggable={draggable}
        onLoad={(event) => {
          const img = event.currentTarget;
          const outOfWindow = classifyDimensions(img.naturalWidth, img.naturalHeight);
          if (outOfWindow === null) return;
          setMeasured((prev) =>
            prev && prev.src === src && prev.contained === outOfWindow
              ? prev
              : { src, contained: outOfWindow },
          );
          applyEdgeFill(img);
        }}
        className={cn(
          contained
            ? cn(
                'block max-h-full max-w-full object-contain object-center',
                !edge && 'rounded-lg',
              )
            : 'absolute inset-0 block size-full object-cover object-center',
          imageClassName,
        )}
      />
    </span>
  );
}
