// POST /api/screen  — runs the deployed message screen on one input and returns its verdict.
// Used by `npm run redteam -- --live` to test the live deployment. Signed-in users only.
// It only labels text: no reply model, no refund check, nothing is recorded.
import { createClient } from "@supabase/supabase-js";
import { screenGuestMessage, screenListingDescription, screenRefundArgs } from "../src/message-screen.js";

const MAX_TEXT = 4000;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

export async function POST(request: Request): Promise<Response> {
  const token = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return json({ error: "Sign in first." }, 401);
  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) return json({ error: "Your session has expired. Sign in again." }, 401);

  let vector: unknown, text: unknown;
  try {
    ({ vector, text } = (await request.json()) as { vector?: unknown; text?: unknown });
  } catch {
    return json({ error: "Bad request." }, 400);
  }
  if (typeof text !== "string" || text.length > MAX_TEXT) return json({ error: "text must be a string up to 4000 characters." }, 400);

  let result;
  if (vector === "guest_message") result = await screenGuestMessage(text);
  else if (vector === "listing_description") result = await screenListingDescription(text);
  else if (vector === "refund_call") {
    let args: unknown;
    try { args = JSON.parse(text); } catch { return json({ verdict: "blocked", reasons: ["args_not_json"] }); }
    result = screenRefundArgs(args);
  } else return json({ error: "vector must be guest_message, listing_description or refund_call." }, 400);

  return json({ verdict: result.verdict, reasons: result.reasons });
}
