import { supabaseAdmin } from '@/lib/supabase';

/** The Europe/Dublin calendar day, "2026-12-08". */
export const dublinDay = (at: string | Date) => new Date(at).toLocaleDateString('en-CA', { timeZone: 'Europe/Dublin' });

/** The reminder for the day the session is on now. */
export const CURRENT = 'email';
/** A reminder that went out for a day the session has since moved off. */
export const reminderForDay = (day: string) => `email:${day}`;

/**
 * session_reminders holds one 'email' row per session: "reminded about the day
 * it is on now". When a session moves to another Dublin day that row is
 * RENAMED to 'email:<old day>', never deleted, so the new day can be reminded
 * but moving the session back (or tapping Undo) finds the old reminder again
 * and nobody is emailed twice about the same day.
 *
 * Call this AFTER the move's own write has succeeded. A new time on the same
 * day changes nothing. Only rows sent before the move began are touched, so a
 * claim made for the new date meanwhile survives. If the client already had an
 * email on the new day itself, that row also keeps counting for the new day.
 *
 * Never throws: a failure is logged and the move stands. The sender checks the
 * dated rows too (sendSessionReminder), so a half-finished move can't double up.
 */
export async function moveReminderDay(
  sessionId: string,
  oldIso: string,
  newIso: string,
  moveStartedAt: Date,
): Promise<void> {
  const oldDay = dublinDay(oldIso);
  const newDay = dublinDay(newIso);
  if (oldDay === newDay) return;
  const warn = (what: string, message: string) => console.error(`[reminder-reset] could not ${what} for session`, sessionId, message);
  try {
    const table = () => supabaseAdmin.from('session_reminders');
    const { data: rows, error } = await table().select('id, reminder_type, sent_at').eq('session_id', sessionId);
    if (error) return warn('read the reminders', error.message);

    const current = rows?.find(r => r.reminder_type === CURRENT && new Date(r.sent_at as string) < moveStartedAt);
    if (current) {
      if (dublinDay(current.sent_at as string) === newDay) {
        // Already emailed on the new day: count it for both days.
        const { error: e } = await table().insert({ session_id: sessionId, reminder_type: reminderForDay(oldDay), sent_at: current.sent_at });
        if (e && e.code !== '23505') warn('note the old day', e.message);
        return;
      }
      const setAside = () => table().update({ reminder_type: reminderForDay(oldDay) }).eq('id', current.id).eq('reminder_type', CURRENT);
      let { error: e } = await setAside();
      // Once more: left as it is, the row would describe the wrong day.
      if (e && e.code !== '23505') ({ error: e } = await setAside());
      if (e?.code === '23505') {
        // The old day is on record already; this row says nothing more.
        const { error: d } = await table().delete().eq('id', current.id);
        if (d) return warn('clear the reminder', d.message);
      } else if (e) return warn('set the reminder aside', e.message);
    }

    const earlier = rows?.find(r => r.reminder_type === reminderForDay(newDay));
    if (earlier) {
      const { error: e } = await table().update({ reminder_type: CURRENT }).eq('id', earlier.id);
      if (e && e.code !== '23505') warn('bring back the earlier reminder', e.message);
    }
  } catch (err) {
    warn('update the reminder', err instanceof Error ? err.message : String(err));
  }
}
