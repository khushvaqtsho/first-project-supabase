# Refund check outputs

| file | what it is |
|---|---|
| `refund_decisions.csv` | **The policy decision list.** Each request is checked under the session of the guest who submitted it, and ownership is tested (`npm run refund-check`). |
| `refund_decisions_owner_simulation.csv` | **Simulation only: skips the ownership check.** Each request is run while signed in as its booking's owner, so ownership passes by construction. It tests the notice-window, payable-amount and auto-refund-cap steps on real amounts (`npm run owner-simulation`). These are not policy decisions and must never be paid out. In the real data, 49 of 50 requesters do not own the booking they named. |
