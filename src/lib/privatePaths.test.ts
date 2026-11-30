import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PRIVATE_PREFIXES } from './analyticsConsent';

// Every page reached by a private link must be kept out of analytics
// (PRIVATE_PREFIXES) AND send `Referrer-Policy: no-referrer` (next.config.ts).
// The two lists live apart; this keeps them from drifting (Nov 2026: /ocir
// was added to one and not the other).
describe('private pages', () => {
  it('every analytics-private page also sends no-referrer', () => {
    const config = readFileSync(join(process.cwd(), 'next.config.ts'), 'utf8');
    const block = config.slice(config.indexOf("headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }]") - 600);
    for (const p of PRIVATE_PREFIXES) {
      expect(block, `/${p} is missing from the no-referrer list in next.config.ts`).toMatch(new RegExp(`'/${p}(/:path\\*)?'`));
    }
  });
});
