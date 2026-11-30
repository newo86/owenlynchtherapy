// Server-only: find an agreement request from the token in a client's link.
// The token is hashed first; the database only ever sees the hash.

import { supabaseAdmin, dbError } from '@/lib/supabase';
import { hashToken, isMissingTable, isWellFormedToken, linkState } from '@/lib/agreementRequests';

export type Lookup =
  | { state: 'invalid' }
  | { state: 'unavailable' }
  | { state: 'expired' | 'signed' }
  | { state: 'open'; requestId: string; firstName: string };

export async function lookupRequest(token: unknown, now: Date = new Date()): Promise<Lookup> {
  if (!isWellFormedToken(token)) return { state: 'invalid' };
  const { data, error } = await supabaseAdmin
    .from('agreement_requests')
    .select('id, client_id, expires_at, signed_at')
    .eq('token_hash', hashToken(token))
    .maybeSingle();
  if (error) {
    if (!isMissingTable(error)) console.error('[agreement] lookup error:', dbError(error));
    return isMissingTable(error) ? { state: 'invalid' } : { state: 'unavailable' };
  }
  if (!data) return { state: 'invalid' };
  const state = linkState(data, now);
  if (state !== 'open') return { state };

  // Only the first name ever reaches the page.
  const { data: client } = await supabaseAdmin.from('clients').select('full_name').eq('id', data.client_id).maybeSingle();
  const firstName = String(client?.full_name ?? '').trim().split(/\s+/)[0] || '';
  return { state: 'open', requestId: data.id as string, firstName };
}
