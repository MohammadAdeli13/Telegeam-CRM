import { describe, expect, it } from 'vitest';
import { parseChannelReference } from '@/features/merchant/channel-copy';

/**
 * v0.5.0 item 3 — the channel reference parser.
 *
 * The connect call takes `chatId` (a JSON number) OR `handle` (a string). The
 * canonical handle form is the one Telegram itself uses — `@name` — because the
 * backend resolves the two namespaces apart; sending a bare `name` was the defect
 * this suite locks down. Every accepted spelling of the same channel must collapse
 * to that one canonical payload, and anything else must return `null` so the panel
 * can show its localized "invalid" message without a round trip.
 */
describe('parseChannelReference', () => {
  it('accepts the production shapes and always yields @handle', () => {
    for (const raw of [
      '@jarasapp_official',
      'jarasapp_official',
      'https://t.me/jarasapp_official',
      'http://t.me/jarasapp_official',
      't.me/jarasapp_official',
      '@jarasapp_official/',
      'https://t.me/jarasapp_official/',
      't.me/@jarasapp_official',
      '  https://t.me/jarasapp_official/  ',
      'HTTPS://T.ME/jarasapp_official',
    ]) {
      expect(parseChannelReference(raw), raw).toEqual({
        chatId: null,
        handle: '@jarasapp_official',
      });
    }
  });

  it('turns a numeric channel id into a number, never a string', () => {
    expect(parseChannelReference('-1001234567890')).toEqual({
      chatId: -1001234567890,
      handle: null,
    });
    // The id branch wins over the handle branch even with link noise around it.
    expect(parseChannelReference('https://t.me/-1001234567890')).toEqual({
      chatId: -1001234567890,
      handle: null,
    });
    // A channel id is always negative; a bare number is a user id, which the parser refuses
    // instead of letting the Bot API answer "not found" for input the client called valid.
    expect(parseChannelReference('123456')).toBeNull();
  });

  it('drops the query and fragment a pasted share link carries', () => {
    for (const raw of [
      'https://t.me/jarasapp_official?start=abc',
      'https://t.me/jarasapp_official#top',
      't.me/jarasapp_official/?start=abc',
    ]) {
      expect(parseChannelReference(raw)).toEqual({
        chatId: null,
        handle: '@jarasapp_official',
      });
    }
  });

  it('rejects anything that cannot be a chat id or a public handle', () => {
    for (const raw of [
      '',
      '   ',
      '@',
      'https://t.me/',
      'https://example.com/jarasapp_official',
      't.me',
      'no', // too short for a handle and not numeric
      'ab', // 2 chars
      '@1abc', // a handle cannot start with a digit
      'jaras app', // interior space
      'jarasapp-official', // dashes are not allowed in a public handle
      '@jarasapp_official2extra_long_suffix_here', // > 32 chars
      '-10012345678901234567', // 20 digits: outside the safe-integer range
    ]) {
      expect(parseChannelReference(raw), raw).toBeNull();
    }
  });
});
