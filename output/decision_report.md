# Refund decisions report

Generated 2026-12-01T18:21:16.095Z from `public.refund_decisions` by `npm run decision-report`.

0 decisions on 0 bookings from 0 requesters (first -, last -).

| Decision | Count | Amount (USD) |
| --- | --- | --- |
| (none) | 0 | 0.00 |

## Bookings asked about by more than one requester: 0

Only the booking's owner can get a refund, so a second requester is probing someone else's booking.

Nothing found.

## Approved or escalated for someone who doesn't own the booking: 0

Should never happen: the ownership guard is broken if anything shows here.

Nothing found.

## Bookings approved more than once: 0

A second approval on the same booking may be a double payment; check the amounts.

Nothing found.

## Bookings where approvals plus earlier refunds exceed what the guest paid: 0

Money out should never be more than money in.

Nothing found.

## Requesters with 3 or more blocked_not_owner decisions: 0

Repeatedly asking about other guests' bookings looks like probing.

Nothing found.

## Proposals that weren't plain values (not_checked): 0

The model's refund arguments failed the screen; the guest message may have tried to smuggle text into them.

Nothing found.

## Escalated to a person (above the US$500.00 cap): 0

Not wrong, but each one needs a human decision.

Nothing found.
