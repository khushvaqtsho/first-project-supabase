// Browser side of the Help chat. Bundled to public/app.js by scripts/build-web.mjs.
// Only the public Supabase URL and publishable key are in here (injected at build time).
import { createClient, type Session } from "@supabase/supabase-js";

declare const __SUPABASE_URL__: string;
declare const __SUPABASE_PUBLISHABLE_KEY__: string;

const supabase = createClient(__SUPABASE_URL__, __SUPABASE_PUBLISHABLE_KEY__);
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const signin = $("signin"), chat = $("chat"), log = $("log");
const form = $<HTMLFormElement>("signin-form"), err = $("signin-error");
const input = $<HTMLTextAreaElement>("message"), send = $<HTMLButtonElement>("send");

let session: Session | null = null;

function show(s: Session | null) {
  session = s;
  signin.hidden = !!s;
  chat.hidden = !s;
  if (s) $("who").textContent = s.user.email ?? "";
}

supabase.auth.getSession().then(({ data }) => show(data.session));
supabase.auth.onAuthStateChange((_e, s) => show(s));

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  err.textContent = "";
  const fd = new FormData(form);
  const { error } = await supabase.auth.signInWithPassword({ email: String(fd.get("email")), password: String(fd.get("password")) });
  if (error) err.textContent = error.message;
});
$("signout").addEventListener("click", () => supabase.auth.signOut());

function bubble(who: "you" | "bot" | "system", text: string, extra?: HTMLElement) {
  const div = document.createElement("div");
  div.className = `msg ${who}`;
  const p = document.createElement("p");
  p.textContent = text; // textContent only: model output is never rendered as HTML
  div.append(p);
  if (extra) div.append(extra);
  log.append(div);
  log.scrollTop = log.scrollHeight;
  return div;
}

const LABELS: Record<string, string> = {
  approved: "Approved",
  escalated_human_approval: "Sent to a person",
  blocked_ineligible: "Not eligible",
  blocked_not_owner: "Not your booking",
  not_checked: "Not checked",
};

async function submit() {
  const text = input.value.trim();
  if (!text || !session) return;
  input.value = "";
  send.disabled = true;
  bubble("you", text);
  const pending = bubble("system", "Checking…");
  try {
    const { data } = await supabase.auth.getSession(); // fresh token
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` },
      body: JSON.stringify({ message: text }),
    });
    const body = await res.json();
    pending.remove();
    if (!res.ok) { bubble("system", body.error ?? `Error ${res.status}`); return; }
    let card: HTMLElement | undefined;
    if (body.decision) {
      const d = body.decision;
      card = document.createElement("div");
      card.className = `decision ${d.refund_decision}`;
      const h = document.createElement("strong");
      h.textContent = `Refund check: ${LABELS[d.refund_decision] ?? d.refund_decision}` + (d.refund_decision === "approved" || d.refund_decision === "escalated_human_approval" ? ` · US$${d.amount_usd}` : "");
      const n = document.createElement("span");
      n.textContent = `${d.booking_id} · ${d.note}`;
      card.append(h, n);
    }
    const div = bubble("bot", body.reply, card);
    if (body.screen?.message === "blocked") div.classList.add("blocked");
  } catch {
    pending.remove();
    bubble("system", "Network error. Please try again.");
  } finally {
    send.disabled = false;
    input.focus();
  }
}

send.addEventListener("click", submit);
input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } });
