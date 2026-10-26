import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Our work - CDS Space",
  description: "Brand identities, websites and print we have made for the brands we work with.",
  alternates: { canonical: "https://cdsspace.pro/work" },
  openGraph: { title: "Our work - CDS Space", description: "Brand identities, websites and print we have made for the brands we work with.", url: "https://cdsspace.pro/work", siteName: "CDS Space", type: "website" },
  twitter: { card: "summary_large_image", title: "Our work - CDS Space", description: "Brand identities, websites and print we have made for the brands we work with." },
};

import { WorkPageClient } from "@/components/marketing/WorkPageClient";
import type { Work } from "@/components/marketing/WorkGallery";
import { glashQuery } from "@/lib/glashdb/postgres";

export const dynamic = "force-dynamic";

/**
 * The public work, featured first.
 *
 * Featured works are chosen and ordered in the admin, and that order is what a
 * visitor should meet at the top of the page: the studio's best case first,
 * then everything else by how recent it is. The two were unrelated before, so
 * a newly uploaded piece outranked work picked to lead.
 *
 * Featuring is recorded against the work's title in `brands`, which is how the
 * admin list stores it, so the join is on title.
 */
async function loadPublicWorks() {
  try {
    const works = await glashQuery<Work>(
      `select w.id, w.title, w.category, w.cover_image, w.created_at
         from public.works w
         left join public.brands b
                on b.selected = true and b.name = w.title
        order by (b.name is null), b."order" nulls last, w.created_at desc
        limit 200`,
    );
    return { works, loadError: false };
  } catch {
    return { works: [] as Work[], loadError: true };
  }
}

export default async function WorkPage() {
  const { works, loadError } = await loadPublicWorks();
  return <WorkPageClient initialWorks={works} loadError={loadError} />;
}
