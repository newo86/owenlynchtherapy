import { NextRequest, NextResponse } from 'next/server';
import { ipAllowed, noCache, passkeyRp, passkeyTablesReady } from '@/lib/adminPasskeys';

// Public: should the sign-in screen offer Face ID / Touch ID at all? True only
// on the live site with the passkey tables in place. Says nothing about
// whether any device is registered. Fails closed (false).
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!passkeyRp() || !(await ipAllowed('passkey-status', req, 60))) {
    return NextResponse.json({ available: false }, { headers: noCache });
  }
  return NextResponse.json({ available: await passkeyTablesReady() }, { headers: noCache });
}
