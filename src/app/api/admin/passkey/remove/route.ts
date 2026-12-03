import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/adminAuth';
import { supabaseAdmin } from '@/lib/supabase';
import { passkeyRemovedEmail, sendAdminPasswordEmail } from '@/lib/adminPasswordEmail';
import { noCache } from '@/lib/adminPasskeys';

// Settings > Account > Sign-in devices > Remove. Marks the key revoked (the row
// stays as a record); that device then needs the password and code again.
export const dynamic = 'force-dynamic';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  let body: { id?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400, headers: noCache }); }
  const id = typeof body.id === 'string' ? body.id : '';
  if (!UUID.test(id)) return NextResponse.json({ error: 'That device was not found.' }, { status: 400, headers: noCache });

  const { data, error } = await supabaseAdmin
    .from('admin_passkeys')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', id)
    .is('revoked_at', null)
    .select('id, device_label, backed_up')
    .maybeSingle();
  if (error) return NextResponse.json({ error: 'Could not remove it. Nothing was changed; try again.' }, { status: 503, headers: noCache });
  if (!data) return NextResponse.json({ error: 'That device was already removed.' }, { status: 404, headers: noCache });

  await sendAdminPasswordEmail(passkeyRemovedEmail(String(data.device_label), new Date(), Boolean(data.backed_up)), `admin-passkey-removed/${id}`);
  return NextResponse.json({ ok: true }, { headers: noCache });
}
