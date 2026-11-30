import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// The GTM exclusion (layout.tsx) and PRIVATE_PATH (PrivateAnalytics.tsx) must
// list the same private prefixes. A token in the URL path, like
// /agreement/<token>, is not removed by the t/token query stripping.
function prefixes(file: string, re: RegExp): string[] {
  const m = re.exec(readFileSync(file, 'utf8'));
  if (!m) throw new Error(`no private-path list found in ${file}`);
  return m[1].split('|').sort();
}

describe('private analytics exclusions', () => {
  const gtm = prefixes('src/app/layout.tsx', /\^\\\\\/\(([a-z|-]+)\)/);
  const vercel = prefixes('src/components/ui/PrivateAnalytics.tsx', /PRIVATE_PATH = \/\^\\\/\(([a-z|-]+)\)/);
  it('are identical and include agreement', () => {
    expect(gtm).toEqual(vercel);
    expect(vercel).toContain('agreement');
    for (const p of ['admin', 'intake', 'unsubscribe', 'values', 'preferences', 'waitlist', 'payment-confirmed']) expect(vercel).toContain(p);
  });
});
