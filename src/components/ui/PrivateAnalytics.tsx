'use client';

import { Analytics } from '@vercel/analytics/next';

// Vercel Web Analytics records the page URL. Pages reached from a private
// link (intake, questionnaires, unsubscribe, waiting-list replies, "sign the agreement again") carry a live token in the
// query string or, for /agreement/<token>, in the path itself (the t/token
// stripping below cannot remove that, so the prefix MUST be listed here), and a visit to them reveals someone is a client, so they are not
// recorded at all. Keep this list in step with the GTM exclusion in
// src/app/layout.tsx.
export const PRIVATE_PATH = /^\/(admin|intake|unsubscribe|values|preferences|waitlist|agreement|payment-confirmed)(\/|$)/;

export default function PrivateAnalytics() {
  return (
    <Analytics
      beforeSend={event => {
        try {
          const url = new URL(event.url);
          if (PRIVATE_PATH.test(url.pathname)) return null;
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
