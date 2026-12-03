"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";

export interface PortalState {
  error?: string;
  message?: string;
}

export async function portalSignIn(_: PortalState, formData: FormData): Promise<PortalState> {
  if (!isSupabaseConfigured()) return { error: "El portal no está configurado." };
  const parsed = z.email("Ingresá un email válido").safeParse(String(formData.get("email") ?? "").trim());
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const supabase = await createClient();
  const h = await headers();
  const origin = process.env.AUTH_REDIRECT_ORIGIN?.replace(/\/$/, "") || h.get("origin") || `https://${h.get("host")}`;
  const { error } = await supabase.auth.signInWithOtp({
    email: parsed.data,
    options: { shouldCreateUser: false, emailRedirectTo: `${origin}/auth/callback?next=/portal` },
  });
  if (error) return { error: "No pudimos mandarte el link. Pedile a tu proveedor un link de ingreso nuevo." };
  return { message: "Si tu email tiene una invitación, te llega un link para entrar." };
}

export async function portalUpdateNotes(formData: FormData) {
  const supabase = await createClient();
  const doc = String(formData.get("document_id"));
  const party = String(formData.get("party_id"));
  const notes = String(formData.get("notes") ?? "").slice(0, 2000);
  const { error } = await supabase.rpc("guest_update_document_notes", { p_doc: doc, p_notes: notes });
  revalidatePath(`/portal/${party}`);
  if (error) redirect(`/portal/${party}?error=${encodeURIComponent("No tenés permiso para modificar este movimiento")}`);
  redirect(`/portal/${party}?ok=1`);
}

export async function portalSignOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/portal");
}
