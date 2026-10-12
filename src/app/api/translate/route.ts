import { NextResponse } from "next/server";
import { translateTexts } from "@/lib/translate-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Body: { q | texts: string[], target | targetLocale: string, source? }
 * Returns: { translations: string[] } aligned to the input order.
 *
 * The engine itself lives in translate-server so documents produced on the
 * server (a proposal, its PDF) and the on-page translator share one shared
 * memory: a phrase translated for either is reused by the other.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const source = String(body?.source || "en");
  const target = String(body?.target || body?.targetLocale || "");
  const input: string[] = Array.isArray(body?.q) ? body.q : Array.isArray(body?.texts) ? body.texts : [];
  const texts = input.map((value: unknown) => String(value));

  if (!target || target === source || texts.length === 0) {
    return NextResponse.json({ translations: texts });
  }
  return NextResponse.json({ translations: await translateTexts(texts, target, source) });
}
