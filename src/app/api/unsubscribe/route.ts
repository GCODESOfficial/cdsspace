import { NextRequest, NextResponse } from "next/server";

import { normalizeEmail, recordResubscribe, recordUnsubscribe, verifyUnsubscribeToken } from "@/lib/email-unsubscribe";

/**
 * Ending marketing email, from the message itself.
 *
 * Public on purpose: someone we approached has no account here, and requiring
 * one to stop hearing from us would be the same as not offering it. The link
 * carries a signature of their own address, so it authorises nothing except
 * removing that address.
 *
 * A GET does not unsubscribe. Inboxes and security scanners fetch every link
 * in a message before a person sees it, and a GET that acted would unsubscribe
 * people who never clicked. So a GET shows a page with a button, and the POST
 * behind it does the work. The exception is the one-click header (RFC 8058),
 * which is a POST the inbox makes only when the reader presses its own
 * unsubscribe button.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Anything placed into the page.
 *
 * The address is echoed back so the reader can see which one they are ending,
 * and it arrives in a query string. It has to survive a signature check first,
 * which no outsider can forge, but a page that would break if that check were
 * ever loosened is a page waiting to break: escaping it costs nothing.
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function page(title: string, body: string, form?: { email: string; token: string; action: "unsubscribe" | "resubscribe"; label: string }) {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
<style>
  :root { color-scheme: light dark; --ink:#0D1B39; --muted:#5C6C8B; --paper:#f4f6fb; --card:#ffffff; --brand:#0A4FE8; }
  @media (prefers-color-scheme: dark) { :root { --ink:#eef2ff; --muted:#9fb0d6; --paper:#0b1020; --card:#131a2e; } }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:var(--paper);
         font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif; color:var(--ink); padding:16px; }
  .card { background:var(--card); border-radius:16px; padding:32px; max-width:480px; width:100%;
          box-shadow:0 10px 40px rgba(13,27,57,.08); }
  h1 { font-size:20px; margin:0 0 10px; font-weight:600; }
  p { color:var(--muted); line-height:1.6; margin:0 0 18px; font-size:15px; }
  button { background:var(--brand); color:#fff; border:0; border-radius:10px; padding:12px 20px;
           font-size:15px; font-weight:600; cursor:pointer; }
  .link { background:none; color:var(--brand); padding:0; font-weight:500; text-decoration:underline; }
</style></head>
<body><div class="card"><h1>${title}</h1><p>${body}</p>${form ? `<form method="post">
  <input type="hidden" name="email" value="${escapeHtml(form.email)}" />
  <input type="hidden" name="token" value="${escapeHtml(form.token)}" />
  <input type="hidden" name="intent" value="${form.action}" />
  <button type="submit"${form.action === "resubscribe" ? ' class="link"' : ""}>${form.label}</button>
</form>` : ""}</div></body></html>`;
  return new NextResponse(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
}

export async function GET(req: NextRequest) {
  const email = normalizeEmail(req.nextUrl.searchParams.get("email"));
  const token = req.nextUrl.searchParams.get("token") || "";
  if (!email || !verifyUnsubscribeToken(email, token)) {
    return page("This link is not valid", "It may have been altered in transit. Write to support@cdsspace.pro and we will take care of it.");
  }
  return page(
    "Unsubscribe",
    `Press the button and we will stop sending marketing email to <strong>${escapeHtml(email)}</strong>.`,
    { email, token, action: "unsubscribe", label: "Unsubscribe me" },
  );
}

export async function POST(req: NextRequest) {
  // The inbox's own one-click button posts the RFC 8058 body with the address
  // in the query string; our page posts a form.
  const url = req.nextUrl.searchParams;
  let email = normalizeEmail(url.get("email"));
  let token = url.get("token") || "";
  let intent = "unsubscribe";

  const contentType = req.headers.get("content-type") || "";
  if (contentType.includes("form")) {
    const form = await req.formData().catch(() => null);
    if (form) {
      email = normalizeEmail(form.get("email")) || email;
      token = String(form.get("token") || "") || token;
      const asked = String(form.get("intent") || "");
      if (asked === "resubscribe") intent = "resubscribe";
    }
  }

  if (!email || !verifyUnsubscribeToken(email, token)) {
    return page("This link is not valid", "It may have been altered in transit. Write to support@cdsspace.pro and we will take care of it.");
  }

  try {
    if (intent === "resubscribe") {
      await recordResubscribe(email);
      return page("You are back on the list", `We may write to <strong>${escapeHtml(email)}</strong> again.`);
    }
    await recordUnsubscribe({ email, source: "email-link" });
  } catch {
    return page("That did not save", "Something went wrong at our end. Write to support@cdsspace.pro and we will do it by hand.");
  }

  return page(
    "Done",
    `We will not send marketing email to <strong>${escapeHtml(email)}</strong> again. Messages about work already underway, such as an invoice or a delivery, are not affected.`,
    { email, token, action: "resubscribe", label: "Actually, put me back on the list" },
  );
}
