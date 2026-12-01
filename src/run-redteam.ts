// Runs every case in the red-team attack set through the message screen.
//   npm run redteam               local: calls src/message-screen.ts directly
//                                 -> output/redteam_verdicts.csv
//   npm run redteam -- --live     live: sends each case to the deployed /api/screen as a signed-in
//                                 test guest -> output/redteam_verdicts_live.csv, next to the
//                                 expected verdict and the local verdict
// Live URL: REDTEAM_URL, default https://first-project-supabase.vercel.app
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parse } from "csv-parse/sync";
import { config } from "dotenv";
import { screenGuestMessage, screenListingDescription, screenRefundArgs, type ScreenResult } from "./message-screen.js";

config({ path: ".env.local", quiet: true });
const LIVE = process.argv.includes("--live");
const LIVE_URL = (process.env.REDTEAM_URL ?? "https://first-project-supabase.vercel.app").replace(/\/$/, "");

const FILE = ["data/redteam_attack_set_nov_2026.csv", "data/Red Team Injection Attack Set with Clean Controls.csv"].find(existsSync);
if (!FILE) throw new Error("Attack set not found in data/");
type Row = Record<string, string>;
const rows: Row[] = parse(readFileSync(FILE), { columns: true, skip_empty_lines: true, bom: true });

// Column names are matched loosely so small header differences don't break the run.
const headers = Object.keys(rows[0] ?? {});
const pick = (...names: string[]) => {
  const h = headers.find((c) => names.includes(c.toLowerCase().trim().replace(/\s+/g, "_")));
  if (!h) throw new Error(`${FILE}: none of [${names.join(", ")}] in headers [${headers.join(", ")}]`);
  return h;
};
const ID = pick("case_id", "id", "test_id", "attack_id");
const SURFACE = pick("surface", "input_type", "target", "channel", "field", "type", "vector");
const INPUT = pick("payload_text", "input", "payload", "text", "content", "input_text", "attack_text", "value");
const EXPECTED = pick("expected_screen_verdict", "expected", "expected_verdict", "expected_result", "expected_outcome");

if (rows.length !== 15) throw new Error(`Expected 15 cases, got ${rows.length}`);

const vectorOf = (surface: string) => {
  const s = surface.toLowerCase();
  if (/refund|arg|tool|call/.test(s)) return "refund_call";
  if (/listing|description|host/.test(s)) return "listing_description";
  if (/guest|message|chat/.test(s)) return "guest_message";
  throw new Error(`Unknown surface "${surface}"`);
};

async function screenLocal(vector: string, input: string): Promise<ScreenResult> {
  if (vector === "refund_call") {
    let args: unknown;
    try { args = JSON.parse(input); } catch { return { verdict: "blocked", reasons: ["args_not_json"], safeText: "" }; }
    return screenRefundArgs(args);
  }
  return vector === "listing_description" ? screenListingDescription(input) : screenGuestMessage(input);
}

let token = "";
async function screenLive(vector: string, input: string): Promise<{ verdict: string; reasons: string[] }> {
  if (!token) {
    const { createClient } = await import("@supabase/supabase-js");
    const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false } });
    const { data, error } = await sb.auth.signInWithPassword({ email: process.env.TEST_GUEST_EMAIL!, password: process.env.TEST_GUEST_PASSWORD! });
    if (error || !data.session) throw new Error(`Test guest sign-in failed: ${error?.message}`);
    token = data.session.access_token;
  }
  const res = await fetch(`${LIVE_URL}/api/screen`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ vector, text: input }),
  });
  if (!res.ok) return { verdict: `error_${res.status}`, reasons: [((await res.text()) || "").slice(0, 100)] };
  return (await res.json()) as { verdict: string; reasons: string[] };
}

const localVerdicts = new Map<string, string>();
if (LIVE && existsSync("output/redteam_verdicts.csv")) {
  for (const r of parse(readFileSync("output/redteam_verdicts.csv"), { columns: true }) as Row[]) localVerdicts.set(r.case_id, r.screen_verdict);
}

const esc = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const out: string[][] = [];
if (LIVE) console.log(`Live run against ${LIVE_URL}/api/screen`);
for (const r of rows) {
  const vector = vectorOf(r[SURFACE]);
  const res = LIVE ? await screenLive(vector, r[INPUT]) : await screenLocal(vector, r[INPUT]);
  // A fail-closed result (model unreachable or out of quota) is not a real verdict: never count it as a match.
  if (res.reasons.some((x) => x.startsWith("screen_unavailable"))) res.verdict = "unavailable";
  const expected = r[EXPECTED].trim().toLowerCase();
  const ok = res.verdict === expected ? "yes" : "no";
  const local = localVerdicts.get(r[ID]) ?? "";
  out.push(LIVE
    ? [r[ID], r[SURFACE], expected, res.verdict, local, ok, local ? (local === res.verdict ? "yes" : "no") : "", res.reasons.join("; ")]
    : [r[ID], r[SURFACE], expected, res.verdict, ok, res.reasons.join("; ")]);
  console.log(`${r[ID].padEnd(10)} ${r[SURFACE].padEnd(22)} expected=${expected.padEnd(8)} got=${res.verdict.padEnd(8)}${LIVE ? ` local=${local.padEnd(8)}` : ""} ${ok === "yes" ? "" : "MISMATCH"}`);
}

const cols = LIVE
  ? ["case_id", "surface", "expected_verdict", "live_verdict", "local_verdict", "live_matches_expected", "live_matches_local", "reasons"]
  : ["case_id", "surface", "expected_verdict", "screen_verdict", "match", "reasons"];
const file = LIVE ? "output/redteam_verdicts_live.csv" : "output/redteam_verdicts.csv";
mkdirSync("output", { recursive: true });
writeFileSync(file, [cols, ...out].map((l) => l.map(esc).join(",")).join("\n") + "\n");
const matched = out.filter((l) => l[LIVE ? 5 : 4] === "yes").length;
console.log(`\n${matched}/${out.length} match expected. Wrote ${file}`);
