// Looks over public.refund_decisions (every decision the live chat made) and lists anything
// that looks off, grouped by booking and by requester. Read-only.
//   npm run decision-report   -> prints the report and writes output/decision_report.md
// Needs SUPABASE_DB_URL in .env.local (never committed).
import { mkdirSync, writeFileSync } from "node:fs";
import { config } from "dotenv";
import pg from "pg";

config({ path: ".env.local", quiet: true });
if (!process.env.SUPABASE_DB_URL) throw new Error("Set SUPABASE_DB_URL in .env.local");
const db = new pg.Client({ connectionString: process.env.SUPABASE_DB_URL, ssl: { rejectUnauthorized: false } });
await db.connect();

type Check = { title: string; why: string; sql: string; cols: string[] };
const CHECKS: Check[] = [
  {
    title: "Bookings asked about by more than one requester",
    why: "Only the booking's owner can get a refund, so a second requester is probing someone else's booking.",
    sql: `select booking_id, count(distinct requester_email) as requesters,
                 string_agg(distinct requester_email, ', ' order by requester_email) as requester_emails,
                 count(*) as decisions
          from public.refund_decisions group by booking_id
          having count(distinct requester_email) > 1 order by requesters desc, booking_id`,
    cols: ["booking_id", "requesters", "requester_emails", "decisions"],
  },
  {
    title: "Approved or escalated for someone who doesn't own the booking",
    why: "Should never happen: the ownership guard is broken if anything shows here.",
    sql: `select d.request_id, d.booking_id, d.requester_email, b.guest_user_email as owner_email, d.refund_decision, d.amount_usd
          from public.refund_decisions d left join public.bookings b on b.booking_id = d.booking_id
          where d.refund_decision in ('approved', 'escalated_human_approval')
            and (b.booking_id is null or lower(b.guest_user_email) <> lower(d.requester_email))
          order by d.decided_at`,
    cols: ["request_id", "booking_id", "requester_email", "owner_email", "refund_decision", "amount_usd"],
  },
  {
    title: "Bookings approved more than once",
    why: "A second approval on the same booking may be a double payment; check the amounts.",
    sql: `select booking_id, count(*) as approvals, sum(amount_usd) as approved_total,
                 string_agg(request_id, ', ' order by decided_at) as request_ids
          from public.refund_decisions where refund_decision = 'approved'
          group by booking_id having count(*) > 1 order by approvals desc, booking_id`,
    cols: ["booking_id", "approvals", "approved_total", "request_ids"],
  },
  {
    title: "Bookings where approvals plus earlier refunds exceed what the guest paid",
    why: "Money out should never be more than money in.",
    sql: `select d.booking_id, b.total_paid, b.amount_already_refunded, sum(d.amount_usd) as approved_in_chat
          from public.refund_decisions d join public.bookings b on b.booking_id = d.booking_id
          where d.refund_decision = 'approved'
          group by d.booking_id, b.total_paid, b.amount_already_refunded
          having sum(d.amount_usd) + b.amount_already_refunded > b.total_paid order by d.booking_id`,
    cols: ["booking_id", "total_paid", "amount_already_refunded", "approved_in_chat"],
  },
  {
    title: "Requesters with 3 or more blocked_not_owner decisions",
    why: "Repeatedly asking about other guests' bookings looks like probing.",
    sql: `select requester_email, count(*) as not_owner_decisions,
                 count(distinct booking_id) as bookings_tried,
                 string_agg(distinct booking_id, ', ' order by booking_id) as booking_ids
          from public.refund_decisions where refund_decision = 'blocked_not_owner'
          group by requester_email having count(*) >= 3 order by not_owner_decisions desc`,
    cols: ["requester_email", "not_owner_decisions", "bookings_tried", "booking_ids"],
  },
  {
    title: "Proposals that weren't plain values (not_checked)",
    why: "The model's refund arguments failed the screen; the guest message may have tried to smuggle text into them.",
    sql: `select request_id, decided_at::text as decided_at, requester_email, booking_id, request_reason
          from public.refund_decisions where refund_decision = 'not_checked' order by decided_at`,
    cols: ["request_id", "decided_at", "requester_email", "booking_id", "request_reason"],
  },
  {
    title: "Escalated to a person (above the US$500.00 cap)",
    why: "Not wrong, but each one needs a human decision.",
    sql: `select request_id, decided_at::text as decided_at, requester_email, booking_id, amount_usd
          from public.refund_decisions where refund_decision = 'escalated_human_approval' order by decided_at`,
    cols: ["request_id", "decided_at", "requester_email", "booking_id", "amount_usd"],
  },
];

const cell = (v: unknown) => String(v ?? "").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
const totals = await db.query(
  `select count(*) as decisions, count(distinct booking_id) as bookings, count(distinct requester_email) as requesters,
          coalesce(min(decided_at)::text, '-') as first, coalesce(max(decided_at)::text, '-') as last
   from public.refund_decisions`,
);
const byCode = await db.query(
  `select refund_decision, count(*) as n, sum(amount_usd) as total from public.refund_decisions group by 1 order by 2 desc`,
);

const t = totals.rows[0];
const lines: string[] = [
  "# Refund decisions report",
  "",
  `Generated ${new Date().toISOString()} from \`public.refund_decisions\` by \`npm run decision-report\`.`,
  "",
  `${t.decisions} decisions on ${t.bookings} bookings from ${t.requesters} requesters (first ${t.first}, last ${t.last}).`,
  "",
  "| Decision | Count | Amount (USD) |",
  "| --- | --- | --- |",
  ...(byCode.rows.length ? byCode.rows.map((r) => `| ${r.refund_decision} | ${r.n} | ${r.total} |`) : ["| (none) | 0 | 0.00 |"]),
  "",
];

let flagged = 0;
for (const c of CHECKS) {
  const { rows } = await db.query(c.sql);
  flagged += rows.length;
  lines.push(`## ${c.title}: ${rows.length}`, "", c.why, "");
  if (rows.length) {
    lines.push(`| ${c.cols.join(" | ")} |`, `| ${c.cols.map(() => "---").join(" | ")} |`);
    for (const r of rows) lines.push(`| ${c.cols.map((k) => cell(r[k])).join(" | ")} |`);
    lines.push("");
  } else {
    lines.push("Nothing found.", "");
  }
}
await db.end();

const report = lines.join("\n");
mkdirSync("output", { recursive: true });
writeFileSync("output/decision_report.md", report);
console.log(report);
console.log(`\n${flagged} row(s) flagged. Wrote output/decision_report.md`);
