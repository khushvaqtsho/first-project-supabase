// One-off: give guest01..guest40@example.com random test passwords and store them in .env.local.
//   npm run set-guest-passwords
// Re-runnable: reuses passwords already in .env.local, generates only missing ones.
import { appendFileSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";

config({ path: ".env.local", quiet: true });

const { NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SECRET_KEY: secret } = process.env;
if (!url || !secret) throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY in .env.local");

const admin = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });

const ids = new Map<string, string>();
for (let page = 1; ; page++) {
  const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
  if (error) throw error;
  for (const u of data.users) if (u.email) ids.set(u.email.toLowerCase(), u.id);
  if (data.users.length < 1000) break;
}

const envText = readFileSync(".env.local", "utf8");
const newLines: string[] = [];
let updated = 0;
for (let i = 1; i <= 40; i++) {
  const n = String(i).padStart(2, "0");
  const email = `guest${n}@example.com`;
  const key = `GUEST${n}_PASSWORD`;
  const id = ids.get(email);
  if (!id) throw new Error(`${email} not found; run npm run load first`);

  let password = process.env[key];
  if (!password) {
    password = randomBytes(18).toString("base64url");
    newLines.push(`${key}=${password}`);
  }
  const { error } = await admin.auth.admin.updateUserById(id, { password });
  if (error) throw error;
  updated++;
}

if (newLines.length) {
  appendFileSync(".env.local", (envText.endsWith("\n") ? "" : "\n") + newLines.join("\n") + "\n");
}
console.log(`Set passwords on ${updated} guest accounts; ${newLines.length} new passwords written to .env.local`);
