"use client";

/**
 * Everything known about the company a proposal is addressed to.
 *
 * The proposals list shows a brand name and an address, and both can be wrong
 * in a way that is invisible there. A company matched to somebody else's
 * website still shows a plausible name beside a plausible address: Franklin
 * BSP Realty Trust sat in that list pointing at franklin.edu, a university,
 * and nothing on the row said so.
 *
 * So this opens before the proposal rather than inside it, and leads with the
 * two things that give a mismatch away: where their website is and where the
 * address is. The checks a person would do by eye are done for them and shown
 * at the top, as reasons to look twice rather than as verdicts, because a
 * company can legitimately take mail at another domain.
 */

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle, Building2, ExternalLink, Globe, Loader2, Mail, Phone, Users, X,
} from "lucide-react";

type Details = {
  proposal: { brand_name: string; target_url: string | null; social_url: string | null; recipient_email: string | null };
  company: Record<string, unknown> | null;
  prospect: Record<string, unknown> | null;
  contacts: Array<{ full_name: string; job_title: string | null; email: string | null; seniority: string | null; source_url: string | null }>;
  warnings: string[];
  site_host: string;
  mail_host: string;
};

function list(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((entry) => (typeof entry === "string" ? entry : (entry as { label?: string; text?: string })?.label || (entry as { text?: string })?.text || ""))
      .filter(Boolean);
  }
  return [];
}

function socials(value: unknown): Array<{ platform: string; url: string }> {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => ({
      platform: String((entry as { platform?: string })?.platform || "link"),
      url: String((entry as { url?: string })?.url || ""),
    }))
    .filter((entry) => entry.url);
}

function emails(value: unknown): Array<{ email: string; source_url?: string }> {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => ({
      email: String((entry as { email?: string })?.email || ""),
      source_url: String((entry as { source_url?: string })?.source_url || ""),
    }))
    .filter((entry) => entry.email);
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 p-4">
      <h3 className="mb-2.5 text-xs font-semibold text-slate-600">{title}</h3>
      {children}
    </section>
  );
}

function Line({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    // Label above the value on a phone, side by side from the small
    // breakpoint up. A 160px label against a zero-basis value column left the
    // value about 158px of a 390px screen, which is too little for a website
    // or an email address.
    <div className="flex flex-col gap-0.5 py-1 text-sm sm:flex-row sm:flex-wrap sm:gap-2">
      <span className="text-xs text-slate-500 sm:w-40 sm:shrink-0">{label}</span>
      <span className="min-w-0 text-[#07133B] sm:flex-1">{value || <span className="text-slate-400">Not recorded</span>}</span>
    </div>
  );
}

export function CompanyDetailsModal({ proposalId, onClose }: { proposalId: string; onClose: () => void }) {
  const [data, setData] = useState<Details | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/admin/deals/proposal-company?id=${proposalId}`, { cache: "no-store" });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "These details could not be loaded.");
      setData(json);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "These details could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [proposalId]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const company = data?.company || null;
  const prospect = data?.prospect || null;
  const website = String(company?.website || data?.proposal.target_url || "");
  const socialLinks = socials(company?.socials);
  const singleSocial = String(data?.proposal.social_url || prospect?.social_url || "");

  return (
    <div
      className="layer-modal-top fixed inset-0 flex items-end justify-center bg-[#07133B]/60 p-3 backdrop-blur-sm sm:items-center sm:p-6"
      onMouseDown={(event) => { if (event.currentTarget === event.target) onClose(); }}
    >
      <div role="dialog" aria-modal="true" aria-label="Company details" className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-[24px] border border-slate-200 bg-white shadow-[0_28px_80px_rgba(7,19,59,0.28)]">
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 p-5">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[#0A4FE8]">What we know</p>
            <h2 className="mt-0.5 truncate text-xl font-bold text-[#07133B]">{data?.proposal.brand_name || "Company"}</h2>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          {loading ? (
            <div className="grid place-items-center py-16"><Loader2 className="h-6 w-6 animate-spin text-[#0A4FE8]" /></div>
          ) : error ? (
            <p className="text-sm text-rose-600">{error}</p>
          ) : !data ? null : (
            <>
              {data.warnings.length > 0 && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-4">
                  <p className="flex items-center gap-2 text-sm font-semibold text-amber-900">
                    <AlertTriangle className="h-4 w-4" /> Worth checking before you send
                  </p>
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-amber-900">
                    {data.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                  </ul>
                </div>
              )}

              <Block title="Where to find them">
                <Line
                  label="Website"
                  value={website ? (
                    <a href={website.startsWith("http") ? website : `https://${website}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 break-all text-[#0A4FE8]">
                      {website} <ExternalLink className="h-3 w-3 shrink-0" />
                    </a>
                  ) : null}
                />
                <Line label="Proposal goes to" value={data.proposal.recipient_email} />
                <Line label="Other addresses found" value={emails(company?.emails).map((entry) => entry.email).join(", ")} />
                <Line label="Phone" value={(list(company?.phones)[0]) || String(prospect?.phone || "")} />
                <Line
                  label="Social accounts"
                  value={socialLinks.length || singleSocial ? (
                    <span className="flex flex-wrap gap-2">
                      {(socialLinks.length ? socialLinks : [{ platform: "profile", url: singleSocial }]).map((entry) => (
                        <a key={entry.url} href={entry.url} target="_blank" rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-0.5 text-xs capitalize text-[#0A4FE8]">
                          {entry.platform} <ExternalLink className="h-3 w-3" />
                        </a>
                      ))}
                    </span>
                  ) : null}
                />
                <Line label="Where the website came from" value={String(company?.source_url || "")} />
              </Block>

              <Block title="The company">
                <Line label="Registered name" value={String(company?.legal_name || company?.company_name || "")} />
                <Line label="Industry" value={String(company?.industry || "")} />
                <Line label="Where" value={[company?.city, company?.country].filter(Boolean).join(", ")} />
                <Line label="Size" value={String(company?.employee_range || "")} />
                <Line label="Founded" value={String(company?.founded_year || "")} />
                <Line label="Still trading" value={String(company?.activity_status || "")} />
                <Line label="Register" value={[company?.registry_status, company?.registry_source].filter(Boolean).join(" · ")} />
              </Block>

              {(company?.brief || prospect?.research_brief) && (
                <Block title="What the research found">
                  <p className="whitespace-pre-wrap text-sm leading-6 text-slate-700">
                    {String(company?.brief || prospect?.research_brief || "")}
                  </p>
                </Block>
              )}

              {list(company?.website_findings).length > 0 && (
                <Block title={`Their website${company?.website_score ? ` (scored ${company.website_score})` : ""}`}>
                  <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
                    {list(company?.website_findings).map((finding) => <li key={finding}>{finding}</li>)}
                  </ul>
                  {company?.website_stack_platform ? (
                    <p className="mt-2 text-xs text-slate-500">Built on {String(company.website_stack_platform)}</p>
                  ) : null}
                </Block>
              )}

              {list(company?.pain_points).length > 0 && (
                <Block title="What is getting in their way">
                  <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
                    {list(company?.pain_points).map((point) => <li key={point}>{point}</li>)}
                  </ul>
                </Block>
              )}

              {list(company?.how_we_help).length > 0 && (
                <Block title="How we would help">
                  <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
                    {list(company?.how_we_help).map((point) => <li key={point}>{point}</li>)}
                  </ul>
                </Block>
              )}

              {data.contacts.length > 0 && (
                <Block title="People found">
                  <ul className="space-y-2">
                    {data.contacts.map((contact, index) => (
                      <li key={`${contact.full_name}-${index}`} className="text-sm">
                        <span className="font-semibold text-[#07133B]">{contact.full_name}</span>
                        {contact.job_title && <span className="text-slate-500"> · {contact.job_title}</span>}
                        {contact.email && <span className="block text-xs text-slate-500">{contact.email}</span>}
                      </li>
                    ))}
                  </ul>
                </Block>
              )}

              <div className="grid gap-3 sm:grid-cols-3">
                {[
                  { icon: Building2, label: "Deal score", value: company?.deal_score },
                  { icon: Globe, label: "Website score", value: company?.website_score },
                  { icon: Users, label: "Design score", value: company?.design_score },
                ].map((card) => (
                  <div key={card.label} className="rounded-xl border border-slate-200 p-3">
                    <p className="flex items-center gap-1.5 text-[11px] text-slate-500"><card.icon className="h-3.5 w-3.5" /> {card.label}</p>
                    <p className="mt-1 text-lg font-semibold text-[#07133B]">{card.value ? String(card.value) : "-"}</p>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 p-4">
          <p className="text-xs text-slate-500">
            {data?.site_host && data?.mail_host
              ? `Website ${data.site_host} · address at ${data.mail_host}`
              : "Check the website is really theirs before sending."}
          </p>
          <div className="flex gap-2">
            {website && (
              <a href={website.startsWith("http") ? website : `https://${website}`} target="_blank" rel="noopener noreferrer"
                className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-200 px-3 text-sm font-semibold text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8]">
                <Globe className="h-4 w-4" /> Open their site
              </a>
            )}
            {data?.proposal.recipient_email && (
              <span className="inline-flex h-10 items-center gap-2 rounded-xl bg-slate-50 px-3 text-sm text-slate-600">
                <Mail className="h-4 w-4" /> {data.proposal.recipient_email}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
