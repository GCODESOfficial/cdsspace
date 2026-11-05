import { NextResponse } from "next/server";
import { emailFrom, createEmailTransport } from "@/lib/email-from";
import { brandedEmailHtml } from "@/lib/email-template";
import { emailAttachmentsFor } from "@/lib/email-logo";
import { publicFormGate } from "@/lib/security/public-form-gate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The brand identity brief form.
 *
 * This took an unauthenticated POST and sent a CDS Space branded email to
 * whatever address the body named, with content from the same body. That is
 * our domain, our DKIM signature and our reputation, handed to anyone who
 * found the path: a working phishing relay. It is now behind the public form
 * gate, and the confirmation only ever goes to a single, syntactically valid
 * address.
 */
/** Anything from the form that lands inside the HTML email is escaped first. */
function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (character) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[character] || character
  ));
}

export async function POST(req: Request) {
  const gate = await publicFormGate(req, { bucket: "form-brand-brief", limit: 5 });
  if (!gate.ok) return gate.response;

  const formData = await req.json();

  const transporter = createEmailTransport();

  const adminEmail = {
    from: emailFrom("CDS Form"),
    to: "contact.cdsspace@gmail.com",
    subject: `New CDS Brand Identity Brief from ${formData.addressName || "User"}`,
    text: `
A new user has submitted the Brand Identity Brief form.

Name: ${formData.addressName}
Email: ${formData.email}
Brand Name: ${formData.brandName}
What You Do: ${formData.whatYouDo}
Audience: ${formData.audience}
Logo Style: ${formData.logoStyle}
Logo Vibes: ${formData.logoVibes?.join(", ")}
Colors Like: ${formData.coloursLike}
Colors Avoid: ${formData.coloursAvoid}
Font Styles: ${formData.fontStyles?.join(", ")}
Admired Logos: ${formData.admiredLogos}
Top Competitors: ${formData.topCompetitors}
Unique Edge: ${formData.uniqueEdge}
Tagline: ${formData.tagline}
Usage Locations: ${formData.usageLocations}
Symbols/Ideas: ${formData.symbolsIdeas}
Gift Recipient Name: ${formData.giftRecipientName}
Gift Recipient Email: ${formData.giftRecipientEmail}
Delivery Options: ${formData.giftDeliveryOptions?.join(", ")}
`,
  };

  // One recipient, and only if it looks like an address. A list, a header
  // injection or a missing value sends nothing rather than something.
  const recipient = typeof formData.email === "string" ? formData.email.trim() : "";
  const recipientValid = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]{2,}$/.test(recipient);

  const userEmail = {
    from: emailFrom("CDS Space"),
    to: recipient,
    subject: "Thanks for Submitting Your Brand Identity Brief!",
    html: brandedEmailHtml(
      `
        <h2 style="margin:0 0 12px;color:#0D1B39;">Hi ${escapeHtml(formData.addressName) || "there"},</h2>
        <p>Thank you for filling out our Brand Identity Brief!</p>
        <p>Your submission has been received. Our team will review the details and begin crafting your brand's visual identity.</p>
        <p>If we need any clarification, we'll reach out to you at <strong>${escapeHtml(recipient)}</strong>.</p>
        <p style="margin-top:16px;">Warm regards,<br/><strong>CDS Space</strong></p>
      `,
      { eyebrow: "Brand Identity Brief", preheader: "We've received your brand brief." },
    ),
  };

  try {
    await transporter.sendMail({ ...adminEmail, attachments: emailAttachmentsFor((adminEmail as { html?: string }).html) });
    // The acknowledgement is a courtesy to the person who filled the form in.
    // Without a valid address there is nobody to thank, and sending anyway is
    // what turned this endpoint into a way to mail strangers.
    if (recipientValid) {
      await transporter.sendMail({ ...userEmail, attachments: emailAttachmentsFor(userEmail.html) });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Email sending failed:", error);
    return NextResponse.json({ success: false, error: "Failed to send emails" });
  }
}
