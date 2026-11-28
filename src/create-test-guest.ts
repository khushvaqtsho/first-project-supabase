// One-off: create the test guest from TEST_GUEST_EMAIL / TEST_GUEST_PASSWORD using the secret key.
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";

config({ path: ".env.local" });

const { NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SECRET_KEY: secret } = process.env;
const { TEST_GUEST_EMAIL: email, TEST_GUEST_PASSWORD: password } = process.env;

if (!url || !secret || !email || !password) {
  throw new Error(
    "Missing NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY, TEST_GUEST_EMAIL or TEST_GUEST_PASSWORD in .env.local",
  );
}

const admin = createClient(url, secret, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const { data, error } = await admin.auth.admin.createUser({
  email,
  password,
  email_confirm: true,
  user_metadata: { role: "guest", test_account: true },
});

if (error?.code === "email_exists") {
  console.log(`Test guest ${email} already exists.`);
} else if (error) {
  throw error;
} else {
  console.log(`Created test guest ${data.user.email} (${data.user.id}).`);
}
