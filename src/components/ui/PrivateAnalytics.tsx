'use client';

import { Analytics } from '@vercel/analytics/next';
import { isPrivatePath } from '@/lib/analyticsConsent';

// Vercel Web Analytics (cookieless) records the page URL. Pages reached from a
// private link carry a live token in the query string or, for
// /agreement/<token>, in the path itself (the t/token stripping below cannot
// remove that), and a visit to them reveals someone is a client, so they are
// not recorded at all. The list is PRIVATE_PREFIXES in
// src/lib/analyticsConsent.ts, shared with the cookie banner and Google Tag
// Manager loader.

export default function PrivateAnalytics() {
  return (
    <Analytics
      beforeSend={event => {
        try {
          const url = new URL(event.url);
          if (isPrivatePath(url.pathname)) return null;
          url.searchParams.delete('token');
          url.searchParams.delete('t');
          return { ...event, url: url.toString() };
        } catch {
          return null;
        }
      }}
    />
  );
}
