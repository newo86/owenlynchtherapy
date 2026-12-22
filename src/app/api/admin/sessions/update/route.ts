import { NextRequest, NextResponse } from 'next/server';
import { cantBePaidMessage, feeCanBePaid } from '@/lib/cancellations';
import { onlyIfStillPayable } from '@/lib/feePaidGuard';
import { withOptionalColumns } from '@/lib/optionalColumns';
import { requireAdmin } from '@/lib/adminAuth';
import { supabaseAdmin, dbError } from '@/lib/supabase';
import { moveReminderDay } from '@/lib/reminderReset';
import { moveSessionEvent, removeSessionEvent, addSessionEvent, type GoogleResult } from '@/lib/googleSessionEvents';
import { sessionEventFields } from '@/lib/calendarFix';
import { localDublinToUtcIso } from '@/lib/dateUtils';
import { sessionKind, ONLINE_LOCATION, ONLINE_JOIN_LINE, inPersonAddressFor } from '@/lib/emailTemplates';

const noCache = { 'Cache-Control': 'no-store, no-cache' };
const VALID_FORMATS = ['in_person', 'online'];
const VALID_PAYMENT = ['paid', 'unpaid', 'refunded'];
const VALID_STATUS = ['scheduled', 'attended', 'cancelled', 'no_show'];
const CHANGED_SINCE_OPENED = 'Not saved. This session changed since you opened it. Close it and open it again to see the latest.';

/** What the editor saw when it opened; fee in cents, as stored. */
interface Expected { session_date?: string; status?: string; payment_status?: string | null; fee?: number | null; notes?: string }
const GUARDED = ['session_date', 'status', 'payment_status', 'fee'] as const;
/** A notes-only save sends just the notes it opened with. */
const notesOnly = (e: Expected) => typeof e.notes === 'string' && !GUARDED.some(k => k in e);

function stillAsExpected(row: Record<string, unknown>, e: Expected): boolean {
  // Notes are compared here only, never in the write's filter: that travels in a URL.
  if (typeof e.notes === 'string' && e.notes.trim() !== ((row.notes as string | null) ?? '').trim()) return false;
  if (notesOnly(e)) return true;
  return new Date(row.session_date as string).getTime() === new Date(e.session_date ?? '').getTime()
    && row.status === e.status
    && (row.payment_status ?? null) === (e.payment_status ?? null)
    && (row.fee ?? null) === (e.fee ?? null);
}

export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;

  let body: {
    session_id: string;
    client_id: string;
    session_date?: string;       // "YYYY-MM-DDTHH:MM" Dublin wall-clock
    fee?: number;                // euros
    session_format?: string;
    payment_status?: string;
    status?: string;
    notes?: string;
    client_name?: string;
    client_email?: string;
    phone?: string;
    apply_format_to_all?: boolean; // propagate format+location change to all client sessions
    /** The practitioner explicitly chose the format (it was unconfirmed). */
    confirm_format?: boolean;
    /** Sent by the editor: refuse (409) if the session no longer looks like this. */
    expected?: Expected;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { session_id, client_id, apply_format_to_all } = body;
  if (!session_id) return NextResponse.json({ error: 'session_id is required' }, { status: 400 });
  if (!client_id)  return NextResponse.json({ error: 'client_id is required' }, { status: 400 });

  const startedAt = new Date();

  // Fetch existing session to get gcal_event_id and current values.
  const { data: existing, error: fetchErr } = await supabaseAdmin
    .from('sessions')
    .select('*')
    .eq('id', session_id)
    .single();
  if (fetchErr || !existing) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  const expected = body.expected && typeof body.expected === 'object' ? body.expected : null;
  if (expected && !stillAsExpected(existing, expected)) {
    return NextResponse.json({ error: CHANGED_SINCE_OPENED }, { status: 409 });
  }

  // Build session patch.
  const sessionPatch: Record<string, unknown> = {};
  let newWallClock: string | null = null;

  if (typeof body.session_date === 'string' && body.session_date) {
    newWallClock = body.session_date;
    sessionPatch.session_date = localDublinToUtcIso(body.session_date);
  }
  if (typeof body.fee === 'number' && body.fee > 0) {
    sessionPatch.fee = Math.round(body.fee * 100);
  }
  if (typeof body.session_format === 'string' && VALID_FORMATS.includes(body.session_format)) {
    sessionPatch.session_format = body.session_format;
    // A guessed format becomes confirmed only when the practitioner actually
    // chose it: an explicit confirm, or a change of value. The Edit form
    // always re-sends the current format, so saving notes or a fee must NOT
    // confirm a guess (that would let the wrong reminder out again).
    if (body.confirm_format === true || body.session_format !== existing.session_format) {
      sessionPatch.format_confirmed = true;
    }
    sessionPatch.location = body.session_format === 'in_person'
      ? inPersonAddressFor((sessionPatch.session_date as string | undefined) ?? (existing.session_date as string))
      : ONLINE_LOCATION;
  } else if (expected && sessionPatch.session_date && existing.session_format === 'in_person') {
    // The editor sends only what changed: a new day can still mean a new venue.
    sessionPatch.location = inPersonAddressFor(sessionPatch.session_date as string);
  }
  // Payment changes go through the same bookkeeping as the mark-paid route —
  // this path used to bypass the payments ledger entirely, so payments
  // recorded via the edit form were invisible to the finance books.
  let paymentTransition: 'to_paid' | 'to_unpaid' | null = null;
  if (typeof body.payment_status === 'string' && VALID_PAYMENT.includes(body.payment_status)
      && body.payment_status !== existing.payment_status) {
    if (existing.payment_status === 'paid' && body.payment_status === 'unpaid') {
      if (existing.stripe_payment_intent_id) {
        return NextResponse.json(
          { error: "This payment was confirmed by Stripe, so it can't be set to unpaid. If you refunded it in Stripe, choose Refunded." },
          { status: 409 },
        );
      }
      paymentTransition = 'to_unpaid';
      sessionPatch.paid_at = null;
    }
    if (body.payment_status === 'paid') {
      paymentTransition = 'to_paid';
      sessionPatch.paid_at = new Date().toISOString();
    }
    sessionPatch.payment_status = body.payment_status;
  }
  if (typeof body.status === 'string' && VALID_STATUS.includes(body.status)) {
    sessionPatch.status = body.status;
    // A session that is live again is no longer "deleted" (deleted_at is optional, see below).
    if (body.status !== 'cancelled') sessionPatch.deleted_at = null;
    // When it was cancelled in the app: the calendar job treats a cancellation
    // under 7 days old as the app's own change (src/lib/followGoogle.ts) and
    // retries deleting it in Google instead of bringing it back. Optional column.
    if (body.status === 'cancelled' && existing.status !== 'cancelled') sessionPatch.cancelled_at = new Date().toISOString();
    // Taking a session OUT of cancelled (a wrong cancellation corrected) wipes what the cancellation recorded,
    // like a no-show does, so it can't linger as a free cancellation or a waived fee.
    if (existing.status === 'cancelled' && body.status !== 'cancelled') {
      Object.assign(sessionPatch, { fee_waived_at: null, cancelled_by: null, cancellation_notice: null, free_pass_used: false, cancelled_at: null });
    }
  }
  if (typeof body.notes === 'string') {
    sessionPatch.notes = body.notes.trim() || null;
  }

  // Paying a session that owes no fee (free cancellation, waived, deleted) is refused, and the
  // write only lands while the row is still unpaid and in the status we read.
  const effectiveStatus = (sessionPatch.status as string | undefined) ?? (existing.status as string);
  const leavingCancelled = existing.status === 'cancelled' && effectiveStatus !== 'cancelled';
  if (paymentTransition === 'to_paid') {
    if (existing.payment_status === 'refunded') {
      return NextResponse.json({ error: "This session was refunded, so it can't be marked paid here" }, { status: 409 });
    }
    // The state the write will leave behind: leaving cancelled clears the cancellation, waiver and deletion.
    const effective = leavingCancelled
      ? { ...existing, status: effectiveStatus, deleted_at: null, fee_waived_at: null, cancelled_by: null, cancellation_notice: null, free_pass_used: false }
      : { ...existing, status: effectiveStatus };
    if (!feeCanBePaid(effective)) {
      return NextResponse.json({ error: cantBePaidMessage(existing) }, { status: 409 });
    }
  }

  if (Object.keys(sessionPatch).length > 0) {
    const { error: sessionErr, data: written } = await withOptionalColumns(sessionPatch, ['deleted_at', 'fee_waived_at', 'cancelled_by', 'cancellation_notice', 'free_pass_used', 'cancelled_at'], p => {
      let q = supabaseAdmin.from('sessions').update(p).eq('id', session_id);
      // Same values as checked above, so a change landing in between is not overwritten.
      if (expected && !notesOnly(expected)) {
        for (const col of GUARDED) {
          q = existing[col] === null || existing[col] === undefined ? q.is(col, null) : q.eq(col, existing[col]);
        }
      }
      return (paymentTransition === 'to_paid'
        ? onlyIfStillPayable(q, existing, existing.status as string, leavingCancelled)
        : q).select('id');
    });
    if (!sessionErr && expected && (!written || written.length === 0)) {
      return NextResponse.json({ error: CHANGED_SINCE_OPENED }, { status: 409 });
    }
    if (!sessionErr && paymentTransition === 'to_paid' && (!written || written.length === 0)) {
      return NextResponse.json({ error: 'That session changed while you were looking. Nothing was changed.' }, { status: 409 });
    }
    if (sessionErr) {
      console.error('[sessions/update] session update error:', dbError(sessionErr));
      return NextResponse.json({ error: sessionErr.message }, { status: 500 });
    }
    if (sessionPatch.session_date && written?.length) {
      await moveReminderDay(session_id, existing.session_date as string, sessionPatch.session_date as string, startedAt);
    }
  }

  // Mirror mark-paid's ledger bookkeeping for payment transitions (best-effort,
  // like mark-paid: a missing payments table never fails the request).
  if (paymentTransition === 'to_paid') {
    const { data: clientRow } = await supabaseAdmin
      .from('clients').select('is_low_cost').eq('id', client_id).single();
    const isLowCost = Boolean(clientRow?.is_low_cost);
    const { error: ledgerErr } = await supabaseAdmin.from('payments').insert({
      session_id,
      client_id,
      amount_cents: (sessionPatch.fee as number | undefined) ?? existing.fee ?? 0,
      currency: 'eur',
      session_type: sessionKind(
        (sessionPatch.session_format ?? existing.session_format) as string,
        isLowCost,
      ),
      method: isLowCost ? 'cash' : 'manual',
      paid_at: sessionPatch.paid_at,
    });
    if (ledgerErr) {
      console.warn('[sessions/update] Could not log payment (run the payments migration):', ledgerErr.message);
    }
  } else if (paymentTransition === 'to_unpaid') {
    const { error: ledgerErr } = await supabaseAdmin
      .from('payments')
      .delete()
      .eq('session_id', session_id)
      .in('method', ['cash', 'manual']);
    if (ledgerErr) {
      console.warn('[sessions/update] Could not clean ledger:', ledgerErr.message);
    }
  }

  // Build client patch.
  const clientPatch: Record<string, unknown> = {};
  if (typeof body.client_name === 'string' && body.client_name.trim()) {
    clientPatch.full_name = body.client_name.trim();
  }
  if (typeof body.client_email === 'string') {
    clientPatch.email = body.client_email.trim();
  }
  if (typeof body.phone === 'string') {
    clientPatch.phone = body.phone.trim() || null;
  }
  if (Object.keys(clientPatch).length > 0) {
    const { error: clientErr } = await supabaseAdmin
      .from('clients')
      .update(clientPatch)
      .eq('id', client_id);
    if (clientErr) {
      console.error('[sessions/update] client update error:', dbError(clientErr));
      return NextResponse.json({ error: clientErr.message }, { status: 500 });
    }
  }

  // Propagate format change to all other sessions for this client.
  if (apply_format_to_all && sessionPatch.session_format) {
    const bulkPatch = {
      session_format: sessionPatch.session_format,
      location: sessionPatch.location,
      format_confirmed: true, // the practitioner set it for all of them
    };
    const { error: bulkErr } = await supabaseAdmin
      .from('sessions')
      .update(bulkPatch)
      .eq('client_id', client_id)
      .neq('id', session_id);
    if (bulkErr) {
      console.error('[sessions/update] bulk format update error:', dbError(bulkErr));
      // Non-fatal — current session was already updated.
    }
  }

  // Mirror the change to Google Calendar. The app is the source of truth;
  // Google follows it, and only THAT session's event is touched (a session
  // booked as part of a repeating series is moved or removed on its own, never
  // the whole series). If Google can't be reached the change is still saved
  // here, the response says so, and the dashboard lists the difference.
  const oldRef = { gcal_event_id: (existing.gcal_event_id as string | null) ?? null, session_date: existing.session_date as string };
  const wasCancelled = existing.status === 'cancelled';
  const nowCancelled = (sessionPatch.status ?? existing.status) === 'cancelled';
  const gcalFieldsChanged = !!(newWallClock || sessionPatch.session_format || clientPatch.full_name);
  let google: GoogleResult | null = null;

  if (nowCancelled && !wasCancelled) {
    google = await removeSessionEvent(oldRef);
  } else if (!nowCancelled && (wasCancelled || gcalFieldsChanged)) {
    const { data: cRow } = await supabaseAdmin.from('clients').select('full_name').eq('id', client_id).maybeSingle();
    const merged = {
      session_date: (sessionPatch.session_date as string | undefined) ?? (existing.session_date as string),
      session_format: (sessionPatch.session_format as string | undefined) ?? (existing.session_format as string),
      location: (sessionPatch.location as string | undefined) ?? (existing.location as string | null),
      fee: (sessionPatch.fee as number | undefined) ?? (existing.fee as number),
    };
    const fields = sessionEventFields(merged, (cRow?.full_name as string | undefined) ?? 'Client');
    if (oldRef.gcal_event_id && !wasCancelled) {
      google = await moveSessionEvent(oldRef, {
        summary: fields.summary,
        description: merged.session_format === 'online' ? ONLINE_JOIN_LINE : undefined,
        location: fields.location,
        ...(newWallClock ? { startLocal: newWallClock, minutes: fields.minutes } : {}),
      });
    } else {
      // Brought back from cancelled, or never reached Google: create it now,
      // but only for a live, upcoming session (not an old finished one).
      const live = (sessionPatch.status ?? existing.status) === 'scheduled' && new Date(merged.session_date).getTime() > Date.now();
      if (live) {
        google = await addSessionEvent(fields);
        if (google.ok && google.eventId) {
          // Conditional: if something linked the session meanwhile, undo ours.
          let q = supabaseAdmin.from('sessions').update({ gcal_event_id: google.eventId }).eq('id', session_id);
          q = oldRef.gcal_event_id ? q.eq('gcal_event_id', oldRef.gcal_event_id) : q.is('gcal_event_id', null);
          const { data: linked } = await q.select('id');
          if (!linked?.length) await removeSessionEvent({ gcal_event_id: google.eventId, session_date: merged.session_date });
        }
      }
    }
  }
  const calendar = google === null ? 'unchanged' : google.ok ? 'ok' : google.reason === 'not_connected' ? 'not_connected' : 'failed';
  if (google && !google.ok) console.error('[sessions/update] google not updated:', google.reason, google.message ?? '');

  return NextResponse.json({ ok: true, calendar }, { headers: noCache });
}
