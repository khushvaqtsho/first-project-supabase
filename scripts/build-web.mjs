// Bundles web/app.ts to public/app.js. Only PUBLIC values are injected: the Supabase URL and
// publishable key. Locally they come from .env.local; on Vercel from project env vars.
import { build } from "esbuild";
import { config } from "dotenv";

config({ path: ".env.local", quiet: true });
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY must be set");
if (/^sb_secret_/.test(key)) throw new Error("Refusing to bundle a secret key into the browser");

await build({
  entryPoints: ["web/app.ts"],
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2020",
  outfile: "public/app.js",
  define: { __SUPABASE_URL__: JSON.stringify(url), __SUPABASE_PUBLISHABLE_KEY__: JSON.stringify(key) },
});
console.log("Built public/app.js");
