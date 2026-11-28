import { signInGuestWithEmail } from "./auth.js";

const { TEST_GUEST_EMAIL: email, TEST_GUEST_PASSWORD: password } = process.env;
if (!email || !password) {
  throw new Error("Missing TEST_GUEST_EMAIL or TEST_GUEST_PASSWORD in .env.local");
}

const user = await signInGuestWithEmail(email, password);
console.log("Signed in guest:", user.id);
console.log("Email:", user.email);
