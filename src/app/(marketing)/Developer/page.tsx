import type { Metadata } from "next";
import { KeyRound, LockKeyhole, MessagesSquare, PenLine, PhoneCall } from "lucide-react";
import { DeveloperApiApplication } from "@/components/marketing/DeveloperApiApplication";
import { DEVELOPER_PRODUCTS } from "@/lib/developer-api";

export const metadata: Metadata = {
  title: "Developer API | CDS Space",
  description: "Build on the CDS Space tools. Apply for API access to cMeet, Chat and Create Studio.",
  alternates: { canonical: "https://cdsspace.pro/Developer" },
  openGraph: { title: "Build on the CDS Space tools", description: "cMeet calls, Chat and Create Studio through one reviewed API key, scoped to what you need.", url: "https://cdsspace.pro/Developer", siteName: "CDS Space", type: "website" },
  twitter: { card: "summary_large_image", title: "Build on the CDS Space tools", description: "cMeet calls, Chat and Create Studio through one reviewed API key, scoped to what you need." },
};

const PRODUCT_ICON = { cmeet: PhoneCall, chat: MessagesSquare, create: PenLine } as const;

export default function DeveloperPage() {
  return (
    <main className="relative min-h-screen bg-[#F4F7FC] px-4 pb-24 pt-36 sm:pt-40 md:pt-48">
      {/* The guide rails the home page uses. The navbar is fixed, so main
          starts at the top of the viewport and the rule can be measured from
          there: it lands on the navbar's lower edge at every breakpoint. The
          frame is dashed alongside the navbar and solid below it. */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <div className="absolute inset-x-0 top-[90px] border-t border-brand-stroke-ii sm:top-[98px] md:top-[112px] 2xl:top-[118px]" />
        <div className="absolute inset-y-0 left-1/2 hidden w-full max-w-[920px] -translate-x-1/2 md:block xl:max-w-[1080px] 2xl:max-w-[1140px]">
          <div className="absolute left-0 top-0 h-[112px] border-l border-dashed border-brand-stroke-ii 2xl:h-[118px]" />
          <div className="absolute right-0 top-0 h-[112px] border-r border-dashed border-brand-stroke-ii 2xl:h-[118px]" />
          <div className="absolute bottom-0 left-0 top-[112px] border-l border-brand-stroke-ii 2xl:top-[118px]" />
          <div className="absolute bottom-0 right-0 top-[112px] border-r border-brand-stroke-ii 2xl:top-[118px]" />
        </div>
      </div>

      <section className="relative mx-auto max-w-5xl text-center">
        <h1 className="mx-auto max-w-3xl text-4xl font-semibold tracking-tight text-[#07133B] sm:text-6xl">
          Build on the CDS Space tools
        </h1>
        <p className="mx-auto mt-5 max-w-2xl text-base leading-7 text-slate-600">
          Calls, conversations and branded artwork, through one reviewed API key. Tell us what you are building and
          we will issue a key scoped to the tools you need.
        </p>
        <div className="mt-8 flex justify-center">
          <a href="#apply" className="inline-flex h-12 items-center rounded-xl bg-[#0A4FE8] px-6 text-sm font-semibold text-white transition hover:bg-[#083FC0]">
            Request API access
          </a>
        </div>
      </section>

      {/* One bento: the three tools across the top, the two promises beneath.
          Sized so the eye lands on what is on offer before how it is governed. */}
      <section className="relative mx-auto my-16 max-w-5xl">
        <div className="grid gap-3 sm:grid-cols-3">
          {DEVELOPER_PRODUCTS.map((product) => {
            const Icon = PRODUCT_ICON[product.key];
            return (
              <article
                key={product.key}
                className="group relative overflow-hidden rounded-[22px] border border-slate-200/80 bg-white p-6 transition duration-300 hover:-translate-y-0.5 hover:border-[#0A4FE8]/30 hover:shadow-[0_18px_40px_-20px_rgba(10,79,232,0.35)]"
              >
                <span aria-hidden className="pointer-events-none absolute -right-10 -top-10 h-28 w-28 rounded-full bg-[#0A4FE8]/[0.06] blur-2xl transition duration-300 group-hover:bg-[#0A4FE8]/[0.12]" />
                <span className="relative grid h-11 w-11 place-items-center rounded-2xl bg-[#0A4FE8]/[0.07] text-[#0A4FE8]">
                  <Icon className="h-[18px] w-[18px]" />
                </span>
                <h2 className="relative mt-5 text-[15px] font-semibold tracking-tight text-[#07133B]">{product.name}</h2>
                <p className="relative mt-2 text-[13px] leading-6 text-slate-500">{product.tagline}</p>
              </article>
            );
          })}
        </div>

        <div className="mt-3 grid gap-3 sm:grid-cols-5">
          <article className="relative overflow-hidden rounded-[22px] border border-slate-200/80 bg-white p-6 sm:col-span-3 sm:p-8">
            <span className="grid h-11 w-11 place-items-center rounded-2xl bg-[#0A4FE8]/[0.07] text-[#0A4FE8]">
              <KeyRound className="h-[18px] w-[18px]" />
            </span>
            <h2 className="mt-5 text-[15px] font-semibold tracking-tight text-[#07133B]">Scoped keys</h2>
            <p className="mt-2 max-w-md text-[13px] leading-6 text-slate-500">
              A key opens only the tools it was granted. Ask for one or for all three, and change your mind later
              without replacing credentials you have already deployed.
            </p>
          </article>

          <article className="relative overflow-hidden rounded-[22px] bg-[#0A4FE8] p-6 text-white shadow-[0_18px_40px_-22px_rgba(10,79,232,0.6)] sm:col-span-2 sm:p-8">
            <span aria-hidden className="pointer-events-none absolute -right-12 -bottom-12 h-40 w-40 rounded-full bg-white/10 blur-2xl" />
            <span className="relative grid h-11 w-11 place-items-center rounded-2xl bg-white/15 text-white">
              <LockKeyhole className="h-[18px] w-[18px]" />
            </span>
            <h2 className="relative mt-5 text-[15px] font-semibold tracking-tight">Shown once, stored hashed</h2>
            <p className="relative mt-2 text-[13px] leading-6 text-blue-50/90">
              We keep only a hash of your secret, so nobody here can read your key back. Revoked the moment you ask.
            </p>
          </article>
        </div>
      </section>

      <DeveloperApiApplication />
    </main>
  );
}
