import { randomUUID } from 'crypto';
import { after, NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getConnectedEmail, getOAuthClient, saveTokens } from '@/lib/googleOAuth';
import { isValidOAuthState } from '@/lib/googleOAuthState';
import { calendarConnectedEmail } from '@/lib/googleConnectedEmail';
import { sendAdminPasswordEmail } from '@/lib/adminPasswordEmail';

/** Tells the practice a calendar was connected. Best effort: never throws. */
async function notifyConnected() {
  try {
    const account = await getConnectedEmail().catch(() => null);
    // A key per connection, not per state: a state can be used again within its
    // 10 minutes, and a second connection must never go unannounced.
    const sent = await sendAdminPasswordEmail(calendarConnectedEmail(account, new Date()), `gcal-connected-${randomUUID()}`);
    if (!sent) console.error('[google callback] connection notice was not sent');
  } catch {
    console.error('[google callback] connection notice failed');
  }
}

// GET /api/auth/google/callback?code=…&state=…
// Verifies the server-signed state (and that it matches the cookie), exchanges code for tokens, stores them, and bounces
// the user back to /admin/intake with a success or error flag.
export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get('code');
  const state = req.nextUrl.searchParams.get('state');
  const error = req.nextUrl.searchParams.get('error');

  const adminUrl = new URL('/admin/intake', req.url);

  if (error) {
    adminUrl.searchParams.set('gcal', 'error');
    adminUrl.searchParams.set('reason', error);
    return NextResponse.redirect(adminUrl);
  }

  if (!code || !state) {
    adminUrl.searchParams.set('gcal', 'error');
    adminUrl.searchParams.set('reason', 'missing_code_or_state');
    return NextResponse.redirect(adminUrl);
  }

  const cookieStore = await cookies();
  const storedState = cookieStore.get('google_oauth_state')?.value;
  cookieStore.delete('google_oauth_state');

  // Signed by this server, unexpired, AND the one this browser was given.
  if (!storedState || !isValidOAuthState(state) || storedState !== state) {
    adminUrl.searchParams.set('gcal', 'error');
    adminUrl.searchParams.set('reason', 'state_mismatch');
    return NextResponse.redirect(adminUrl);
  }

  try {
    const client = getOAuthClient();
    const { tokens } = await client.getToken(code);

    if (!tokens.access_token) {
      adminUrl.searchParams.set('gcal', 'error');
      adminUrl.searchParams.set('reason', 'no_access_token');
      return NextResponse.redirect(adminUrl);
    }

    await saveTokens({
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token ?? null,
      scope: tokens.scope ?? null,
      token_type: tokens.token_type ?? null,
      expiry_date: tokens.expiry_date ?? null,
    });

    // Runs after the response, so a slow or failed email can't affect this.
    after(() => notifyConnected());

    adminUrl.searchParams.set('gcal', 'connected');
    return NextResponse.redirect(adminUrl);
  } catch (err) {
    console.error('[google callback] exchange error:', err instanceof Error ? err.message : 'unknown');
    adminUrl.searchParams.set('gcal', 'error');
    adminUrl.searchParams.set('reason', 'exchange_failed');
    return NextResponse.redirect(adminUrl);
  }
}
