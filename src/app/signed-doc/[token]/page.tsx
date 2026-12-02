import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Download } from "lucide-react";
import { glashMaybeOne } from "@/lib/glashdb/postgres";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Signed document",
  robots: { index: false, follow: false },
};

const TOKEN = /^[A-Za-z0-9_-]{24,120}$/;

/**
 * The shared view of a finished document.
 *
 * Whoever holds the link reads the signed PDF and can keep a copy. They are
 * shown the document and nothing around it: no workspace, no other documents,
 * and no way back into the account that sent it.
 */
export default async function SignedDocumentPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!TOKEN.test(token)) notFound();

  const row = await glashMaybeOne<{ title: string; signed_at: string | null }>(
    `select title, signed_at::text
       from public.create_sign_documents
      where share_token = $1 and share_enabled = true and deleted_at is null and signed_path is not null`,
    [token],
  ).catch(() => null);
  if (!row) notFound();

  const file = `/api/signed-doc/${encodeURIComponent(token)}`;
  const signed = row.signed_at
    ? new Date(row.signed_at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })
    : null;

  return (
    <main className="min-h-dvh bg-slate-50 p-4 sm:p-6">
      <div className="mx-auto max-w-4xl">
        <header className="flex flex-wrap items-center justify-between gap-3 rounded-[20px] border border-slate-200 bg-white p-5 shadow-sm">
          <div className="min-w-0">
            <h1 className="truncate text-lg font-bold text-[#07133B]">{row.title}</h1>
            <p className="mt-0.5 text-sm text-slate-500">{signed ? `Signed on ${signed}` : "Signed"}</p>
          </div>
          <a
            href={`${file}?download=1`}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-[#0A4FE8] px-4 text-sm font-semibold text-white hover:bg-[#083EC0]"
          >
            <Download className="h-4 w-4" /> Download
          </a>
        </header>

        <div className="mt-4 overflow-hidden rounded-[20px] border border-slate-200 bg-white shadow-sm">
          <iframe src={file} title={row.title} className="h-[78dvh] w-full" />
        </div>

        <p className="mt-4 text-center text-xs text-slate-400">
          Signed with <Link href="/create" className="font-semibold text-slate-500 hover:text-[#0A4FE8]">CREATE by CDS Space</Link>
        </p>
      </div>
    </main>
  );
}
