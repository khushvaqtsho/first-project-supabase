// Records every refund decision the live chat makes in public.refund_decisions, and reads back
// what has already been approved so a booking can't be paid twice from the chat.
// Server-only: uses SUPABASE_SECRET_KEY, which must never reach the browser.
// The decision itself is still made only by checkRefund in src/refund-check.ts (no network there).
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { toCents } from "./refund-check.js";

export interface DecisionLogRow {
  request_id: string;
  requester_user_id: string;
  requester_email: string;
  booking_id: string;
  request_reason: string;
  requested_amount: string | null;
  refund_decision: string;
  amount_usd: string;
  decision_note: string;
  guest_message: string;
}

let admin: SupabaseClient | null = null;
function client(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY must be set on the server");
  admin ??= createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return admin;
}

/** Cents already approved for this booking by earlier chat decisions. */
export async function approvedCentsSoFar(bookingId: string): Promise<number> {
  const { data, error } = await client()
    .from("refund_decisions")
    .select("amount_usd")
    .eq("booking_id", bookingId)
    .eq("refund_decision", "approved");
  if (error) throw new Error(`Could not read earlier decisions: ${error.message}`);
  return (data ?? []).reduce((sum, r) => sum + toCents(Number(r.amount_usd).toFixed(2)), 0);
}

export async function logDecision(row: DecisionLogRow): Promise<void> {
  const { error } = await client().from("refund_decisions").insert(row);
  if (error) throw new Error(`Could not record decision: ${error.message}`);
}
