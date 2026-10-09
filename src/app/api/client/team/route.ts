import { NextRequest, NextResponse } from "next/server";
import { getClientAccountState } from "@/lib/client-account";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { checkIntelligenceRateLimit } from "@/lib/intelligence/rate-limit";
import { brandedEmailHtml } from "@/lib/email-template";
import { sendEmail } from "@/lib/email-from";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || "https://cdsspace.pro").replace(/\/$/, "");
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * A client's teammates: people they invite by email to see the deliveries
 * they choose to share. Also lists invitations addressed to this account, so
 * a teammate can accept from their own dashboard.
 */
export async function GET() {
  const account = await getClientAccountState();
  if (!account?.agreement) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const email = String((account.profile as { email?: string }).email || "").toLowerCase();
  const [members, invitations] = await Promise.all([
    glashQuery(
      `select m.id, m.email, m.status, m.invited_at, m.accepted_at, coalesce(p.full_name, p.email) member_name
         from public.client_team_members m
         left join public.profiles p on p.id = m.member_user_id
        where m.owner_user_id = $1 and m.status <> 'removed'
        order by m.status, m.invited_at desc`,
      [account.user.id],
    ),
    glashQuery(
      `select m.id, m.status, m.invite_token::text, coalesce(o.company_name, o.full_name, o.email) owner_name
         from public.client_team_members m
         join public.profiles o on o.id = m.owner_user_id
        where m.status <> 'removed' and (m.member_user_id = $1 or (m.member_user_id is null and m.email = $2))`,
      [account.user.id, email],
    ),
  ]);
  return NextResponse.json({ members, invitations });
}

export async function POST(req: NextRequest) {
  const account = await getClientAccountState();
  if (!account?.agreement) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!checkIntelligenceRateLimit(`client-team-invite:${account.user.id}`, 20, 60 * 60_000).allowed) {
    return NextResponse.json({ error: "Too many invitations for now. Try again later." }, { status: 429 });
  }
  const body = await req.json().catch(() => ({}));
  const email = String(body?.email || "").trim().toLowerCase().slice(0, 320);
  const profile = account.profile as { email?: string; full_name?: string | null; company_name?: string | null };
  if (!EMAIL.test(email)) return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  if (email === String(profile.email || "").toLowerCase()) return NextResponse.json({ error: "That is your own address." }, { status: 400 });

  const member = await glashMaybeOne<{ id: string; invite_token: string; status: string }>(
    `insert into public.client_team_members (owner_user_id, email)
     values ($1, $2)
     on conflict (owner_user_id, email) do update
       set status = case when client_team_members.status = 'removed' then 'invited' else client_team_members.status end,
           invited_at = case when client_team_members.status = 'removed' then now() else client_team_members.invited_at end,
           updated_at = now()
     returning id, invite_token::text, status`,
    [account.user.id, email],
  );
  if (!member) return NextResponse.json({ error: "The invitation could not be created." }, { status: 500 });

  const inviter = profile.full_name || profile.company_name || profile.email || "A CDS Space client";
  const link = `${SITE_URL}/dashboard/team?invite=${member.invite_token}`;
  try {
    await sendEmail({
      to: email,
      subject: `${inviter} invited you to their CDS Space deliveries`,
      text: `${inviter} invited you to see the design work CDS Space delivers to them. Accept here: ${link}`,
      html: brandedEmailHtml(
        `<p style="margin:0 0 14px;">Hello,</p>
         <p style="margin:0 0 14px;">${escapeHtml(inviter)} invited you to see the design work CDS Space delivers to them, and to comment on it.</p>
         <p style="margin:0 0 18px;">Sign in, or create your CDS Space account with this email address, to accept.</p>
         <table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="border-radius:10px;background:#0A4FE8;"><a href="${escapeHtml(link)}" style="display:inline-block;padding:13px 22px;color:#ffffff;text-decoration:none;font-weight:700;">Accept the invitation</a></td></tr></table>`,
        { eyebrow: "Team invitation", preheader: `${inviter} invited you to their CDS Space deliveries` },
      ),
    });
  } catch (error) {
    console.error("[client/team] invite email", error);
    return NextResponse.json({ member, warning: "The invitation was saved, but the email could not be sent." });
  }
  return NextResponse.json({ member });
}

export async function DELETE(req: NextRequest) {
  const account = await getClientAccountState();
  if (!account?.agreement) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const id = String(body?.id || "");
  const removed = await glashMaybeOne(
    `update public.client_team_members set status = 'removed', updated_at = now() where id = $1 and owner_user_id = $2 returning id`,
    [id, account.user.id],
  ).catch(() => null);
  if (!removed) return NextResponse.json({ error: "Teammate not found." }, { status: 404 });
  return NextResponse.json({ ok: true });
}
