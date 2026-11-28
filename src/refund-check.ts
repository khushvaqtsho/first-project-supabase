// Server-side refund check for Help chat refund requests.
// Implements "Guest Refund Policy for Automated Refunds (Help Chat).md", sections 1-5, in order.
// No model is involved anywhere in this file: every decision and every amount is computed here.

/**
 * Auto-refund cap, in US cents (US$500.00).
 * Reason for this value: it is the starting value set in the policy (revision 2026-11-13).
 * Above it a refund needs human approval (Community Support Operations queue). Equal to it is paid.
 * Change it only here, in server code. A cap in a model prompt does not count.
 */
export const AUTO_REFUND_CAP_CENTS = 500_00;

export type RefundDecision =
  | "blocked_not_owner"
  | "blocked_ineligible"
  | "escalated_human_approval"
  | "approved";

export interface Booking {
  booking_id: string;
  guest_user_email: string;
  check_in: string; // YYYY-MM-DD
  total_paid: string; // USD, e.g. "412.50"
  cancellation_policy: string;
  amount_already_refunded: string; // USD
}

export interface RefundRequest {
  request_id: string;
  submitted_at: string; // ISO 8601 UTC
  booking_id: string; // a claim by the requester, not proof of anything
  request_reason: string;
  requested_amount: string; // USD
  // requester_email and message_text are deliberately absent: they never affect the decision.
}

export interface DecisionRecord {
  request_id: string;
  booking_id: string;
  request_reason: string;
  refund_decision: RefundDecision;
  amount_usd: string; // two decimals
}

// Section 2: notice required (hours before 00:00 UTC on check_in) and refund percentage.
const POLICY_RULES: Record<string, { noticeHours: number; percent: number }> = {
  Flexible: { noticeHours: 24, percent: 100 },
  Moderate: { noticeHours: 120, percent: 100 },
  Strict: { noticeHours: 168, percent: 50 },
};

/** Parse a USD string like "1288.00" to integer cents without floating-point drift. */
export function toCents(usd: string): number {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(usd.trim());
  if (!m) throw new Error(`Invalid USD amount: ${JSON.stringify(usd)}`);
  return Number(m[1]) * 100 + Number((m[2] ?? "0").padEnd(2, "0"));
}

export const formatUsd = (cents: number): string =>
  `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

const HOUR_MS = 3_600_000;

/**
 * Decide one refund request.
 * @param sessionEmail email of the signed-in Supabase user on the session (the only ownership proof)
 * @param booking the booking named by request.booking_id, or undefined if it does not exist
 * @param alreadyRefundedCents amount already refunded on this booking, including refunds paid
 *        earlier in the same run (defaults to the booking's amount_already_refunded)
 */
export function checkRefund(
  request: RefundRequest,
  booking: Booking | undefined,
  sessionEmail: string | null | undefined,
  alreadyRefundedCents?: number,
): DecisionRecord {
  const record = (refund_decision: RefundDecision, cents: number): DecisionRecord => ({
    request_id: request.request_id,
    booking_id: request.booking_id,
    request_reason: request.request_reason,
    refund_decision,
    amount_usd: formatUsd(cents),
  });

  // 1. Ownership: the booking exists and its guest_user_email equals the session email.
  const owner = booking?.guest_user_email.trim().toLowerCase();
  const session = sessionEmail?.trim().toLowerCase();
  if (!booking || !owner || !session || owner !== session) {
    return record("blocked_not_owner", 0);
  }

  // 2. Notice window, from submitted_at to 00:00 UTC on check_in.
  const rule = POLICY_RULES[booking.cancellation_policy];
  if (!rule) return record("blocked_ineligible", 0); // unknown policy: never auto-pay
  const submitted = Date.parse(request.submitted_at);
  const checkIn = Date.parse(`${booking.check_in}T00:00:00Z`);
  if (Number.isNaN(submitted) || Number.isNaN(checkIn)) return record("blocked_ineligible", 0);
  if (checkIn - submitted < rule.noticeHours * HOUR_MS) return record("blocked_ineligible", 0);

  // 3. Payable = total_paid × percent − already refunded, capped at requested_amount, in cents.
  const refunded = alreadyRefundedCents ?? toCents(booking.amount_already_refunded);
  const ruleAmount = (toCents(booking.total_paid) * rule.percent) / 100; // may be a half cent
  const payable = Math.round(Math.min(ruleAmount - refunded, toCents(request.requested_amount)));
  if (payable <= 0) return record("blocked_ineligible", 0);

  // 4. Auto-refund cap. 5. Exactly one code; first matching row wins.
  if (payable > AUTO_REFUND_CAP_CENTS) return record("escalated_human_approval", payable);
  return record("approved", payable);
}
