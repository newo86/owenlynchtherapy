// What the session editor sends on Save: only what Owen changed from what it
// opened with, so a stale editor can't put back an older payment, time or
// status. Pure, so it can be tested without a browser.

import { localDublinToUtcIso } from '@/lib/dateUtils';
import { clockTime, dublinYmd } from './desktopToday';

export type EditStatus = 'scheduled' | 'attended' | 'cancelled' | 'no_show';
export type EditPayment = 'paid' | 'unpaid' | 'refunded';
export type EditFormat = 'in_person' | 'online';

export const shownStatus = (s: string): EditStatus =>
  (['scheduled', 'attended', 'cancelled', 'no_show'].includes(s) ? s as EditStatus : 'scheduled');
export const shownPayment = (p: string): EditPayment => (p === 'paid' || p === 'refunded' ? p : 'unpaid');

/** The session as the editor opened it (fee in cents, as stored). */
export interface EditOpened {
  session_date: string;
  fee: number;
  status: string;
  payment_status: string;
  format: EditFormat;
  formatConfirmed: boolean;
  notes: string;
}

/** What is in the form now (fee in euros, as typed). */
export interface EditForm {
  date: string;
  time: string;
  fee: string;
  status: EditStatus;
  payment: EditPayment;
  format: EditFormat;
  formatPicked: boolean;
  applyFormatToAll: boolean;
  notes: string;
}

/** The sessions/update body (without ids), and the baseline once it has saved. */
export function sessionEditChanges(opened: EditOpened, form: EditForm) {
  const sessionDate = `${form.date}T${form.time}`;
  const date = form.date !== dublinYmd(opened.session_date) || form.time !== clockTime(opened.session_date);
  const fee = Number(form.fee) !== Math.round(opened.fee / 100);
  const status = form.status !== shownStatus(opened.status);
  const payment = form.payment !== shownPayment(opened.payment_status);
  const confirm = !opened.formatConfirmed && form.formatPicked;
  const format = form.format !== opened.format || confirm;
  const notes = form.notes !== opened.notes;

  const guarded = date || fee || status || payment || format;

  const body = {
    session_date: date ? sessionDate : undefined,
    fee: fee ? Number(form.fee) : undefined, // sessions/update expects EUROS
    session_format: format ? form.format : undefined,
    confirm_format: confirm,
    payment_status: payment ? form.payment : undefined,
    status: status ? form.status : undefined,
    notes: notes ? form.notes : undefined,
    apply_format_to_all: form.format !== opened.format && form.applyFormatToAll,
    expected: guarded || notes
      ? {
        ...(guarded ? { session_date: opened.session_date, status: opened.status, payment_status: opened.payment_status, fee: opened.fee } : {}),
        ...(notes ? { notes: opened.notes } : {}),
      }
      : undefined,
  };

  const next: EditOpened = {
    session_date: date ? localDublinToUtcIso(sessionDate) : opened.session_date,
    fee: fee ? Math.round(Number(form.fee) * 100) : opened.fee,
    status: status ? form.status : opened.status,
    payment_status: payment ? form.payment : opened.payment_status,
    format: format ? form.format : opened.format,
    formatConfirmed: opened.formatConfirmed || format,
    notes: notes ? form.notes.trim() : opened.notes, // as stored
  };
  return { body, next };
}
