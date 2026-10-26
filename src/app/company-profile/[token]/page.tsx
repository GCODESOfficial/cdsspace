import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Download } from "lucide-react";
import { CompanyProfileReader } from "@/components/deals/CompanyProfileReader";
import { sharedCompanyProfile } from "@/lib/deal-company-profile";
import { publicSiteOrigin } from "@/lib/public-site";

export const dynamic = "force-dynamic";

const TITLE = "CDS Space company profile";
const DESCRIPTION = "Who we are, what we do, and the work behind it. The CDS Space company profile, in full.";
/** The designed preview card. Bump v when the file changes, so chat apps fetch it again. */
const PREVIEW_IMAGE = { path: "/cp_metadata.png?v=1", width: 1200, height: 600 };

/**
 * What this link looks like when it is pasted somewhere.
 *
 * Shared in a chat, an email or a post, the link used to carry the site's
 * generic image and description, so a document about this company announced
 * itself as the website. It now previews with its own cover.
 *
 * Only the preview is public. The page itself stays out of search, because
 * the token is the only thing keeping the profile private.
 */
export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params;
  const profile = await sharedCompanyProfile(token);
  if (!profile) return { title: TITLE, robots: { index: false, follow: false } };

  const origin = publicSiteOrigin();
  const url = `${origin}/company-profile/${encodeURIComponent(token)}`;
  // The designed "Company Profile" card, the same for every share link.
  const image = `${origin}${PREVIEW_IMAGE.path}`;

  return {
    title: TITLE,
    description: DESCRIPTION,
    alternates: { canonical: url },
    robots: { index: false, follow: false },
    openGraph: {
      title: TITLE,
      description: DESCRIPTION,
      url,
      siteName: "CDS Space",
      type: "article",
      images: [{ url: image, width: PREVIEW_IMAGE.width, height: PREVIEW_IMAGE.height, alt: TITLE, type: "image/png" }],
    },
    twitter: {
      card: "summary_large_image",
      title: TITLE,
      description: DESCRIPTION,
      images: [image],
    },
  };
}

/**
 * The company profile as a prospect sees it: the document, and a way to keep
 * a copy. Nothing around it, and no way back into the account that shared it.
 */
export default async function SharedCompanyProfilePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const profile = await sharedCompanyProfile(token);
  if (!profile) notFound();

  const file = `/api/company-profile/${encodeURIComponent(token)}`;

  return (
    <main className="min-h-screen bg-[#F5F8FF] px-4 py-10">
      <div className="mx-auto mb-6 flex max-w-[820px] flex-col gap-3 rounded-[16px] border border-blue-100 bg-white p-5 shadow-[0_12px_34px_rgba(15,40,90,0.07)] sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="truncate text-lg font-bold text-[#07133B]">CDS Space company profile</h1>
          <p className="mt-0.5 text-sm text-slate-500">Who we are, what we do, and the work behind it.</p>
        </div>
        {/* A download endpoint, not a page: a Link would route to it client
            side and hand back JSON instead of a file. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a
          href={`${file}?download=1`}
          className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-[#0A4FE8] px-5 text-sm font-semibold text-white shadow-lg shadow-blue-600/30 hover:bg-[#083EC0]"
        >
          <Download className="h-4 w-4" /> Download
        </a>
      </div>

      {/* The pages themselves, on the same pale ground an invoice uses, rather
          than the browser's own PDF viewer in a dark frame. */}
      <CompanyProfileReader
        fileUrl={file}
        pageCount={profile.page_count}
        pageBaseUrl={`/api/company-profile/${encodeURIComponent(token)}/page`}
      />

      <p className="mt-8 text-center text-xs text-slate-400">
        <Link href="https://cdsspace.pro" className="font-semibold text-slate-500 hover:text-[#0A4FE8]">CDS Space</Link>
      </p>
    </main>
  );
}
