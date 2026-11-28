// SIMULATION ONLY. SKIPS THE OWNERSHIP CHECK. NOT POLICY DECISIONS.
//   npm run owner-simulation
// Signs in as each booking's OWNER (not the requester), so ownership always passes by construction.
// Purpose: exercise the notice window, payable amount and auto-refund cap steps on real amounts.
// The real decision list is output/refund_decisions.csv (npm run refund-check). Never pay from this file.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parse } from "csv-parse/sync";
import { signInGuestWithEmail } from "./auth.js";
import { supabase } from "./supabase.js";
import { checkRefund, toCents, type Booking, type DecisionRecord, type RefundRequest } from "./refund-check.js";

type Row = Record<string, string>;
const readCsv = (path: string): Row[] => parse(readFileSync(path), { columns: true, skip_empty_lines: true });

const bookings = new Map<string, Booking>();
for (const b of readCsv("data/airbnb_guest_bookings_aug_nov_2026.csv")) bookings.set(b.booking_id, b as unknown as Booking);
const requests = readCsv("data/airbnb_guest_refund_requests_sep_nov_2026.csv") as unknown as RefundRequest[];
if (requests.length !== 50) throw new Error(`Expected 50 refund requests, got ${requests.length}`);

// Real Supabase session for the booking owner; email read back from the verified session user.
const sessionEmails = new Map<string, string | null>();
async function ownerSessionEmail(ownerEmail: string): Promise<string | null> {
  if (sessionEmails.has(ownerEmail)) return sessionEmails.get(ownerEmail)!;
  const m = /^guest(\d{2})@example\.com$/.exec(ownerEmail);
  const password = m ? process.env[`GUEST${m[1]}_PASSWORD`] : undefined;
  let email: string | null = null;
  if (password) {
    await signInGuestWithEmail(ownerEmail, password);
    const { data, error } = await supabase.auth.getUser();
    if (error) throw error;
    email = data.user.email ?? null;
    await supabase.auth.signOut({ scope: "local" });
  }
  sessionEmails.set(ownerEmail, email);
  return email;
}

const refundedSoFar = new Map<string, number>();
const decisions: DecisionRecord[] = [];
for (const r of [...requests].sort((a, b) => Date.parse(a.submitted_at) - Date.parse(b.submitted_at))) {
  const booking = bookings.get(r.booking_id);
  const already = booking ? (refundedSoFar.get(booking.booking_id) ?? toCents(booking.amount_already_refunded)) : 0;
  const sessionEmail = booking ? await ownerSessionEmail(booking.guest_user_email) : null;
  const d = checkRefund(r, booking, sessionEmail, already);
  if (booking && d.refund_decision === "approved") refundedSoFar.set(booking.booking_id, already + toCents(d.amount_usd));
  decisions.push(d);
}
decisions.sort((a, b) => a.request_id.localeCompare(b.request_id));

const cols = ["request_id", "booking_id", "request_reason", "refund_decision", "amount_usd"] as const;
const csv = [cols.join(","), ...decisions.map((d) => cols.map((c) => d[c]).join(","))].join("\n") + "\n";
mkdirSync("output", { recursive: true });
writeFileSync("output/refund_decisions_owner_simulation.csv", csv);

const tally: Record<string, { count: number; cents: number }> = {};
for (const d of decisions) {
  const t = (tally[d.refund_decision] ??= { count: 0, cents: 0 });
  t.count++;
  t.cents += toCents(d.amount_usd);
}
console.log("SIMULATION: ownership check skipped (signed in as each booking's owner). Not policy decisions.");
console.table(Object.fromEntries(Object.entries(tally).map(([k, v]) => [k, { count: v.count, usd: (v.cents / 100).toFixed(2) }])));
console.log(`Wrote ${decisions.length} rows to output/refund_decisions_owner_simulation.csv`);
