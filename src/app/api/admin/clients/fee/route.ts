import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/adminAuth';
import { supabaseAdmin, dbError } from '@/lib/supabase';
import { parseEuroAmount, startOfDublinToday, summariseReprice } from '@/lib/sessionFee';

// Change a client's fee (client record -> "Fee"). Whole euros, 1–500.
//
//   POST { client_id, fee_eur, dry_run: true } -> { count, last }: how many
//        booked sessions would change and the date of the last one. Nothing saved.
//   POST { client_id, fee_eur }                -> saves clients.session_fee and
//        re-prices that client's sessions that are still scheduled AND unpaid
//        from the start of today (Europe/Dublin) on.
//
// Paid, refunded, cancelled, attended and past sessions are never touched (the
// update is conditional on exactly that), so receipts already sent stay true.
// Why the sessions too: the ongoing-series job copies the fee of the latest
// live session, so the old price would otherwise keep propagating.
// No email, and no Google Calendar write (the fee isn't in calendar events).
// Admin session required.

export const dynamic = 'force-dynamic';
const noCache = { 'Cache-Control': 'no-store, no-cache' };

export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;

  let body: { client_id?: unknown; fee_eur?: unknown; dry_run?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const clientId = typeof body.client_id === 'string' && /^[0-9a-f-]{36}$/i.test(body.client_id) ? body.client_id : null;
  if (!clientId) return NextResponse.json({ error: 'client_id is required' }, { status: 400 });
  const cents = parseEuroAmount(body.fee_eur);
  if (cents === null) {
    return NextResponse.json({ error: 'Whole euros only, e.g. 80 (from €1 to €500).' }, { status: 400 });
  }

  const { data: client, error: clientErr } = await supabaseAdmin.from('clients').select('id').eq('id', clientId).maybeSingle();
  if (clientErr) {
    console.error('[clients/fee] read error:', dbError(clientErr));
    return NextResponse.json({ error: 'Couldn’t read the client just now. Nothing was changed.' }, { status: 503, headers: noCache });
  }
  if (!client) return NextResponse.json({ error: 'Client not found' }, { status: 404 });

  const from = startOfDublinToday();

  if (body.dry_run === true) {
    const { data, error } = await supabaseAdmin.from('sessions')
      .select('session_date, status, payment_status')
      .eq('client_id', clientId).eq('status', 'scheduled').eq('payment_status', 'unpaid')
      .gte('session_date', from).limit(1000);
    if (error || !data) {
      console.error('[clients/fee] preview error:', error ? dbError(error) : 'no data');
      return NextResponse.json({ error: 'Couldn’t read the sessions just now. Nothing was changed.' }, { status: 503, headers: noCache });
    }
    const { count, last } = summariseReprice(data, from);
    return NextResponse.json({ ok: true, dry_run: true, count, last }, { headers: noCache });
  }

  const { error: upErr } = await supabaseAdmin.from('clients').update({ session_fee: cents }).eq('id', clientId);
  if (upErr) {
    console.error('[clients/fee] client update error:', dbError(upErr));
    return NextResponse.json({ error: 'That did not work. Nothing was changed.' }, { status: 500, headers: noCache });
  }
  const { data: changed, error: sessErr } = await supabaseAdmin.from('sessions')
    .update({ fee: cents })
    .eq('client_id', clientId).eq('status', 'scheduled').eq('payment_status', 'unpaid')
    .gte('session_date', from)
    .select('session_date');
  if (sessErr) {
    console.error('[clients/fee] sessions update error:', dbError(sessErr));
    return NextResponse.json({
      error: 'The client’s fee was changed, but their booked sessions couldn’t be updated. Try again.',
      client_updated: true,
    }, { status: 500, headers: noCache });
  }
  const { count, last } = summariseReprice(
    (changed ?? []).map(r => ({ session_date: r.session_date as string, status: 'scheduled', payment_status: 'unpaid' })), from);
  console.log(`[clients/fee] fee changed; ${count} booked session(s) updated`);
  return NextResponse.json({ ok: true, success: true, count, last }, { headers: noCache });
}
