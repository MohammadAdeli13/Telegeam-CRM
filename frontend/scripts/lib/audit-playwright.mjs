/**
 * audit-playwright — resolve a Playwright module without adding a dependency.
 *
 * The audit harness is deliberately dependency-free: `scripts/ui-visual-audit.mjs`
 * does not declare Playwright, it finds whatever the machine already has. The v0.4.0
 * sweep wrapper (`scripts/ui-audit-v040.mjs`) needs the same browser for its contact
 * sheets, so the probe order lives here once and both scripts import it.
 *
 * Probe order (first hit wins):
 *   1. `$PLAYWRIGHT_MODULE` (a module dir or its index.mjs)
 *   2. bare `playwright`
 *   3. `~/.npm/_npx/* /node_modules/playwright/index.mjs`
 *   4. `/usr/local/nvm/versions/node/* /lib/node_modules/playwright/index.mjs`
 *
 * Returns the resolved `chromium` export, or null (after printing the probe log).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function listDirectory(directory) {
  try {
    return fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
}

export function playwrightProbes() {
  const probes = [];
  const envModule = process.env.PLAYWRIGHT_MODULE;
  if (envModule) {
    const resolved =
      fs.existsSync(envModule) && fs.statSync(envModule).isDirectory() ? path.join(envModule, 'index.mjs') : envModule;
    probes.push({
      label: `PLAYWRIGHT_MODULE -> ${resolved}`,
      load: () => import(pathToFileURL(resolved).href),
    });
  }

  probes.push({ label: "bare 'playwright'", load: () => import('playwright') });

  const npxRoot = path.join(os.homedir(), '.npm', '_npx');
  const npxCandidates = listDirectory(npxRoot)
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(npxRoot, entry.name, 'node_modules', 'playwright', 'index.mjs'))
    .filter((file) => fs.existsSync(file))
    .sort();
  for (const file of npxCandidates) {
    probes.push({ label: file, load: () => import(pathToFileURL(file).href) });
  }

  const nvmRoot = '/usr/local/nvm/versions/node';
  const nvmCandidates = listDirectory(nvmRoot)
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(nvmRoot, entry.name, 'lib', 'node_modules', 'playwright', 'index.mjs'))
    .filter((file) => fs.existsSync(file))
    .sort();
  for (const file of nvmCandidates) {
    probes.push({ label: file, load: () => import(pathToFileURL(file).href) });
  }

  return probes;
}

/** §4.2 — first hit wins; returns `chromium` or null. */
export async function resolvePlaywright() {
  process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.join(os.homedir(), '.cache', 'ms-playwright');

  const errors = [];
  const probes = playwrightProbes();
  for (const probe of probes) {
    try {
      const module = await probe.load();
      const chromium = module.chromium ?? module.default?.chromium;
      if (chromium) {
        process.stdout.write(`Playwright: ${probe.label}\n`);
        return chromium;
      }
      errors.push(`${probe.label}: module loaded without a chromium export`);
    } catch (error) {
      errors.push(`${probe.label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  process.stderr.write(
    [
      'ui-visual-audit: no Playwright module found. Probed, in order:',
      '  1. $PLAYWRIGHT_MODULE (path to the module dir or its index.mjs)',
      "  2. bare 'playwright'",
      '  3. ~/.npm/_npx/*/node_modules/playwright/index.mjs',
      '  4. /usr/local/nvm/versions/node/*/lib/node_modules/playwright/index.mjs',
      ...errors.map((entry) => `  - ${entry}`),
      '',
    ].join('\n'),
  );
  return null;
}
