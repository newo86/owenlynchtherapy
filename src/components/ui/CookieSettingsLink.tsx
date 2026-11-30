'use client';

import { usePathname } from 'next/navigation';
import { OPEN_EVENT, isPrivatePath } from '@/lib/analyticsConsent';
import { PRACTICE } from '@/practice.config';

/** Footer link that reopens the cookie banner. Only shown where the banner can
 *  appear: Google Analytics is configured and the page is public. */
export default function CookieSettingsLink({ className = '' }: { className?: string }) {
  const pathname = usePathname() ?? '/';
  if (!PRACTICE.gtmId || isPrivatePath(pathname)) return null;
  return (
    <button id="cookie-settings" type="button" className={`inline-flex min-h-[44px] items-center ${className}`} onClick={() => window.dispatchEvent(new Event(OPEN_EVENT))}>
      Cookie settings
    </button>
  );
}
