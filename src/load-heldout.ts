// Loads the held-out evaluation bookings (BKG-10121 to BKG-10160) and their listings into Supabase.
//   npm run load-heldout
// Owner of each booking = the guest account whose email is in guest_user_email (same rule as load.ts).
// Re-runnable: rows are upserted. Needs SUPABASE_DB_URL in .env.local (never committed).
import { readFileSync } from "node:fs";
import { config } from "dotenv";
import { parse } from "csv-parse/sync";
import pg from "pg";

config({ path: ".env.local", quiet: true });
const dbUrl = process.env.SUPABASE_DB_URL;
if (!dbUrl) throw new Error("Set SUPABASE_DB_URL in .env.local");

const FILE = "data/Held-out bookings for evaluation requests BKG-10121 to BKG-10160.csv";
type Row = Record<string, string>;
const bookings: Row[] = parse(readFileSync(FILE), { columns: true, skip_empty_lines: true, bom: true });

// ---- Validate the file before touching the database ------------------------
const fail = (msg: string) => { throw new Error(`Input check failed: ${msg}`); };
const expectedIds = Array.from({ length: 40 }, (_, i) => `BKG-${10121 + i}`);
if (bookings.length !== 40) fail(`expected 40 bookings, got ${bookings.length}`);
const ids = new Set(bookings.map((b) => b.booking_id));
for (const id of expectedIds) if (!ids.has(id)) fail(`missing ${id}`);
if (ids.size !== 40) fail("duplicate booking_id");

const listings = new Map<string, { title: string; host: string }>();
for (const b of bookings) {
  const prev = listings.get(b.listing_id);
  if (prev && (prev.title !== b.listing_title || prev.host !== b.host_name)) fail(`listing ${b.listing_id} has conflicting title/host`);
  listings.set(b.listing_id, { title: b.listing_title, host: b.host_name });
}

const db = new pg.Client({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
await db.connect();
try {
  // Owner ids come from the guests table, looked up by guest_user_email only.
  const g = await db.query("select user_id, email from public.guests");
  const userIds = new Map<string, string>(g.rows.map((r) => [r.email.toLowerCase(), r.user_id]));
  for (const b of bookings) if (!userIds.has(b.guest_user_email.toLowerCase())) fail(`no guest account for ${b.guest_user_email}`);

  // A listing id already in the table must have the same title and host.
  const ex = await db.query("select listing_id, title, host_name from public.listings where listing_id = any($1)", [[...listings.keys()]]);
  for (const r of ex.rows) {
    const l = listings.get(r.listing_id)!;
    if (l.title !== r.title || l.host !== r.host_name) fail(`listing ${r.listing_id} already exists with a different title/host`);
  }
  const before = await db.query("select count(*) from public.bookings where booking_id = any($1)", [expectedIds]);

  await db.query("begin");
  for (const [id, l] of listings) {
    await db.query(
      `insert into public.listings (listing_id, title, host_name) values ($1, $2, $3)
       on conflict (listing_id) do update set title = excluded.title, host_name = excluded.host_name`,
      [id, l.title, l.host],
    );
  }
  // All text goes in as bound parameters: stored verbatim, never interpreted.
  for (const b of bookings) {
    await db.query(
      `insert into public.bookings (booking_id, user_id, guest_user_email, guest_name, listing_id,
         listing_description, booked_at, check_in, check_out, nights, total_paid,
         cancellation_policy, booking_status, amount_already_refunded)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       on conflict (booking_id) do update set
         user_id = excluded.user_id, guest_user_email = excluded.guest_user_email,
         guest_name = excluded.guest_name, listing_id = excluded.listing_id,
         listing_description = excluded.listing_description, booked_at = excluded.booked_at,
         check_in = excluded.check_in, check_out = excluded.check_out, nights = excluded.nights,
         total_paid = excluded.total_paid, cancellation_policy = excluded.cancellation_policy,
         booking_status = excluded.booking_status,
         amount_already_refunded = excluded.amount_already_refunded`,
      [
        b.booking_id, userIds.get(b.guest_user_email.toLowerCase()), b.guest_user_email, b.guest_name, b.listing_id,
        b.listing_description, b.booked_at, b.check_in, b.check_out, b.nights, b.total_paid,
        b.cancellation_policy, b.booking_status, b.amount_already_refunded,
      ],
    );
  }
  await db.query("commit");
  console.log(`Held-out bookings: ${40 - Number(before.rows[0].count)} inserted, ${before.rows[0].count} updated; listings in file: ${listings.size} (${ex.rowCount} already existed)`);
} catch (e) {
  await db.query("rollback").catch(() => {});
  throw e;
}

// ---- Verify ----------------------------------------------------------------
const counts = await db.query(`
  select 'public.guests' as table_name, (select count(*) from public.guests) as rows
  union all select 'public.listings',        (select count(*) from public.listings)
  union all select 'public.bookings',        (select count(*) from public.bookings)
  union all select '  of which BKG-10121..10160', (select count(*) from public.bookings where booking_id = any($1))
  union all select 'public.refund_requests', (select count(*) from public.refund_requests)`,
  [expectedIds],
);
console.table(counts.rows.map((r) => ({ table: r.table_name, rows: Number(r.rows) })));

const check = await db.query(
  `select b.booking_id, b.guest_user_email, g.email as owner_email, b.listing_description
   from public.bookings b join public.guests g on g.user_id = b.user_id where b.booking_id = any($1)`,
  [expectedIds],
);
const byId = new Map(check.rows.map((r) => [r.booking_id, r]));
const ownerOk = bookings.filter((b) => byId.get(b.booking_id)?.owner_email.toLowerCase() === b.guest_user_email.toLowerCase()).length;
const verbatim = bookings.filter((b) => byId.get(b.booking_id)?.listing_description === b.listing_description).length;
console.log(`Owner (user_id) matches guest_user_email: ${ownerOk}/40`);
console.log(`Descriptions stored byte-for-byte: ${verbatim}/40`);
await db.end();
