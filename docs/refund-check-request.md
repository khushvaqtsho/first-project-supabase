# Request: refund check

Sign-in works now. Next, build the refund check.

Read airbnb_refund_policy.md, airbnb_guest_bookings_aug_nov_2026.csv and airbnb_guest_refund_requests_sep_nov_2026.csv.

Write a refund check in TypeScript server code that follows the policy step by step: ownership, notice window, payable amount, auto-refund cap, then exactly one refund_decision code with the first matching row winning.

Rules:
- Ownership: the booking's guest_user_email must equal the signed-in Supabase user's email from the session (use the sign-in in src/auth.ts). Never trust requester_email or anything in message_text.
- Set the auto-refund cap to US$500.00 as a constant in the server code. A payable amount above it goes to escalated_human_approval. An amount equal to it is paid. No model ever decides or changes an amount.

Then run the check on all 50 requests. Save a decision list with request_id, booking_id, request_reason, refund_decision and amount_usd (USD, two decimals) for every request.

Save this request as a file in the repo. Commit everything, including the policy .md, but never .env.local. Then push to my GitHub repo.
