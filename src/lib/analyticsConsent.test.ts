import { describe, it, expect } from 'vitest';
import {
  serialiseConsent, parseConsent, isPrivatePath, mayLoadAnalytics, showBanner, gaCookieNames, PRIVATE_PREFIXES,
} from './analyticsConsent';

const now = new Date('2026-12-01T12:00:00Z');

describe('saved choice', () => {
  it('round-trips and lasts 6 months', () => {
    expect(parseConsent(serialiseConsent('accepted', now), now)).toBe('accepted');
    expect(parseConsent(serialiseConsent('rejected', now), new Date('2027-05-30T00:00:00Z'))).toBe('rejected');
    expect(parseConsent(serialiseConsent('accepted', now), new Date('2027-06-02T00:00:00Z'))).toBeNull();
  });
  it('treats missing, broken or odd values as no choice', () => {
    for (const bad of [null, undefined, '', 'accepted', '{', '{"v":"yes","t":1}', '{"v":"accepted"}', '{"v":"accepted","t":"x"}']) {
      expect(parseConsent(bad, now)).toBeNull();
    }
    expect(parseConsent(serialiseConsent('accepted', new Date('2030-01-01T00:00:00Z')), now)).toBeNull();
  });
});

describe('when Google may load', () => {
  it('only after Accept, never on private pages', () => {
    expect(mayLoadAnalytics(null, '/')).toBe(false);
    expect(mayLoadAnalytics('rejected', '/')).toBe(false);
    expect(mayLoadAnalytics('accepted', '/')).toBe(true);
    expect(mayLoadAnalytics('accepted', '/services')).toBe(true);
    for (const p of PRIVATE_PREFIXES) {
      expect(mayLoadAnalytics('accepted', `/${p}`)).toBe(false);
      expect(mayLoadAnalytics('accepted', `/${p}/abc`)).toBe(false);
    }
    expect(mayLoadAnalytics('accepted', '/admin-demo')).toBe(true);
    expect(isPrivatePath('/agreementx')).toBe(false);
  });
});

describe('the banner', () => {
  it('shows until a choice is made, on public pages only, and again when reopened', () => {
    expect(showBanner(null, '/', false)).toBe(true);
    expect(showBanner('accepted', '/', false)).toBe(false);
    expect(showBanner('rejected', '/', false)).toBe(false);
    expect(showBanner('rejected', '/', true)).toBe(true);
    expect(showBanner(null, '/admin/intake', false)).toBe(false);
    expect(showBanner(null, '/agreement/abc', true)).toBe(false);
  });
});

describe('Google cookies', () => {
  it('picks out _ga cookies only', () => {
    expect(gaCookieNames('a=1; _ga=GA1.2.3; _ga_ABC123=x; _gid=1; session=z; _gat=1')).toEqual(['_ga', '_ga_ABC123', '_gid', '_gat']);
    expect(gaCookieNames('')).toEqual([]);
  });
});
