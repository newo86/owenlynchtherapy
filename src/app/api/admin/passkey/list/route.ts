import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/adminAuth';
import { supabaseAdmin } from '@/lib/supabase';
import { noCache, passkeyRp } from '@/lib/adminPasskeys';

// Settings > Account > Sign-in devices. Names and dates only: never a key.
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  const { data, error } = await supabaseAdmin
    .from('admin_passkeys')
    .select('id, device_label, created_at, last_used_at, backed_up')
    .is('revoked_at', null)
    .order('created_at', { ascending: true });
  // Missing table (migration not run): nothing to show, and adding is off.
  if (error) return NextResponse.json({ devices: [], available: false }, { headers: noCache });
  const devices = (data ?? []).map(d => ({ id: d.id, label: d.device_label, created_at: d.created_at, last_used_at: d.last_used_at ?? null, synced: Boolean(d.backed_up) }));
  return NextResponse.json({ devices, available: passkeyRp() !== null }, { headers: noCache });
}
