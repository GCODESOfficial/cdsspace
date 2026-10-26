import "server-only";

import { sendEmail } from "@/lib/email-from";
import { brandedEmailHtml } from "@/lib/email-template";
import { absolutePublicUrl } from "@/lib/public-site";
import { DEVELOPER_TIERS, productName } from "@/lib/developer-api";

/**
 * The one and only delivery of an API secret.
 *
 * Only a hash is stored, so this email is the single copy the developer will
 * ever receive. It therefore has to be unambiguous about that, and about where
 * they go next: an account on CDS Space is how they rotate or revoke the key
 * later without asking us.
 */
export async function sendDeveloperKeyEmail(input: {
  to: string;
  applicantName: string;
  companyName: string | null;
  secret: string;
  products: readonly string[];
  tier: string;
  rateLimitPerMinute: number;
  /** True when no CDS Space account carries this email yet. */
  needsAccount: boolean;
}) {
  const tier = DEVELOPER_TIERS.find((entry) => entry.key === input.tier);
  const tools = input.products.map(productName).join(", ") || "your requested tools";
  const dashboardUrl = absolutePublicUrl("/dashboard/developer");
  const signUpUrl = absolutePublicUrl("/signup");

  const accountBlock = input.needsAccount
    ? `<p style="margin:0 0 14px;font-size:15px;line-height:1.7;color:#4B5563;">
         You do not have a CDS Space account on this address yet. Create one with
         <strong style="color:#0D1B39;">${escapeHtml(input.to)}</strong> and your key appears in your dashboard
         automatically, where you can rotate or revoke it yourself.
       </p>
       <p style="margin:0 0 22px;">
         <a href="${signUpUrl}" style="display:inline-block;background:#0A4FE8;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 22px;border-radius:12px;">Create your account</a>
       </p>`
    : `<p style="margin:0 0 22px;">
         <a href="${dashboardUrl}" style="display:inline-block;background:#0A4FE8;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 22px;border-radius:12px;">Manage your key</a>
       </p>`;

  const html = brandedEmailHtml(
    `
    <h1 style="margin:0 0 14px;font-size:22px;line-height:1.3;color:#0D1B39;">Your API key is ready</h1>
    <p style="margin:0 0 14px;font-size:15px;line-height:1.7;color:#4B5563;">
      Hello ${escapeHtml(input.applicantName || "there")}, your request${input.companyName ? ` for ${escapeHtml(input.companyName)}` : ""}
      has been approved for <strong style="color:#0D1B39;">${escapeHtml(tools)}</strong> on the
      <strong style="color:#0D1B39;">${escapeHtml(tier?.name || input.tier)}</strong> plan,
      at ${input.rateLimitPerMinute} requests a minute.
    </p>

    <p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#9CA3AF;">Your secret key</p>
    <div style="margin:0 0 10px;padding:14px 16px;background:#F4F7FC;border:1px solid #E3E8F4;border-radius:12px;">
      <code style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;word-break:break-all;color:#0D1B39;">${escapeHtml(input.secret)}</code>
    </div>
    <p style="margin:0 0 22px;font-size:13px;line-height:1.7;color:#B45309;">
      This is the only time we can show it. We store a hash of it, not the key itself, so nobody here can read it
      back to you. Keep it somewhere safe and never put it in client-side code or a public repository.
    </p>

    ${accountBlock}

    <p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#9CA3AF;">Using it</p>
    <div style="margin:0 0 18px;padding:14px 16px;background:#0D1B39;border-radius:12px;">
      <code style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:#CBD5F5;">Authorization: Bearer &lt;your key&gt;</code>
    </div>
    <p style="margin:0;font-size:14px;line-height:1.7;color:#4B5563;">
      If this key is ever exposed, rotate it from your dashboard and the old one stops working at once.
      Reply to this email if anything is unclear.
    </p>
    `,
    {
      eyebrow: "Developer API",
      preheader: `Your CDS Space API key for ${tools}. Shown once.`,
    },
  );

  const text = [
    `Your API key is ready.`,
    ``,
    `Approved for ${tools} on the ${tier?.name || input.tier} plan, ${input.rateLimitPerMinute} requests a minute.`,
    ``,
    `Secret key: ${input.secret}`,
    ``,
    `This is the only time we can show it. We store only a hash, so it cannot be read back to you.`,
    ``,
    input.needsAccount
      ? `Create a CDS Space account with ${input.to} to manage it: ${signUpUrl}`
      : `Manage it here: ${dashboardUrl}`,
    ``,
    `Use it as: Authorization: Bearer <your key>`,
  ].join("\n");

  await sendEmail({
    to: input.to,
    subject: "Your CDS Space API key",
    html,
    text,
  });
}

function escapeHtml(value: string) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
