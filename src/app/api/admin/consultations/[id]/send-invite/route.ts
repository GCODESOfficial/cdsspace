/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Sends the client their meeting link.
 *
 * The link was being created and then read out of the screen by hand: an
 * admin copied it into WhatsApp or their own mail client, which is where the
 * guest token on it went astray. One button that writes to the address on the
 * request keeps the invitation going to the person who asked for the meeting.
 *
 * The link is taken from the database rather than from the request body, so
 * what arrives is the room that is actually booked and nobody can post an
 * arbitrary address into a CDS Space branded email.
 */
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin-api-auth";
import { sendEmail } from "@/lib/email-from";
import { brandedEmailHtml } from "@/lib/email-template";
import { absolutePublicUrl } from "@/lib/public-site";

function escapeHtml(value: unknown) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char] as string
  ));
}

/** The appointment in the client's words: Lagos time, spelled out. */
function whenText(scheduledAt: string | null) {
  if (!scheduledAt) return "";
  const date = new Date(scheduledAt);
  if (!Number.isFinite(date.getTime())) return "";
  return `${new Intl.DateTimeFormat("en-GB", {
    weekday: "long", day: "numeric", month: "long", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Africa/Lagos",
  }).format(date)} (West Africa Time)`;
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await requireAdmin(req, "consultations.manage");
  if (denied) return denied;
  const { id } = await params;
  const sb: any = getSupabaseAdmin();

  const { data: consultation, error } = await sb
    .from("consultation_requests")
    .select("full_name, email, meeting_link, meeting_topic, meeting_type, scheduled_at")
    .eq("id", id)
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!consultation) return NextResponse.json({ error: "This consultation no longer exists." }, { status: 404 });
  if (!consultation.email) {
    return NextResponse.json({ error: "There is no address on this request to write to." }, { status: 400 });
  }
  if (!consultation.meeting_link) {
    return NextResponse.json({ error: "Schedule the meeting first, so there is a link to send." }, { status: 400 });
  }

  // A cMeet link is stored as a site path. Anything pasted in from Zoom or
  // Google Meet is already absolute and is sent exactly as it was entered.
  const link = /^https?:\/\//i.test(consultation.meeting_link)
    ? consultation.meeting_link
    : absolutePublicUrl(consultation.meeting_link);
  const topic = consultation.meeting_topic || `Consultation with ${consultation.full_name}`;
  const when = whenText(consultation.scheduled_at);
  const firstName = String(consultation.full_name || "").trim().split(/\s+/)[0] || "there";

  const html = brandedEmailHtml(`
    <h2 style="margin:0 0 10px;color:#07133B;font-size:20px;">Your meeting with CDS Space</h2>
    <p style="margin:0 0 14px;color:#33405C;font-size:15px;line-height:1.6;">Hi ${escapeHtml(firstName)}, your ${escapeHtml(topic)} is confirmed. Everything you need to join is below.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:20px;">
      <tr>
        <td style="padding:9px 0;border-bottom:1px solid #EEF2F9;color:#5C6C8B;font-weight:600;width:120px;font-size:14px;">Meeting</td>
        <td style="padding:9px 0;border-bottom:1px solid #EEF2F9;color:#07133B;font-size:14px;">${escapeHtml(topic)}</td>
      </tr>
      ${when ? `<tr>
        <td style="padding:9px 0;border-bottom:1px solid #EEF2F9;color:#5C6C8B;font-weight:600;font-size:14px;">When</td>
        <td style="padding:9px 0;border-bottom:1px solid #EEF2F9;color:#07133B;font-size:14px;">${escapeHtml(when)}</td>
      </tr>` : ""}
    </table>
    <a href="${escapeHtml(link)}" style="display:inline-block;background:#0A4FE8;color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;padding:13px 26px;border-radius:12px;">Join the meeting</a>
    <p style="margin:18px 0 0;color:#5C6C8B;font-size:13px;line-height:1.6;">If the button does not open, paste this into your browser:<br><span style="color:#0A4FE8;word-break:break-all;">${escapeHtml(link)}</span></p>
    <p style="margin:14px 0 0;color:#5C6C8B;font-size:13px;line-height:1.6;">This link is yours. Please keep it to yourself, and simply reply to this email if the time no longer works.</p>
  `, {
    eyebrow: "Meeting invitation",
    preheader: when ? `${topic} - ${when}` : topic,
  });

  const text = [
    `Hi ${firstName},`,
    "",
    `Your ${topic} with CDS Space is confirmed.`,
    when ? `When: ${when}` : "",
    `Join: ${link}`,
    "",
    "This link is yours, so please keep it to yourself. Reply to this email if the time no longer works.",
  ].filter(Boolean).join("\n");

  try {
    await sendEmail({
      to: consultation.email,
      kind: "transactional",
      subject: when ? `Your meeting with CDS Space: ${topic}, ${when}` : `Your meeting with CDS Space: ${topic}`,
      html,
      text,
    });
  } catch (sendError) {
    return NextResponse.json(
      { error: sendError instanceof Error ? sendError.message : "The invitation could not be sent." },
      { status: 502 },
    );
  }

  return NextResponse.json({ ok: true, sent_to: consultation.email });
}
