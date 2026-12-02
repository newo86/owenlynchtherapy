export interface SessionRow {
  id: string;
  client_id: string;
  session_date: string;
  session_format: string;
  /** false = imported from the calendar without a clear format; reminders
   *  are held until it's set. Missing on old rows = confirmed. */
  format_confirmed?: boolean;
  location: string | null;
  fee: number; // cents
  status: 'scheduled' | 'attended' | 'cancelled' | 'no_show' | string;
  payment_status: 'paid' | 'unpaid' | 'refunded' | string;
  stripe_payment_link_url: string | null;
  stripe_payment_link_id?: string | null;
  stripe_payment_intent_id?: string | null;
  paid_at?: string | null;
  /** How it was paid: revolut | cash | card | stripe | other. From the payments ledger; absent on older rows. */
  paid_via?: string | null;
  receipt_sent_at: string | null;
  /** Owen cleared it from "Needs receipt" without sending. Missing until the migration is applied. */
  receipt_not_needed_at?: string | null;
  /** Cancelled/missed tracking (sessions_cancellations.sql). Missing until the migration is applied = not recorded. */
  cancelled_at?: string | null;
  cancelled_by?: 'client' | 'therapist' | string | null;
  cancellation_notice?: 'early' | 'late' | string | null;
  fee_waived_at?: string | null;
  /** This late cancellation used the client's free pass for the year. */
  free_pass_used?: boolean | null;
  /** Deleted as "booked by mistake" (sessions_deleted_at.sql). */
  deleted_at?: string | null;
  notes: string | null;
  gcal_event_id?: string | null;
  /** Reminder log rows for this session (nested from session_reminders). */
  session_reminders?: { sent_at: string; reminder_type: string }[];
}

export interface ClientRow {
  id: string;
  full_name: string;
  email: string;
  phone: string | null;
  date_of_birth: string | null;
  emergency_contact_name: string | null;
  emergency_contact_phone: string | null;
  gp_name: string | null;
  gp_phone: string | null;
  session_fee: number;
  status: 'active' | 'new' | 'completed' | string;
  created_at: string;
  notes?: string | null;
  is_low_cost?: boolean;
  reminders_opted_out?: boolean;
  sessions: SessionRow[];
}

export interface TokenRow {
  id: string;
  token: string;
  client_name: string | null;
  client_email: string | null;
  created_at: string;
  expires_at: string;
  is_used: boolean;
}

export interface SubmissionRow {
  id: string;
  client_id: string | null;
  full_name: string;
  email: string | null;
  session_format: string;
  submitted_at: string;
  // Personal/contact details captured on the intake form. Exposed so the
  // client record can be populated from what the client already filled in
  // (age on the cards, "Fill from intake" on the record). Intake collects a
  // GP name but not a GP phone, so there is no gp_phone here.
  date_of_birth?: string | null;
  phone?: string | null;
  emergency_contact_name?: string | null;
  emergency_contact_phone?: string | null;
  gp_name?: string | null;
}

export interface CalendarEvent {
  id: string;
  title: string;
  start: string; // ISO
  end: string;   // ISO
  description?: string;
  location?: string;
  htmlLink?: string;
  /** All-day item (birthday, day off): never blocks a session slot. */
  allDay?: boolean;
  /** Marked "free" in Google: doesn't block time. */
  free?: boolean;
}

export interface CalendarStatus {
  connected: boolean;
  email?: string;
}

/** Minimal reference to a Google Calendar event — used for editing/deleting unmatched GCal-only cards. */
export interface GcalRef {
  id: string;
  title: string;
  start: string;     // ISO (RFC 3339 from GCal)
  location?: string; // used to detect in_person vs online on first open
}

/** Latest automatic reminder run + kill-switch state, from /api/admin/reminders/status. */
export interface ReminderHealth {
  lastRun: {
    ran_at: string;
    outcome: string; // 'completed' | 'completed:with-failures' | 'aborted:<reason>' | 'error:<reason>'
    candidates: number;
    sent: number;
    skipped: number;
    failed: number;
    detail: unknown;
  } | null;
  emailsEnabled: boolean;
}

export interface WaitlistRow {
  id: string;
  full_name: string;
  email: string;
  phone: string | null;
  /** Optional free text: what the person is looking to work on. May be empty. */
  reason: string | null;
  /** 'declined' = answered "No, please take me off" to a waiting-list email. */
  status: 'waiting' | 'contacted' | 'declined' | 'spam' | string;
  created_at: string;
  contacted_at: string | null;
  /** Last "Email the waiting list" message sent to them, and their answer. */
  last_emailed_at?: string | null;
  response?: 'yes' | 'no' | null;
  responded_at?: string | null;
  /** Asked on the sign-up form from 23 Nov 2026; null for older entries. */
  format_preference?: 'online' | 'in_person' | 'either' | null;
}

export type AdminSection = 'dashboard' | 'clients' | 'sessions' | 'revenue' | 'hours' | 'forms' | 'waitlist' | 'analytics' | 'settings' | 'new-client';

export type SessionFilter = 'all' | 'unpaid' | 'needs_receipt' | 'this_week' | 'unpaid_this_week';
export type FormsTab = 'submitted' | 'pending';

export const FORMAT_LABELS: Record<string, string> = {
  in_person: 'In person',
  online: 'Online',
  no_preference: 'No preference',
};
