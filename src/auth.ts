import type { User } from "@supabase/supabase-js";
import { supabase } from "./supabase.js";

/** Sign in as a guest (Supabase anonymous sign-in). Requires anonymous sign-ins to be enabled. */
export async function signInAsGuest(): Promise<User> {
  const { data, error } = await supabase.auth.signInAnonymously();
  if (error) throw error;
  if (!data.user) throw new Error("Guest sign-in returned no user");
  return data.user;
}

/** Sign in a guest account with email and password. */
export async function signInGuestWithEmail(email: string, password: string): Promise<User> {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
  if (!data.user) throw new Error("Guest sign-in returned no user");
  return data.user;
}
