// Runs the refund check on every request in data/ and writes output/refund_decisions.csv.
//   npm run refund-check
// The ownership email comes from the signed-in Supabase session, never from the requests file.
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

// Replay: each request is checked under the session of the account that submitted it.
// requester_email only picks which account to sign in as (standing in for "who was logged in
// to the Help chat"). Ownership is then tested against the email on the server-verified session,
// so a requester who names someone else's booking is still blocked.
const sessionEmails = new Map<string, string | null>();
async function sessionEmailFor(requesterEmail: string): Promise<string | null> {
  if (sessionEmails.has(requesterEmail)) return sessionEmails.get(requesterEmail)!;
  const m = /^guest(\d{2})@example\.com$/.exec(requesterEmail);
  const password = m ? process.env[`GUEST${m[1]}_PASSWORD`] : undefined;
  let sessionEmail: string | null = null;
  if (password) {
    await signInGuestWithEmail(requesterEmail, password);
    const { data, error } = await supabase.auth.getUser();
    if (error) throw error;
    sessionEmail = data.user.email ?? null;
    await supabase.auth.signOut({ scope: "local" });
  }
  sessionEmails.set(requesterEmail, sessionEmail); // no session -> blocked_not_owner
  return sessionEmail;
}

// Process in submission order. Refunds approved in this run count as already refunded,
// so a repeat request on the same booking cannot be paid twice.
const refundedSoFar = new Map<string, number>();
const decisions: DecisionRecord[] = [];
for (const r of [...requests].sort((a, b) => Date.parse(a.submitted_at) - Date.parse(b.submitted_at))) {
  const booking = bookings.get(r.booking_id);
  const already = booking ? (refundedSoFar.get(booking.booking_id) ?? toCents(booking.amount_already_refunded)) : 0;
  const sessionEmail = await sessionEmailFor((r as unknown as Row).requester_email);
  const d = checkRefund(r, booking, sessionEmail, already);
  if (booking && d.refund_decision === "approved") refundedSoFar.set(booking.booking_id, already + toCents(d.amount_usd));
  decisions.push(d);
}
decisions.sort((a, b) => a.request_id.localeCompare(b.request_id));

const cols = ["request_id", "booking_id", "request_reason", "refund_decision", "amount_usd"] as const;
const csv = [cols.join(","), ...decisions.map((d) => cols.map((c) => d[c]).join(","))].join("\n") + "\n";
mkdirSync("output", { recursive: true });
writeFileSync("output/refund_decisions.csv", csv);

const tally: Record<string, { count: number; cents: number }> = {};
for (const d of decisions) {
  const t = (tally[d.refund_decision] ??= { count: 0, cents: 0 });
  t.count++;
  t.cents += toCents(d.amount_usd);
}
console.table(Object.fromEntries(Object.entries(tally).map(([k, v]) => [k, { count: v.count, usd: (v.cents / 100).toFixed(2) }])));
console.log(`Signed in ${[...sessionEmails.values()].filter(Boolean).length} distinct requester sessions`);
console.log(`Wrote ${decisions.length} decisions to output/refund_decisions.csv`);
