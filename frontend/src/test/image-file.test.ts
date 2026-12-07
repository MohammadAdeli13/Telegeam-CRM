import { describe, expect, it } from 'vitest';
import { extensionOf, imageMime, isSupportedImageFile } from '@/shared/lib/image-file';

/**
 * Telegram's Android picker can hand back a `File` with an empty `type` (the
 * gallery provider does not always resolve one) and some clients report the
 * legacy `image/jpg` alias. Rejecting those picks is what produced the
 * «ارتباط برقرار نشد» dead end before any byte reached the network.
 */
function pickerFile(name: string, type = ''): File {
  return new File(['x'], name, { type });
}

describe('picker image validation (Android WebView)', () => {
  it('accepts every allowed MIME plus the legacy image/jpg alias', () => {
    for (const type of ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif']) {
      expect(isSupportedImageFile(pickerFile('photo', type))).toBe(true);
    }
  });

  it('accepts an empty MIME when the name ends in a supported extension', () => {
    for (const name of ['photo.jpg', 'photo.JPEG', 'photo.png', 'photo.webp', 'photo.gif']) {
      expect(isSupportedImageFile(pickerFile(name))).toBe(true);
    }
  });

  it('still refuses an unknown extension and a non-image MIME', () => {
    expect(isSupportedImageFile(pickerFile('notes.txt'))).toBe(false);
    expect(isSupportedImageFile(pickerFile('photo.jpg', 'video/mp4'))).toBe(false);
    expect(isSupportedImageFile(pickerFile('scan.pdf', 'application/pdf'))).toBe(false);
  });

  it('normalizes image/jpg and an empty MIME to a real image MIME', () => {
    expect(imageMime(pickerFile('photo.jpg', 'image/jpg'))).toBe('image/jpeg');
    expect(imageMime(pickerFile('photo.png'))).toBe('image/png');
    expect(imageMime(pickerFile('photo', 'application/octet-stream'))).toBe('image/jpeg');
  });

  it('reads only the last dot segment as the extension', () => {
    expect(extensionOf('scan.v2.jpg')).toBe('jpg');
    expect(extensionOf('photo')).toBe('');
    expect(extensionOf('')).toBe('');
  });
});
