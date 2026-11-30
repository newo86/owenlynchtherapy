// Cookie consent for Google Analytics (Irish ePrivacy S.I. 336/2011, DPC
// guidance): Google Tag Manager is requested ONLY after the visitor accepts,
// and never on private pages. Pure helpers; no browser access here.

export const CONSENT_KEY = 'ol-analytics-consent';
/** The choice is remembered for about 6 months, then asked again. */
export const CONSENT_MONTHS = 6;
export const OPEN_EVENT = 'ol-open-cookie-settings';
export const CHANGE_EVENT = 'ol-consent-change';

export type Choice = 'accepted' | 'rejected';

/** What is stored: the choice and when it was made. */
export function serialiseConsent(choice: Choice, now: Date): string {
  return JSON.stringify({ v: choice, t: now.getTime() });
}

/** The saved choice, or null when nothing valid is saved or it is over 6 months old. */
export function parseConsent(raw: string | null | undefined, now: Date): Choice | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as { v?: unknown; t?: unknown };
    if ((o.v !== 'accepted' && o.v !== 'rejected') || typeof o.t !== 'number' || !Number.isFinite(o.t)) return null;
    const expires = new Date(o.t);
    expires.setMonth(expires.getMonth() + CONSENT_MONTHS);
    if (now.getTime() >= expires.getTime() || o.t > now.getTime() + 60_000) return null;
    return o.v;
  } catch {
    return null;
  }
}

/** Pages that carry private links or clinical data: no analytics, no banner. Same list as the GTM
 *  exclusion used to be; also used by PrivateAnalytics (Vercel). */
export const PRIVATE_PREFIXES = ['admin', 'intake', 'unsubscribe', 'values', 'preferences', 'check-in', 'waitlist', 'agreement', 'payment-confirmed', 'admin-demo'] as const;

export function isPrivatePath(pathname: string): boolean {
  return PRIVATE_PREFIXES.some(p => pathname === `/${p}` || pathname.startsWith(`/${p}/`));
}

/** Tag Manager may load only with consent and off private paths. */
export function mayLoadAnalytics(choice: Choice | null, pathname: string): boolean {
  return choice === 'accepted' && !isPrivatePath(pathname);
}

/** The banner shows on public pages until a choice is made, or when reopened from "Cookie settings". */
export function showBanner(choice: Choice | null, pathname: string, reopened: boolean): boolean {
  return !isPrivatePath(pathname) && (choice === null || reopened);
}

/** Names of Google Analytics cookies in a document.cookie string (_ga, _ga_XXXX, _gid, _gat…). */
export function gaCookieNames(cookie: string): string[] {
  return cookie.split(';').map(c => c.split('=')[0].trim()).filter(n => /^(_ga|_gid|_gat|_gcl_)/.test(n));
}

/** What this browser tab has done so far. Lives on `window`, so it resets only on a full page load. */
export interface TabState { privateSeen: boolean; gtmLoaded: boolean }

/**
 * What to do when the path or the choice changes. In-app navigation and Back keep
 * the same page, and GA4 records history changes, so a tab that has shown a
 * private URL must NEVER load Tag Manager; and if it is already loaded when the
 * tab reaches a private path, a full reload clears it.
 */
export function nextAnalyticsAction(state: TabState, choice: Choice | null, pathname: string): { state: TabState; action: 'load' | 'reload' | 'none' } {
  if (isPrivatePath(pathname)) {
    return { state: { ...state, privateSeen: true }, action: state.gtmLoaded ? 'reload' : 'none' };
  }
  if (!state.privateSeen && !state.gtmLoaded && mayLoadAnalytics(choice, pathname)) {
    return { state: { ...state, gtmLoaded: true }, action: 'load' };
  }
  return { state, action: 'none' };
}

/** The tab's starting state. A same-origin referrer that was a private page counts as a
 *  private URL already seen (a link opened in a new tab from a private page), so the
 *  tab can never pass a token URL to analytics as page_referrer. */
export function initialTabState(referrer: string, ownOrigin: string): TabState {
  let privateSeen = false;
  try {
    const r = new URL(referrer);
    privateSeen = r.origin === ownOrigin && isPrivatePath(r.pathname);
  } catch { /* no referrer */ }
  return { privateSeen, gtmLoaded: false };
}
