"use client";

import { Download } from "lucide-react";
import { useSelectedLanguage } from "@/lib/use-selected-language";
import { PRINTABLE_LANGUAGE_CODES, PRINTABLE_LANGUAGE_NAMES } from "@/lib/company-profile-languages";

/**
 * Keeping a copy of the profile, in the language it is being read in.
 *
 * The designed document is English, and that is what the plain Download gives.
 * When the visitor is reading in a language the document can be printed in,
 * they are also offered that copy: the same content, page for page, set in a
 * CDS-branded reading edition rather than the original artwork.
 */
export function CompanyProfileDownload({ file }: { file: string }) {
  const lang = useSelectedLanguage();
  const translated = lang !== "en" && PRINTABLE_LANGUAGE_CODES.includes(lang);
  const language = PRINTABLE_LANGUAGE_NAMES[lang] || "";

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      {translated && (
        <a
          href={`${file}?download=1&lang=${encodeURIComponent(lang)}`}
          className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[#0A4FE8] px-5 text-sm font-semibold text-white shadow-lg shadow-blue-600/30 hover:bg-[#083EC0]"
        >
          <Download className="h-4 w-4" /> Download in {language}
        </a>
      )}
      <a
        href={`${file}?download=1`}
        className={
          translated
            ? "inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-[#0A4FE8] px-4 text-sm font-semibold text-[#0A4FE8] hover:bg-blue-50"
            : "inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[#0A4FE8] px-5 text-sm font-semibold text-white shadow-lg shadow-blue-600/30 hover:bg-[#083EC0]"
        }
      >
        <Download className="h-4 w-4" /> {translated ? "English original" : "Download"}
      </a>
    </div>
  );
}
