// Finds Playwright: a local install first, then PLAYWRIGHT_CORE_PATH if set.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const candidates = ['playwright', 'playwright-core', process.env.PLAYWRIGHT_CORE_PATH].filter(Boolean);
let lib = null;
for (const c of candidates) { try { lib = require(c); break; } catch { /* try the next one */ } }
if (!lib) {
  console.error('Playwright not found. Run: npm i --no-save playwright && npx playwright install chromium');
  process.exit(1);
}
export const { chromium } = lib;
