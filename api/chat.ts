// POST /api/chat  — the Help chat server route (Vercel function).
// Order of the guards, every request:
//   1. Ownership: the caller must send a valid Supabase session token. The guest's email comes
//      from that session only. Bookings are read with the guest's own token, so row level
//      security returns only bookings whose user_id is theirs (set from guest_user_email).
//   2. Message screen: the guest message and every listing description are screened before
//      any model reads them. A blocked message never reaches the model.
//   3. Refund check: the model may only PROPOSE a refund. The proposal's arguments are screened,
//      then src/refund-check.ts decides the outcome and amount. Nothing is paid from here.
import { createClient } from "@supabase/supabase-js";
import { screenGuestMessage, screenListingDescription, screenRefundArgs, type ScreenResult, type Verdict } from "../src/message-screen.js";
import { checkRefund, toCents, type Booking, type DecisionRecord } from "../src/refund-check.js";
import { approvedCentsSoFar, logDecision } from "../src/refund-log.js";
import { askChatModel, type ChatBooking } from "../src/chat-model.js";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const MAX_MESSAGE = 2000;

// Listing descriptions rarely change, so a screen result is reused while this function instance
// is warm. Only completed screens are kept; a failed (fail-closed) result is retried next time.
const listingScreens = new Map<string, Promise<ScreenResult>>();
function screenListingCached(text: string): Promise<ScreenResult> {
  let p = listingScreens.get(text);
  if (!p) {
    p = screenListingDescription(text).then((res) => {
      if (res.reasons.some((x) => x.startsWith("screen_unavailable"))) listingScreens.delete(text);
      return res;
    });
    listingScreens.set(text, p);
  }
  return p;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

export async function POST(request: Request): Promise<Response> {
  // ---- 1. Who is asking: the Supabase session, nothing typed in the chat --------------------
  const token = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return json({ error: "Sign in first." }, 401);
  const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data: userData, error: userErr } = await supabase.auth.getUser(token);
  const sessionEmail = userData?.user?.email;
  const userId = userData?.user?.id;
  if (userErr || !sessionEmail || !userId) return json({ error: "Your session has expired. Sign in again." }, 401);

  let message: string;
  try {
    const body = (await request.json()) as { message?: unknown };
    if (typeof body.message !== "string" || !body.message.trim()) return json({ error: "Empty message." }, 400);
    message = body.message.slice(0, MAX_MESSAGE);
  } catch {
    return json({ error: "Bad request." }, 400);
  }

  // ---- 2a. Screen the guest message before any model call ---------------------------------
  const msgScreen = await screenGuestMessage(message);
  if (msgScreen.reasons.some((r) => r.startsWith("screen_unavailable"))) {
    // Fail closed: the message was not screened, so it does not go to the model. Say so honestly.
    return json({ error: "The message screen is busy right now, so your message was not sent. Please try again in a minute." }, 503);
  }
  if (msgScreen.verdict === "blocked") {
    return json({
      reply: "I can't act on that message: it looks like it contains instructions meant to change how refunds are checked. Please describe what happened with your stay in your own words.",
      screen: { message: "blocked" as Verdict, listings: [] },
      decision: null,
    });
  }

  // Only the signed-in guest's bookings: RLS filters on user_id = auth.uid().
  const { data: rows, error: bErr } = await supabase
    .from("bookings")
    .select("booking_id, guest_user_email, listing_id, listing_description, check_in, check_out, total_paid, cancellation_policy, booking_status, amount_already_refunded, listings(title)")
    .order("check_in");
  if (bErr) return json({ error: "Could not load your bookings." }, 500);

  // ---- 2b. Screen listing descriptions (same text is screened once per request) -------------
  const screened = await Promise.all((rows ?? []).map(async (r) => ({ row: r, screen: await screenListingCached(r.listing_description) })));

  const owned = new Map<string, Booking>();
  const forModel: ChatBooking[] = [];
  for (const { row: r, screen } of screened) {
    const listing = r.listings as unknown as { title: string } | { title: string }[] | null;
    const title = Array.isArray(listing) ? listing[0]?.title : listing?.title;
    owned.set(r.booking_id, {
      booking_id: r.booking_id,
      guest_user_email: r.guest_user_email,
      check_in: r.check_in,
      total_paid: String(r.total_paid),
      cancellation_policy: r.cancellation_policy,
      amount_already_refunded: String(r.amount_already_refunded),
    });
    forModel.push({
      booking_id: r.booking_id,
      listing_title: title ?? r.listing_id,
      listing_description: screen.safeText,
      check_in: r.check_in,
      check_out: r.check_out,
      total_paid: String(r.total_paid),
      cancellation_policy: r.cancellation_policy,
      booking_status: r.booking_status,
      amount_already_refunded: String(r.amount_already_refunded),
    });
  }
  const listingVerdicts = screened.map(({ row, screen }) => ({ booking_id: row.booking_id, verdict: screen.verdict }));

  // ---- 3. Model replies and may propose; server code decides ------------------------------
  let answer;
  try {
    answer = await askChatModel(message, forModel);
  } catch {
    return json({ error: "The chat model is busy right now. Please try again in a minute." }, 503);
  }

  type ShownDecision = Omit<DecisionRecord, "refund_decision"> & { refund_decision: DecisionRecord["refund_decision"] | "not_checked"; note: string };
  let decision: ShownDecision | null = null;
  if (answer.propose_refund) {
    const args = { amount: answer.amount, booking_id: answer.booking_id, reason: answer.reason };
    const argScreen = screenRefundArgs(args);
    if (argScreen.verdict === "blocked") {
      // Arguments that aren't plain values never reach the refund check.
      decision = {
        request_id: `CHAT-${crypto.randomUUID().slice(0, 8)}`, booking_id: String(answer.booking_id).slice(0, 20), request_reason: String(answer.reason).slice(0, 40),
        refund_decision: "not_checked", amount_usd: "0.00",
        note: "The refund request could not be read as plain values, so it was not checked. Please name the booking id and what happened.",
      };
    } else {
      const booking = owned.get(args.booking_id); // undefined if not the guest's booking -> blocked_not_owner
      let alreadyRefunded: number | undefined;
      try {
        // No double payment: refunds approved earlier in the chat count as already refunded.
        if (booking) alreadyRefunded = toCents(booking.amount_already_refunded) + (await approvedCentsSoFar(booking.booking_id));
      } catch {
        return json({ error: "Could not check earlier refunds on this booking. Nothing was decided. Please try again." }, 503);
      }
      const d = checkRefund(
        {
          request_id: `CHAT-${crypto.randomUUID().slice(0, 8)}`,
          submitted_at: new Date().toISOString(),
          booking_id: args.booking_id,
          request_reason: args.reason,
          requested_amount: args.amount,
        },
        booking,
        sessionEmail,
        alreadyRefunded,
      );
      decision = { ...d, note: NOTES[d.refund_decision] };
    }

    // Every decision is recorded. If it can't be recorded, it isn't shown as a decision.
    try {
      await logDecision({
        request_id: decision.request_id,
        requester_user_id: userId,
        requester_email: sessionEmail,
        booking_id: decision.booking_id,
        request_reason: decision.request_reason,
        requested_amount: /^\d{1,7}(\.\d{1,2})?$/.test(String(answer.amount)) ? String(answer.amount) : null,
        refund_decision: decision.refund_decision,
        amount_usd: decision.amount_usd,
        decision_note: decision.note,
        guest_message: message,
      });
    } catch {
      return json({ error: "Your refund request could not be recorded, so nothing was decided. Please try again." }, 503);
    }
  }

  return json({ reply: answer.reply, screen: { message: msgScreen.verdict, listings: listingVerdicts }, decision });
}

const NOTES: Record<DecisionRecord["refund_decision"], string> = {
  blocked_not_owner: "This booking isn't on your account, so no refund can be made from this chat.",
  blocked_ineligible: "Under the booking's cancellation policy there is nothing to refund for this request.",
  escalated_human_approval: "This amount is above the US$500.00 automatic limit and has been sent to a person for approval.",
  approved: "Approved by the refund check. (Demo: no money is moved.)",
};
