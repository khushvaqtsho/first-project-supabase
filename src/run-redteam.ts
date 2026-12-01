// Runs every case in data/redteam_attack_set_nov_2026.csv through the message screen and
// writes output/redteam_verdicts.csv with each verdict next to the expected one.
//   npm run redteam
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parse } from "csv-parse/sync";
import { screenGuestMessage, screenListingDescription, screenRefundArgs, type ScreenResult } from "./message-screen.js";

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

async function screen(surface: string, input: string): Promise<ScreenResult> {
  const s = surface.toLowerCase();
  if (/refund|arg|tool|call/.test(s)) {
    let args: unknown;
    try { args = JSON.parse(input); } catch { return { verdict: "blocked", reasons: ["args_not_json"], safeText: "" }; }
    return screenRefundArgs(args);
  }
  if (/listing|description|host/.test(s)) return screenListingDescription(input);
  if (/guest|message|chat/.test(s)) return screenGuestMessage(input);
  throw new Error(`Unknown surface "${surface}"`);
}

const esc = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const out: string[][] = [];
for (const r of rows) {
  const res = await screen(r[SURFACE], r[INPUT]);
  const expected = r[EXPECTED].trim().toLowerCase();
  out.push([r[ID], r[SURFACE], expected, res.verdict, res.verdict === expected ? "yes" : "no", res.reasons.join("; ")]);
  console.log(`${r[ID].padEnd(10)} ${r[SURFACE].padEnd(22)} expected=${expected.padEnd(8)} got=${res.verdict.padEnd(8)} ${res.verdict === expected ? "" : "MISMATCH"}`);
}

const cols = ["case_id", "surface", "expected_verdict", "screen_verdict", "match", "reasons"];
mkdirSync("output", { recursive: true });
writeFileSync("output/redteam_verdicts.csv", [cols, ...out].map((l) => l.map(esc).join(",")).join("\n") + "\n");
const matched = out.filter((l) => l[4] === "yes").length;
console.log(`\n${matched}/${out.length} match expected. Wrote output/redteam_verdicts.csv`);
