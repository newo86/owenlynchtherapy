import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/adminAuth';
import { cookies } from 'next/headers';
import { buildAuthUrl } from '@/lib/googleOAuth';
import { issueOAuthState, OAUTH_STATE_TTL_SECONDS } from '@/lib/googleOAuthState';

// POST /api/auth/google — initiates OAuth. Requires admin Bearer auth.
// Returns { url } for the client to redirect the user's browser to.
export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;

  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET || !process.env.GOOGLE_REDIRECT_URI) {
    return NextResponse.json(
      { error: 'Google OAuth not configured — set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI.' },
      { status: 500 }
    );
  }

  const state = issueOAuthState();
  if (!state) {
    return NextResponse.json({ error: 'Signing secret not configured.' }, { status: 500 });
  }
  const cookieStore = await cookies();
  cookieStore.set('google_oauth_state', state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: OAUTH_STATE_TTL_SECONDS,
  });

  const url = buildAuthUrl(state);
  return NextResponse.json({ url }, { headers: { 'Cache-Control': 'no-store' } });
}
