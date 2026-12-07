/**
 * Picker-file type rules shared by every `input[type="file"]` in the app.
 *
 * Telegram's Android picker can hand back a `File` with an empty `type` (the
 * gallery provider does not always resolve one) even though the name carries a
 * real extension, and some clients report the legacy `image/jpg` alias. Both are
 * valid picks and must not be refused by client-side validation.
 */
const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

/** MIME types the backends accept (checked by magic bytes, not by the header). */
const ALLOWED_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
]);

/** Lower-case extension without the dot, or an empty string. */
export function extensionOf(name: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(name || '');
  return match?.[1]?.toLowerCase() ?? '';
}

/**
 * The MIME the upload should carry: an empty picker type is resolved from the
 * file name, and the legacy `image/jpg` alias is normalized to `image/jpeg`.
 */
export function imageMime(file: File): string {
  const type = (file.type || '').toLowerCase();
  if (type === 'image/jpg') {
    return 'image/jpeg';
  }
  if (type.startsWith('image/')) {
    return type;
  }
  return MIME_BY_EXTENSION[extensionOf(file.name)] ?? 'image/jpeg';
}

/** True for an allowed MIME, the `image/jpg` alias, or an empty type with a known extension. */
export function isSupportedImageFile(file: File): boolean {
  const type = (file.type || '').toLowerCase();
  if (ALLOWED_IMAGE_TYPES.has(type)) {
    return true;
  }
  return type === '' && Object.hasOwn(MIME_BY_EXTENSION, extensionOf(file.name));
}
