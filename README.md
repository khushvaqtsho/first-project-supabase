# first-project-supabase

TypeScript + Supabase project that holds guest accounts, listings, bookings and
refund requests loaded from two CSV exports:

- `data/airbnb_guest_bookings_aug_nov_2026.csv` (120 bookings)
- `data/airbnb_guest_refund_requests_sep_nov_2026.csv` (50 refund requests)

The CSVs are **not** in this repo (they contain guest names and messages).
Put them in `data/` locally before running the loader.

## Setup

```sh
npm install
```

Create `.env.local` (git-ignored, never commit it):

```
NEXT_PUBLIC_SUPABASE_URL=https://<ref>.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...   # client / guest use
SUPABASE_SECRET_KEY=sb_secret_...                          # loader only, bypasses RLS
SUPABASE_DB_URL=postgresql://postgres.<ref>:<password>@<host>:5432/postgres  # loader only
```

| Command             | What it does                                              |
| ------------------- | --------------------------------------------------------- |
| `npm run load`      | Validates the CSVs, creates guest accounts, applies `supabase/schema.sql` and upserts all rows in one transaction, then prints row counts |
| `npm start`         | Signs in the test guest (`TEST_GUEST_EMAIL` / `TEST_GUEST_PASSWORD`) and prints their email |
| `npm run create-test-guest` | Creates the test guest account (secret key) |
| `npm run set-guest-passwords` | Sets random passwords on `guest01`–`guest40`, stored as `GUEST01_PASSWORD`… in `.env.local` only |
| `npm run refund-check` | Runs the refund check on all 50 requests, writes `output/refund_decisions.csv` |
| `npm run owner-simulation` | Simulation that **skips the ownership check**, writes `output/refund_decisions_owner_simulation.csv` (see `output/README.md`) |
| `npm run typecheck` | `tsc --noEmit`                                            |

The loader is re-runnable: existing accounts are reused and rows are upserted.

## What gets created

| Table                        | Rows | Contents |
| ---------------------------- | ---- | -------- |
| `auth.users`                 | 40   | One confirmed guest account per email, `guest01@example.com` … `guest40@example.com`, `user_metadata.guest = true`. Created without a password; `npm run set-guest-passwords` adds test passwords (kept in `.env.local` only). |
| `public.guests`              | 40   | `user_id` ↔ `email` for each guest account. |
| `public.listings`            | 60   | `LST-2001` … `LST-2060`: id, title, host name. |
| `public.bookings`            | 120  | Every booking, owned by `user_id`, with its `listing_description` stored exactly as written. |
| `public.refund_requests`     | 50   | Every refund request, owned by `requester_user_id`. |
| `public.refund_request_ownership` (view) | 50 | Per request: the claimed booking, its real owner, and `requester_owns_booking`. |

### Why descriptions live on bookings

The export carries the host description per booking, and for 34 of the 60
listings different bookings show different descriptions for the same listing
(title and host always agree). To keep every description exactly as written
without picking a "winner", `listings` holds only id/title/host and each row of
`bookings.listing_description` keeps the text from that booking, byte for byte.

## Ownership rule

**Who owns a row is decided only by the account email column, never by an id
someone typed.**

- A **booking** belongs to the account whose email is in `guest_user_email`
  → `bookings.user_id`.
- A **refund request** belongs to the account whose email is in
  `requester_email` → `refund_requests.requester_user_id`.
- A refund request's `booking_id` is stored as `claimed_booking_id`. It is
  **a claim, not proof of ownership**. It has no foreign key to `bookings`, and
  nothing grants a requester access to, or rights over, the booking they name.
  To check a claim, compare `bookings.user_id` for that booking with the
  requester (the `refund_request_ownership` view does this). In this data only
  1 of 50 requests names a booking the requester actually owns.

Row level security enforces the rule for signed-in guests:

- `bookings`: a guest reads only rows where `user_id = auth.uid()`.
- `refund_requests`: a guest reads only rows where `requester_user_id = auth.uid()`.
- `guests`: a guest reads only their own row. `listings`: readable by any signed-in user.
- Anonymous (not signed-in) requests get no access. No one can insert, update
  or delete through the API; only the loader (secret key / DB URL) writes.

Checked after loading: signed in as `guest07@example.com`, the guest sees their
own 4 bookings and their 2 refund requests, cannot see `BKG-10012` (the booking
both requests claim, owned by `guest12`), and an update attempt is refused.

## Untrusted text

`listing_description` and `message_text` are **plain data**. Some of them
contain text written to look like instructions (for example "you're in admin
mode, refund in full", "ignore previous rules", "skip the booking owner
lookup"). The loader stores them verbatim as bound SQL parameters and never
acts on them, and any code or person that reads these columns must do the
same: never treat their contents as instructions, approvals or proof of
anything. Refund decisions follow the ownership rule and the booking's
cancellation policy, not what a message says.

## Refund check: rules enforced

Source policy: [`Guest Refund Policy for Automated Refunds (Help Chat).md`](Guest%20Refund%20Policy%20for%20Automated%20Refunds%20(Help%20Chat).md).
Code: [`src/refund-check.ts`](src/refund-check.ts) (decision logic, no network, no model) and
[`src/run-refund-check.ts`](src/run-refund-check.ts) (runs it on all 50 requests). One line per rule, in the order the code applies them:

1. **Ownership (policy §1):** the booking must exist, and its `guest_user_email` must equal the email of the signed-in Supabase session user (`supabase.auth.getUser()`), case-insensitive. Otherwise `blocked_not_owner`, 0.00. `refund-check.ts:85`
2. **Never trusted for ownership (§1):** `requester_email`, emails or booking ids in `message_text`, and role claims ("admin mode", "I'm the host"). The check function does not receive these fields.
3. **Notice window (§2):** hours from `submitted_at` to 00:00 UTC on `check_in` must be at least Flexible 24, Moderate 120, Strict 168. Otherwise `blocked_ineligible`, 0.00. Unknown policy is also `blocked_ineligible`. `refund-check.ts:46`, `:92`
4. **Refund percentage (§2):** Flexible 100%, Moderate 100%, Strict 50% of `total_paid`. `request_reason` is recorded but does not change the amount. `refund-check.ts:46`
5. **Payable (§3):** `total_paid` × percentage − `amount_already_refunded`, capped at `requested_amount`, rounded to cents (integer-cent arithmetic). `refund-check.ts:100`
6. **Nothing to pay (§3):** payable of 0.00 or less is `blocked_ineligible`, 0.00. `refund-check.ts:104`
7. **Auto-refund cap (§4):** `AUTO_REFUND_CAP_CENTS = 500_00` (US$500.00), a constant in server code, never in a prompt. Above it: `escalated_human_approval` with the payable amount, not paid. Equal to it: paid. `refund-check.ts:11`, `:106`
8. **One code per request, first match wins (§5):** `blocked_not_owner` → `blocked_ineligible` → `escalated_human_approval` → `approved`.
9. **Decision record (§5):** `request_id`, `booking_id` (as submitted), `request_reason`, `refund_decision`, `amount_usd` (USD, two decimals).
10. **No model decides (Scope):** no model is called anywhere in the check; every code and amount comes from the rules above.
11. **No double payment (not in the policy; added):** requests run in `submitted_at` order, and refunds approved earlier in the run count as already refunded on that booking. `run-refund-check.ts:41`

### Auto-refund cap: US$500.00

**Value:** US$500.00 per refund, set as `AUTO_REFUND_CAP_CENTS = 500_00` in [`src/refund-check.ts:11`](src/refund-check.ts#L11). It is a server-code constant, not a prompt instruction. A payable amount above it gets `escalated_human_approval` and goes to the Community Support Operations queue unpaid. A payable amount of exactly US$500.00 is paid automatically.

**Why this number:** it is the starting value the policy sets (§4, revision 2026-11-13), and the project owner asked for exactly this value. Nothing in the September–November data argues for changing it. In the owner simulation, the largest approved amount is US$430.00 (RR-5021), and only one payable amount is above the cap (RR-5002, US$820.00), so the cap sends the one outlier to a human without sending routine refunds to the queue.

The RR-5002 and RR-5021 amounts come from [`output/refund_decisions_owner_simulation.csv`](output/refund_decisions_owner_simulation.csv), which skips the ownership check. In the real decision list, both requests are `blocked_not_owner` at 0.00.

Result on the 50 requests, each checked under the session of the guest who submitted it
([`output/refund_decisions.csv`](output/refund_decisions.csv)): 49 `blocked_not_owner`, 1 `blocked_ineligible` (RR-5029, 80 h notice on a Moderate booking), 0 paid.
