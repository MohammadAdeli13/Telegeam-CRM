import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Reads the stylesheet `vite build` emitted, rebuilding first when `dist/` is
 * missing or older than its inputs (`pnpm test` runs before `pnpm build` in the
 * gate chain, so "stale dist" is the normal case, never a skip).
 *
 * A source scan can only prove what the token layer says; several guards need
 * what the Tailwind pipeline actually ships (`.rounded-control`,
 * `.rounded-card`, no Telegram theme variables). Building is therefore part of
 * the read, not an optional extra.
 *
 * Vitest runs test files in parallel workers, so two files can ask at the same
 * moment. A lock file in `dist/` serialises the build; the loser waits, then
 * observes the fresh output and skips its own build.
 */
const ROOT = path.resolve(__dirname, '..', '..', '..');
const VITE_BIN = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const ASSETS_DIR = path.join(ROOT, 'dist', 'assets');
const LOCK_PATH = path.join(ROOT, 'dist', '.test-build-lock');
const LOCK_TIMEOUT_MS = 180_000;

/** Newest mtime of anything the stylesheet is compiled from. */
function newestInputMtime(dir: string, newest = 0): number {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      newest = newestInputMtime(fullPath, newest);
    } else if (/\.(css|tsx?|json)$/.test(entry.name)) {
      newest = Math.max(newest, fs.statSync(fullPath).mtimeMs);
    }
  }
  return newest;
}

function cssFiles(): string[] {
  return fs.existsSync(ASSETS_DIR)
    ? fs.readdirSync(ASSETS_DIR).filter((name) => name.endsWith('.css'))
    : [];
}

function isStale(): boolean {
  const existing = cssFiles();
  const builtAt = existing.length
    ? Math.max(...existing.map((name) => fs.statSync(path.join(ASSETS_DIR, name)).mtimeMs))
    : 0;
  const inputs = Math.max(
    newestInputMtime(path.join(ROOT, 'src')),
    ...['package.json', 'pnpm-lock.yaml'].map((name) => {
      const file = path.join(ROOT, name);
      return fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0;
    }),
  );
  return builtAt < inputs;
}

function sleepSync(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function buildOnce(): void {
  fs.mkdirSync(path.join(ROOT, 'dist'), { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let locked = false;
  while (!locked) {
    try {
      fs.writeFileSync(LOCK_PATH, String(process.pid), { flag: 'wx' });
      locked = true;
    } catch {
      if (Date.now() > deadline) {
        throw new Error(`builtCss: timed out waiting for ${LOCK_PATH}`);
      }
      sleepSync(200);
    }
  }
  try {
    if (isStale()) {
      execFileSync(process.execPath, [VITE_BIN, 'build'], { cwd: ROOT, stdio: 'ignore' });
    }
  } finally {
    fs.rmSync(LOCK_PATH, { force: true });
  }
}

/** Every emitted stylesheet, concatenated. Rebuilds first when stale. */
export function builtCss(): string {
  if (isStale()) {
    buildOnce();
  }
  const files = cssFiles();
  if (files.length === 0) {
    throw new Error(`builtCss: ${ASSETS_DIR} holds no .css file`);
  }
  return files.map((name) => fs.readFileSync(path.join(ASSETS_DIR, name), 'utf8')).join('\n');
}
