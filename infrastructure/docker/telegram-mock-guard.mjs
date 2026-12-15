// =============================================================================
// Telegram CRM — body-aware guard in front of the nginx Bot API mock
// (`telegram-mock-guard`, e2e profile only).
//
// Why this exists: production dropped every «موجود شد» reminder, stock alert and
// digital-delivery DM with «400 Bad Request: BUTTON_URL_INVALID». The sender built
// an InlineKeyboardButton.WithWebApp whose url was a
// https://t.me/{bot}/{short}?startapp=… Mini App *deep link*, and the Bot API
// refuses Telegram-owned domains inside web_app.url.
//
// The nginx mock cannot enforce that rule itself: nginx evaluates `if` in the
// rewrite phase, before the request body is read, so `$request_body` is always
// empty there. This guard reads the body, applies the real Bot API rule, and
// returns the exact 400 Telegram returns — so the E2E stack fails the same way
// production did instead of cheerfully answering 200.
//
// Contract: `/bot<token>/sendMessage` is rewritten to `/_mock/sendMessage` by
// nginx, which proxies the already-read body here. Any path is accepted; anything
// that is not a violation gets the canned success body nginx used to return.
// =============================================================================

import http from 'node:http';

const PORT = Number(process.env.GUARD_PORT ?? 8080);
const MAX_BODY_BYTES = 1_048_576;

/** Domains the Bot API refuses inside `web_app.url`. */
const TELEGRAM_HOSTS = new Set(['t.me', 'telegram.me', 'www.t.me', 'www.telegram.me']);

const SUCCESS_BODY = JSON.stringify({
  ok: true,
  result: { message_id: 1001, chat: { id: -1001234567890 }, date: 1765000000 },
});

const BAD_REQUEST_BODY = JSON.stringify({
  ok: false,
  error_code: 400,
  description: 'Bad Request: BUTTON_URL_INVALID',
});

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isTelegramHost(host) {
  return TELEGRAM_HOSTS.has(host) || host.endsWith('.t.me') || host.endsWith('.telegram.me');
}

/**
 * The violations the real Bot API answers 400 to, found anywhere in the body:
 *  * a `web_app.url` on a Telegram-owned domain (`BUTTON_URL_INVALID`),
 *  * a button `url` that is not an absolute https URL (`BUTTON_URL_INVALID`).
 */
function findViolation(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return 'the request body is not valid JSON';
  }

  const stack = [parsed];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;

    if (!Array.isArray(node)) {
      for (const [key, value] of Object.entries(node)) {
        if (key === 'web_app' && value && typeof value === 'object' && typeof value.url === 'string') {
          const host = hostOf(value.url);
          if (isTelegramHost(host)) {
            return `web_app.url points at the Telegram domain ${host}; a Mini App deep link must be a url button`;
          }
        }
        if (key === 'url' && typeof value === 'string' && !value.startsWith('https://')) {
          return `a button url must be an absolute https URL, got ${JSON.stringify(value.slice(0, 32))}`;
        }
      }
    }

    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') stack.push(value);
    }
  }

  return null;
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('request body exceeds the guard limit'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function send(response, status, body, reason) {
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
    ...(reason ? { 'x-mock-guard-violation': reason } : {}),
  });
  response.end(body);
}

const server = http.createServer(async (request, response) => {
  if (request.method !== 'POST') {
    send(response, 200, SUCCESS_BODY);
    return;
  }

  let body;
  try {
    body = await readBody(request);
  } catch (error) {
    console.error(`[telegram-mock-guard] unreadable body: ${error.message}`);
    send(response, 400, BAD_REQUEST_BODY);
    return;
  }

  if (body.length > 0) {
    const violation = findViolation(body);
    if (violation) {
      // Loud on purpose: a red E2E run must say *why*, and this line is the reason.
      console.error(`[telegram-mock-guard] 400 BUTTON_URL_INVALID — ${violation}`);
      send(response, 400, BAD_REQUEST_BODY, 'BUTTON_URL_INVALID');
      return;
    }
  }

  send(response, 200, SUCCESS_BODY);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[telegram-mock-guard] listening on :${PORT}`);
});
