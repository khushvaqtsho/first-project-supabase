// Applies supabase/schema.sql (idempotent) without loading any data.
//   npm run apply-schema
import { readFileSync } from "node:fs";
import { config } from "dotenv";
import pg from "pg";

config({ path: ".env.local", quiet: true });
if (!process.env.SUPABASE_DB_URL) throw new Error("Set SUPABASE_DB_URL in .env.local");
const db = new pg.Client({ connectionString: process.env.SUPABASE_DB_URL, ssl: { rejectUnauthorized: false } });
await db.connect();
try {
  await db.query("begin");
  await db.query(readFileSync("supabase/schema.sql", "utf8"));
  await db.query("commit");
  const t = await db.query("select count(*) from public.refund_decisions");
  console.log(`Schema applied. refund_decisions rows: ${t.rows[0].count}`);
} catch (e) {
  await db.query("rollback");
  throw e;
} finally {
  await db.end();
}
