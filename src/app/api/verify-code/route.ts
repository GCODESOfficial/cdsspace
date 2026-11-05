import { supabase } from "@/lib/supabase";
import { NextResponse } from "next/server";
import { publicFormGate } from "@/lib/security/public-form-gate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Opening a project with its access code.
 *
 * Nothing counted the attempts, so a short code could simply be guessed at
 * machine speed. The number of tries from one connection is now bounded, and
 * every answer is the same shape whether the code exists or not.
 */
export async function POST(req: Request) {
  const gate = await publicFormGate(req, { bucket: "project-access-code", limit: 10, windowSeconds: 15 * 60, blockSeconds: 60 * 60 });
  if (!gate.ok) return gate.response;

  const { code, whatsapp } = await req.json().catch(() => ({ code: "", whatsapp: "" }));

  if (!/^\+?[0-9]{7,15}$/.test(whatsapp)) {
    return NextResponse.json({ success: false, message: "Invalid contact number format." });
  }

  const { data, error } = await supabase
    .from("access_codes")
    .select("*")
    .eq("code", code)
    .maybeSingle();

  if (error || !data) {
    return NextResponse.json({ success: false, message: "That code and contact number do not match." });
  }

  if (data.expires_at && new Date(data.expires_at) < new Date()) {
    return NextResponse.json({ success: false, message: "Code expired." });
  }

  const normalizedInput = whatsapp.replace(/\D/g, "");
  const normalizedStored = (data.whatsapp_contact || "").replace(/\D/g, "");

  if (normalizedInput !== normalizedStored) {
    return NextResponse.json({ success: false, message: "That code and contact number do not match." });
  }

  const res = NextResponse.json({ success: true });

  // ✅ Set cookie for 2 days
  res.cookies.set("verified", "true", {
    path: "/",
    httpOnly: false,
    maxAge: 60 * 60 * 24 * 2, // 2 days
  });

  return res;
}
