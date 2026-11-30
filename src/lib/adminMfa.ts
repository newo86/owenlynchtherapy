import { supabaseAdmin } from './supabase';
import { matchTotpStep } from './totp';

// Storage + state for admin two-factor (TOTP). The secret lives in the
// admin_mfa table (see supabase/migrations/admin_mfa.sql).
//
// isMfaEnabled fails CLOSED on a transient error (a database blip must not
// quietly turn login into password-only). The one exception is a missing
// table — a fresh install that hasn't run the migration has no MFA to
// enforce, and must not lock its admin out. Supabase's REST API reports that
// as PGRST205; raw Postgres as 42P01.

const OWNER = 'admin';

/** Whether two-factor is currently enabled. */
export async function isMfaEnabled(): Promise<boolean> {
  try {
    const { data, error } = await supabaseAdmin
      .from('admin_mfa')
      .select('enabled')
      .eq('owner', OWNER)
      .maybeSingle();
    if (error) return !(error.code === 'PGRST205' || error.code === '42P01');
    return Boolean(data?.enabled);
  } catch {
    return true;
  }
}

/** Store a freshly generated secret as pending (enabled = false) during setup. */
export async function savePendingSecret(secret: string): Promise<boolean> {
  const { error } = await supabaseAdmin.from('admin_mfa').upsert(
    { owner: OWNER, secret, enabled: false, updated_at: new Date().toISOString() },
    { onConflict: 'owner' },
  );
  if (error) console.error('[adminMfa] savePendingSecret error:', error.message);
  return !error;
}

/** Flip the enabled flag (true to activate after confirmation, false to turn off). */
export async function setEnabled(enabled: boolean): Promise<boolean> {
  const { error } = await supabaseAdmin
    .from('admin_mfa')
    .update({ enabled, updated_at: new Date().toISOString() })
    .eq('owner', OWNER);
  if (error) console.error('[adminMfa] setEnabled error:', error.message);
  return !error;
}

/** Verify a 6-digit code against the stored secret, and use its time step up:
 *  a code (or an older one) that was already accepted is refused, so a code
 *  seen over a shoulder or in a log can't be replayed. The step is stored with
 *  a conditional update, so two requests can't both spend the same code.
 *  Until the `last_step` column exists (admin_credentials.sql) codes simply
 *  aren't tracked. */
export async function verifyStored(code: string): Promise<boolean> {
  let { data, error } = await supabaseAdmin
    .from('admin_mfa')
    .select('secret, last_step')
    .eq('owner', OWNER)
    .maybeSingle();
  let tracked = true;
  if (error && (error.message ?? '').includes('last_step')) {
    tracked = false;
    ({ data, error } = await supabaseAdmin.from('admin_mfa').select('secret').eq('owner', OWNER).maybeSingle());
  }
  if (error || !data?.secret) return false;
  const step = matchTotpStep(code, data.secret as string);
  if (step === null) return false;
  if (!tracked) return true;
  const last = (data as { last_step?: number | string | null }).last_step;
  if (last !== null && last !== undefined && step <= Number(last)) return false;
  const { data: won, error: upErr } = await supabaseAdmin
    .from('admin_mfa').update({ last_step: step }).eq('owner', OWNER)
    .or(`last_step.is.null,last_step.lt.${step}`).select('owner');
  if (upErr) return (upErr.message ?? '').includes('last_step'); // column missing: allow; any other fault: refuse
  return (won?.length ?? 0) === 1;
}
