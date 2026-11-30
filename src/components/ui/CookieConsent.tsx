'use client';

// Cookie banner + consent-gated Google Tag Manager (public pages only).
// Nothing from googletagmanager.com is requested until the visitor presses
// Accept; Reject (or no answer) loads nothing. The choice is kept in
// localStorage for about 6 months. "Cookie settings" in the footer reopens it.
// Vercel Web Analytics is cookieless and is handled separately.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  CHANGE_EVENT, CONSENT_KEY, OPEN_EVENT, gaCookieNames, initialTabState, nextAnalyticsAction, parseConsent, serialiseConsent, showBanner,
  type Choice, type TabState,
} from '@/lib/analyticsConsent';

function readRaw(): string | null {
  try { return window.localStorage.getItem(CONSENT_KEY); } catch { return null; }
}
function subscribe(cb: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, cb);
  window.addEventListener('storage', cb);
  return () => { window.removeEventListener(CHANGE_EVENT, cb); window.removeEventListener('storage', cb); };
}

function save(choice: Choice) {
  try { window.localStorage.setItem(CONSENT_KEY, serialiseConsent(choice, new Date())); } catch { /* private mode: the choice lasts this page only */ }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Remove the Google cookies this page can see (on this host and its parent domain). */
function clearGaCookies() {
  const host = window.location.hostname;
  const parts = host.split('.');
  const domains = ['', host, ...(parts.length > 2 ? [`.${parts.slice(-2).join('.')}`] : [`.${host}`])];
  for (const name of gaCookieNames(document.cookie)) {
    for (const d of domains) {
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${d ? `; domain=${d}` : ''}`;
    }
  }
}

type Win = Record<string, unknown> & { __olTab?: TabState };
const tab = (): TabState => ((window as unknown as Win).__olTab ??= initialTabState(document.referrer, window.location.origin));
const setTab = (t: TabState) => { (window as unknown as Win).__olTab = t; };

function loadGtm(id: string) {
  const w = window as unknown as Record<string, unknown>;
  const layer = (w.dataLayer = (w.dataLayer as unknown[]) ?? []) as unknown[];
  layer.push({ 'gtm.start': new Date().getTime(), event: 'gtm.js' });
  const s = document.createElement('script');
  s.async = true;
  s.src = `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(id)}`;
  document.head.appendChild(s);
}

/** Tell Google Consent Mode analytics is denied (gtag-style, which needs an Arguments object). */
function denyAnalytics() {
  const w = window as unknown as Record<string, unknown>;
  const layer = (w.dataLayer = (w.dataLayer as unknown[]) ?? []) as unknown[];
  (function gtag(..._args: unknown[]) { layer.push(arguments); })('consent', 'update', { analytics_storage: 'denied' }); // eslint-disable-line prefer-rest-params
}

const btn = 'min-h-[44px] min-w-[110px] rounded-md border-2 border-[#2A4D3C] bg-[#2A4D3C] px-5 py-2 text-base font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2A4D3C]';

export default function CookieConsent({ gtm }: { gtm: string }) {
  const pathname = usePathname() ?? '/';
  const raw = useSyncExternalStore(subscribe, readRaw, () => 'server');
  const [reopened, setReopened] = useState(false);
  const [navH, setNavH] = useState(0);
  const bannerRef = useRef<HTMLDivElement>(null);
  const acceptRef = useRef<HTMLButtonElement>(null);
  const choice = raw === 'server' ? null : parseConsent(raw, new Date());
  const hydrated = raw !== 'server';

  useEffect(() => {
    const open = () => setReopened(true);
    window.addEventListener(OPEN_EVENT, open);
    return () => window.removeEventListener(OPEN_EVENT, open);
  }, []);

  useEffect(() => {
    // The tab's history is what matters: see nextAnalyticsAction.
    const step = nextAnalyticsAction(tab(), hydrated ? choice : null, pathname);
    setTab(step.state);
    if (step.action === 'reload') { window.location.reload(); return; }
    if (step.action === 'load' && gtm) loadGtm(gtm);
    if (hydrated && choice === 'rejected') clearGaCookies();
  }, [gtm, hydrated, choice, pathname]);

  const visible = !!gtm && hydrated && showBanner(choice, pathname, reopened);

  // Reserve the banner's height (and the phone nav's, which it sits above) so
  // the end of the page and the footer can still be scrolled clear of it.
  useEffect(() => {
    const el = bannerRef.current;
    if (!visible || !el) return;
    const nav = document.querySelector<HTMLElement>('nav[aria-label="Mobile navigation"]');
    const measure = () => {
      const navH = nav?.offsetHeight ?? 0;
      setNavH(navH);
      document.body.style.paddingBottom = `${el.offsetHeight + navH}px`;
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (nav) ro.observe(nav);
    return () => { ro.disconnect(); document.body.style.paddingBottom = ''; };
  }, [visible]);

  // Reopened from the footer: start on Accept.
  useEffect(() => {
    if (visible && reopened) acceptRef.current?.focus();
  }, [visible, reopened]);

  if (!visible) return null;

  const decide = (c: Choice) => {
    const fromReopen = reopened;
    setReopened(false);
    const wasLoaded = tab().gtmLoaded;
    if (c === 'rejected') {
      clearGaCookies();
      if (wasLoaded) denyAnalytics();
    }
    save(c);
    // Withdrawing consent stops tracking at once: reload so Tag Manager is gone.
    if (c === 'rejected' && wasLoaded) { window.location.reload(); return; }
    if (fromReopen) window.setTimeout(() => document.getElementById('cookie-settings')?.focus(), 0);
  };

  return (
    <div
      ref={bannerRef}
      role="region"
      aria-label="Cookie choices"
      className="fixed inset-x-0 bottom-0 z-[110] border-t-2 px-4 pb-4 pt-4 md:px-8 md:pb-[max(1rem,env(safe-area-inset-bottom))]"
      style={{ backgroundColor: '#F5F0E8', borderColor: '#2A4D3C', ...(navH ? { bottom: navH } : {}) }}
    >
      <div className="mx-auto flex max-w-5xl flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div>
          <p className="text-base" style={{ color: '#222', lineHeight: 1.6 }}>
            I use Google Analytics cookies to see how people find this site. They only run if you accept.{' '}
            <Link href="/privacy" className="underline underline-offset-2 rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2A4D3C]" style={{ color: '#2A4D3C', fontWeight: 600 }}>
              Privacy policy
            </Link>
          </p>
          {reopened && choice && (
            <p className="mt-1 text-base" style={{ color: '#222', lineHeight: 1.6 }}>
              You chose to {choice === 'accepted' ? 'accept' : 'reject'} these cookies. You can change that here.
            </p>
          )}
        </div>
        <div className="flex gap-3">
          <button ref={acceptRef} type="button" className={btn} onClick={() => decide('accepted')}>Accept</button>
          <button type="button" className={btn} onClick={() => decide('rejected')}>Reject</button>
        </div>
      </div>
    </div>
  );
}
