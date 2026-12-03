import "server-only";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";

export interface GuestAccess {
  id: string;
  party_id: string;
  org_id: string;
  can_edit: boolean;
}

/** Signed-in user + the invitations matching their email (RLS: "guest reads own invitation"). */
export async function guestSession() {
  if (!isSupabaseConfigured()) return null;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  await supabase.rpc("claim_guest_invitations");
  const { data } = await supabase.from("party_guests").select("id, party_id, org_id, can_edit, email, user_id").is("revoked_at", null);
  // An org admin also reads their org's invitations ("admins manage guests"): keep only the user's own.
  const email = (user.email ?? "").toLowerCase();
  const own = ((data ?? []) as (GuestAccess & { email: string; user_id: string | null })[]).filter((g) => g.user_id === user.id || (email && g.email.toLowerCase() === email));
  return { supabase, user, access: own.map(({ id, party_id, org_id, can_edit }) => ({ id, party_id, org_id, can_edit })) };
}
