'use client';

import { OPEN_EVENT } from '@/lib/analyticsConsent';

/** Footer link that reopens the cookie banner. */
export default function CookieSettingsLink({ className = '' }: { className?: string }) {
  return (
    <button type="button" className={className} onClick={() => window.dispatchEvent(new Event(OPEN_EVENT))}>
      Cookie settings
    </button>
  );
}
