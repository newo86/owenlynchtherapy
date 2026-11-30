'use client';

import { usePathname } from 'next/navigation';
import { PRIVATE_PATH } from './PrivateAnalytics';

/** The Tag Manager <noscript> iframe, left out on private pages (same list as
 *  the GTM script in layout.tsx and the Vercel Analytics filter). */
export default function GtmNoscript({ gtm }: { gtm: string }) {
  const path = usePathname() ?? '';
  if (PRIVATE_PATH.test(path)) return null;
  return (
    <noscript dangerouslySetInnerHTML={{ __html: `<iframe src="https://www.googletagmanager.com/ns.html?id=${encodeURIComponent(gtm)}" height="0" width="0" style="display:none;visibility:hidden"></iframe>` }} />
  );
}
