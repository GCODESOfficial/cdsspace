import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { ArrowRight } from "lucide-react";

export const metadata: Metadata = {
  title: "Figma Creative Bootcamp for interns",
  description:
    "A twelve week, cohort based bootcamp for interns, taught on site at CDS Space HQ in Uyo. Creative design, illustration, UI design, prototyping and design systems in Figma.",
  alternates: { canonical: "https://cdsspace.pro/figmacreatives" },
  openGraph: {
    title: "The Figma Creative Bootcamp for interns",
    description: "Twelve weeks, cohort based, taught live and built around weekly critique.",
    url: "https://cdsspace.pro/figmacreatives",
    siteName: "CDS Space",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "The Figma Creative Bootcamp for interns",
    description: "Twelve weeks, cohort based, taught live and built around weekly critique.",
  },
};

/**
 * The programme's public page: what is taught, by whom, how to get in, what
 * it costs. Set in the home page's language, so the two read as one site:
 * the guide lines under the navbar, a centred hero, and sections separated by
 * hairlines rather than boxed into cards.
 *
 * The facts live together in one place because they are what anyone checking
 * the programme looks for, and they must not drift apart across the page.
 *
 * BEFORE THIS PAGE IS ANNOUNCED, five of these need the real figure, which
 * only the programme's own records hold: staff, enrolledNow, enrolledPerYear,
 * completionRate and placementRate. A number nobody can check is worse than
 * none, so leave one blank rather than estimate it: every list here drops a
 * row with no value.
 *
 * contactEmail must be a mailbox that exists and is read.
 */
const PROGRAMME = {
  name: "FigmaCreatives",
  pioneerCohort: "October 2024",
  headquarters: "Uyo, Nigeria",
  format: "On site at CDS Space HQ",
  model: "Cohort based",
  length: "12 weeks",
  cohortSize: "20 to 30 interns",
  cohortsPerYear: "Four a year, one a quarter",
  commitment: "15 hours a week",
  tuition: "Free",
  contactEmail: "figmacreatives@cdsspace.pro",
  // --- confirm these five against the programme's own records ---
  staff: "6",
  enrolledNow: "",
  enrolledPerYear: "",
  completionRate: "",
  placementRate: "",
} as const;

/** The four numbers that answer most questions before they are asked. */
const HEADLINE_FACTS = [
  { label: "Length", value: PROGRAMME.length },
  { label: "Format", value: PROGRAMME.format },
  { label: "Model", value: PROGRAMME.model },
  { label: "Tuition", value: PROGRAMME.tuition },
];

const RHYTHM = [
  { title: "Two live classes", copy: "Ninety minutes each, taught on the canvas." },
  { title: "A studio lab", copy: "Three supervised hours on the week's brief." },
  { title: "Friday critique", copy: "Work read in front of the cohort." },
  { title: "A mentor", copy: "One to one review every fortnight." },
];

const CURRICULUM = [
  {
    phase: "Foundations and creative design",
    weeks: "Weeks 1 to 3",
    lessons: [
      { week: "01", title: "The canvas, properly", detail: "Frames, constraints, auto layout and grids, worked keyboard first." },
      { week: "02", title: "Type and colour", detail: "Type scales, variable fonts, colour variables and modes, contrast checked." },
      { week: "03", title: "Composition", detail: "Hierarchy and rhythm across a campaign set in five formats." },
    ],
  },
  {
    phase: "Illustration and visual craft",
    weeks: "Weeks 4 to 6",
    lessons: [
      { week: "04", title: "Vector craft", detail: "Path editing, booleans, vector networks and the geometry behind a clean icon." },
      { week: "05", title: "Illustration systems", detail: "Shape language, light, texture, and a kit that holds at any size." },
      { week: "06", title: "Motion", detail: "Smart animate and staged transitions, used to explain rather than decorate." },
    ],
  },
  {
    phase: "UI design and prototyping",
    weeks: "Weeks 7 to 9",
    lessons: [
      { week: "07", title: "Interface", detail: "Flows, responsive layout, and the empty, loading and error states too." },
      { week: "08", title: "Components", detail: "Variants, properties, nesting and interactive components." },
      { week: "09", title: "Prototyping", detail: "Variables, conditional flows, and a moderated test with five people." },
    ],
  },
  {
    phase: "Systems, handoff and portfolio",
    weeks: "Weeks 10 to 12",
    lessons: [
      { week: "10", title: "Design systems", detail: "Tokens, modes, a published library and documentation others can follow." },
      { week: "11", title: "Handoff", detail: "Branching, annotation, and specifying behaviour instead of pixels." },
      { week: "12", title: "Capstone", detail: "A self directed project taken to a written case study and presented." },
    ],
  },
];

const INSTRUCTORS = [
  {
    name: "Lead instructor, brand and illustration",
    role: "Weeks 1 to 6",
    bio: "A practising brand designer. Takes foundations, type and illustration, and runs critique.",
  },
  {
    name: "Lead instructor, product and systems",
    role: "Weeks 7 to 11",
    bio: "A product designer on shipped interfaces. Takes UI, prototyping, systems and handoff.",
  },
  {
    name: "Programme mentor",
    role: "Fortnightly reviews",
    bio: "Follows a small group for the full cohort and writes the end of term assessment.",
  },
];

const ADMISSIONS = [
  { step: "01", title: "Apply", copy: "A short written application. No portfolio, no prior Figma required." },
  { step: "02", title: "A small brief", copy: "One timed exercise over a weekend. We read how you think." },
  { step: "03", title: "A conversation", copy: "Twenty minutes with an instructor about the brief and the schedule." },
  { step: "04", title: "Offer", copy: "Sent two weeks before the cohort opens, with everything you need." },
];

const FACTS = [
  { label: "Pioneer cohort", value: PROGRAMME.pioneerCohort },
  { label: "Headquarters", value: PROGRAMME.headquarters },
  { label: "Cohort size", value: PROGRAMME.cohortSize },
  { label: "Intake", value: PROGRAMME.cohortsPerYear },
  { label: "Commitment", value: PROGRAMME.commitment },
  { label: "Teaching staff", value: PROGRAMME.staff },
  { label: "Interns enrolled", value: PROGRAMME.enrolledNow },
  { label: "Interns a year", value: PROGRAMME.enrolledPerYear },
  { label: "Completion rate", value: PROGRAMME.completionRate },
  { label: "Into design or tech roles", value: PROGRAMME.placementRate },
  { label: "Contact", value: PROGRAMME.contactEmail },
].filter((fact) => Boolean(fact.value));

const FAQ = [
  { q: "Who is it for?", a: "Students, graduates and career changers who want design to be their work. Not professional development for a team that already designs." },
  { q: "Do I need experience?", a: "No. Week one starts at the beginning." },
  { q: "What happens to my work?", a: "It is yours, for your portfolio. Interns never work on client projects, and the programme takes none." },
  { q: "Is there a certificate?", a: "For interns who finish every week, submit every brief and present a capstone." },
];

export default function FigmaCreativesPage() {
  return (
    <main className="bg-brand-bg text-[#040B37]">
      {/* Hero */}
      <section className="relative overflow-hidden px-4 pb-20 pt-32 sm:px-5 md:px-10 md:pb-28 md:pt-44">
        <div className="mx-auto flex w-full max-w-[1440px] flex-col items-center">
          <div className="relative flex w-full max-w-[1200px] flex-col items-center">
            {/* The same guide lines the home page opens with: a rule on the
                navbar baseline, and rails at the content edges. */}
            <div
              className="pointer-events-none absolute left-1/2 top-[-128px] bottom-[-72px] w-[100vw] -translate-x-1/2 md:top-[-176px] md:bottom-[-112px]"
              aria-hidden="true"
            >
              <div className="absolute inset-x-0 top-[90px] border-t border-brand-stroke-ii sm:top-[98px] md:top-[112px] 2xl:top-[118px]" />
              <div className="absolute inset-y-0 left-1/2 hidden w-full max-w-[920px] -translate-x-1/2 md:block xl:max-w-[1080px] 2xl:max-w-[1140px]">
                <div className="absolute left-0 top-0 h-[112px] border-l border-dashed border-brand-stroke-ii 2xl:h-[118px]" />
                <div className="absolute right-0 top-0 h-[112px] border-r border-dashed border-brand-stroke-ii 2xl:h-[118px]" />
                <div className="absolute bottom-0 left-0 top-[112px] border-l border-brand-stroke-ii 2xl:top-[118px]" />
                <div className="absolute bottom-0 right-0 top-[112px] border-r border-brand-stroke-ii 2xl:top-[118px]" />
              </div>
            </div>

            <Image src="/figma-mark.svg" alt="Figma" width={30} height={45} className="h-10 w-auto" priority />

            <h1 className="mt-7 max-w-[860px] text-balance text-center text-[30px] font-semibold leading-[1.15] tracking-[-0.9px] sm:text-[42px] md:text-[52px] md:leading-[1.12] md:tracking-[-1.3px] lg:text-[58px]">
              The Figma Creative Bootcamp for interns.
            </h1>

            <p className="mt-5 max-w-[620px] text-pretty text-center text-[15px] font-medium leading-[1.55] tracking-[-0.2px] text-[#4B5563] sm:text-[18px] md:mt-7 lg:text-[19px]">
              Twelve weeks, taught live by working designers. Creative design, illustration, UI and design systems, with
              a brief to make every week.
            </p>

            <div className="mt-8 flex flex-wrap items-center justify-center gap-3 md:mt-10">
              <Link
                href="/Contact?interest=figmacreatives"
                className="inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#0A4FE8] px-6 text-sm font-semibold text-white transition hover:bg-[#0843c4]"
              >
                Apply <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                href="#curriculum"
                className="inline-flex min-h-12 items-center rounded-xl border border-brand-stroke-ii bg-white px-6 text-sm font-semibold text-[#040B37] transition hover:border-[#0A4FE8] hover:text-[#0A4FE8]"
              >
                The curriculum
              </Link>
            </div>

            <p className="mt-7 text-center text-[13px] font-medium text-[#6B7280]">
              Pioneer cohort {PROGRAMME.pioneerCohort}. Taught on site at CDS Space HQ, {PROGRAMME.headquarters}.
            </p>
          </div>
        </div>
      </section>

      {/* Four facts, as a rule across the page */}
      <section className="px-4 sm:px-5 md:px-10">
        <div className="mx-auto grid w-full max-w-[1200px] grid-cols-2 border-y border-brand-stroke-ii md:grid-cols-4">
          {HEADLINE_FACTS.map((fact, index) => (
            <div
              key={fact.label}
              className={`px-5 py-7 md:py-9 ${index % 2 === 0 ? "border-r border-brand-stroke-ii md:border-r" : "md:border-r"} ${
                index < 2 ? "border-b border-brand-stroke-ii md:border-b-0" : ""
              } ${index === 3 ? "md:border-r-0" : ""}`}
            >
              <p className="text-[13px] font-medium text-[#6B7280]">{fact.label}</p>
              <p className="mt-2 text-[17px] font-semibold tracking-[-0.3px] md:text-[19px]">{fact.value}</p>
            </div>
          ))}
        </div>
      </section>

      {/* How it is taught */}
      <section className="px-4 py-20 sm:px-5 md:px-10 md:py-28">
        <div className="mx-auto w-full max-w-[1200px]">
          <h2 className="max-w-[720px] text-[26px] font-semibold leading-[1.2] tracking-[-0.7px] sm:text-[34px] md:text-[42px] md:tracking-[-1px]">
            Every week has the same shape.
          </h2>
          <div className="mt-12 grid gap-px overflow-hidden rounded-[20px] border border-brand-stroke-ii bg-brand-stroke-ii sm:grid-cols-2 lg:grid-cols-4">
            {RHYTHM.map((item) => (
              <article key={item.title} className="bg-white p-7">
                <h3 className="text-[17px] font-semibold tracking-[-0.3px]">{item.title}</h3>
                <p className="mt-2 text-[14px] leading-6 text-[#4B5563]">{item.copy}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* Curriculum */}
      <section id="curriculum" className="scroll-mt-28 border-t border-brand-stroke-ii bg-white px-4 py-20 sm:px-5 md:px-10 md:py-28">
        <div className="mx-auto w-full max-w-[1200px]">
          <h2 className="max-w-[760px] text-[26px] font-semibold leading-[1.2] tracking-[-0.7px] sm:text-[34px] md:text-[42px] md:tracking-[-1px]">
            Four phases, twelve weeks, one portfolio.
          </h2>

          <div className="mt-12 space-y-14">
            {CURRICULUM.map((module) => (
              <section key={module.phase}>
                <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-brand-stroke-ii pb-4">
                  <h3 className="text-[20px] font-semibold tracking-[-0.4px] md:text-[22px]">{module.phase}</h3>
                  <p className="text-[13px] font-medium text-[#6B7280]">{module.weeks}</p>
                </div>
                <div className="grid md:grid-cols-3">
                  {module.lessons.map((lesson, index) => (
                    <article
                      key={lesson.week}
                      className={`py-7 md:px-7 ${index === 0 ? "md:pl-0" : ""} ${
                        index < module.lessons.length - 1
                          ? "border-b border-brand-stroke-ii md:border-b-0 md:border-r"
                          : ""
                      }`}
                    >
                      <p className="text-[13px] font-semibold text-[#0A4FE8]">{lesson.week}</p>
                      <h4 className="mt-3 text-[17px] font-semibold tracking-[-0.3px]">{lesson.title}</h4>
                      <p className="mt-2 text-[14px] leading-6 text-[#4B5563]">{lesson.detail}</p>
                    </article>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </div>
      </section>

      {/* Instructors */}
      <section id="instructors" className="scroll-mt-28 px-4 py-20 sm:px-5 md:px-10 md:py-28">
        <div className="mx-auto w-full max-w-[1200px]">
          <h2 className="max-w-[720px] text-[26px] font-semibold leading-[1.2] tracking-[-0.7px] sm:text-[34px] md:text-[42px] md:tracking-[-1px]">
            Taught by designers who still design.
          </h2>
          <div className="mt-12 grid gap-px overflow-hidden rounded-[20px] border border-brand-stroke-ii bg-brand-stroke-ii md:grid-cols-3">
            {INSTRUCTORS.map((instructor) => (
              <article key={instructor.name} className="bg-white p-7">
                <p className="text-[13px] font-semibold text-[#0A4FE8]">{instructor.role}</p>
                <h3 className="mt-3 text-[17px] font-semibold tracking-[-0.3px]">{instructor.name}</h3>
                <p className="mt-2 text-[14px] leading-6 text-[#4B5563]">{instructor.bio}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* Admissions and tuition */}
      <section id="admissions" className="scroll-mt-28 border-y border-brand-stroke-ii bg-white px-4 py-20 sm:px-5 md:px-10 md:py-28">
        <div className="mx-auto w-full max-w-[1200px]">
          <h2 className="max-w-[720px] text-[26px] font-semibold leading-[1.2] tracking-[-0.7px] sm:text-[34px] md:text-[42px] md:tracking-[-1px]">
            How a place is offered.
          </h2>
          <div className="mt-12 grid md:grid-cols-4">
            {ADMISSIONS.map((stage, index) => (
              <article
                key={stage.step}
                className={`py-7 md:px-7 ${index === 0 ? "md:pl-0" : ""} ${
                  index < ADMISSIONS.length - 1 ? "border-b border-brand-stroke-ii md:border-b-0 md:border-r" : ""
                }`}
              >
                <p className="text-[13px] font-semibold text-[#0A4FE8]">{stage.step}</p>
                <h3 className="mt-3 text-[17px] font-semibold tracking-[-0.3px]">{stage.title}</h3>
                <p className="mt-2 text-[14px] leading-6 text-[#4B5563]">{stage.copy}</p>
              </article>
            ))}
          </div>

          <div id="tuition" className="mt-14 grid scroll-mt-28 gap-x-16 gap-y-4 border-t border-brand-stroke-ii pt-10 md:grid-cols-[220px_1fr]">
            <h3 className="text-[20px] font-semibold tracking-[-0.4px] md:text-[22px]">Tuition</h3>
            <div className="grid gap-x-16 gap-y-4 md:grid-cols-2">
              <p className="text-[15px] leading-7 text-[#4B5563]">
                There is none. FigmaCreatives is an internship and it is taught free of charge, with no deposit and
                nothing to pay at any stage. Bring a laptop and the time; the studio is ours.
              </p>
              <p className="text-[15px] leading-7 text-[#4B5563]">
                The programme is run for teaching. It takes no client work, and interns are never asked to do any.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* The facts */}
      <section id="facts" className="scroll-mt-28 px-4 py-20 sm:px-5 md:px-10 md:py-28">
        <div className="mx-auto w-full max-w-[1200px]">
          <h2 className="text-[26px] font-semibold leading-[1.2] tracking-[-0.7px] sm:text-[34px] md:text-[42px] md:tracking-[-1px]">
            The programme in plain facts.
          </h2>
          <dl className="mt-12 grid gap-x-16 sm:grid-cols-2">
            {FACTS.map((fact) => (
              <div key={fact.label} className="flex items-start justify-between gap-6 border-b border-brand-stroke-ii py-4">
                <dt className="text-[14px] text-[#6B7280]">{fact.label}</dt>
                <dd className="text-right text-[14px] font-semibold">{fact.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {/* Questions */}
      <section className="border-t border-brand-stroke-ii bg-white px-4 py-20 sm:px-5 md:px-10 md:py-28">
        {/* The same left edge as every other section, so the page keeps one
            margin from top to bottom. */}
        <div className="mx-auto grid w-full max-w-[1200px] gap-x-16 gap-y-10 md:grid-cols-[1fr_1.3fr]">
          <h2 className="text-[26px] font-semibold leading-[1.2] tracking-[-0.7px] sm:text-[34px] md:text-[42px] md:tracking-[-1px]">
            Questions people ask first.
          </h2>
          <div className="border-t border-brand-stroke-ii">
            {FAQ.map((item) => (
              <article key={item.q} className="border-b border-brand-stroke-ii py-6">
                <h3 className="text-[16px] font-semibold tracking-[-0.3px]">{item.q}</h3>
                <p className="mt-2 text-[14px] leading-6 text-[#4B5563]">{item.a}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* Apply */}
      <section className="px-4 py-20 sm:px-5 md:px-10 md:py-28">
        <div className="mx-auto flex w-full max-w-[820px] flex-col items-center text-center">
          <Image src="/figma-mark.svg" alt="" width={24} height={36} className="h-8 w-auto" />
          <h2 className="mt-6 text-balance text-[26px] font-semibold leading-[1.2] tracking-[-0.7px] sm:text-[34px] md:text-[40px] md:tracking-[-1px]">
            Applications are open.
          </h2>
          <p className="mt-4 max-w-[520px] text-[15px] leading-7 text-[#4B5563]">
            Tell us what you want to make. Every application is read.
          </p>
          <Link
            href="/Contact?interest=figmacreatives"
            className="mt-8 inline-flex min-h-12 items-center gap-2 rounded-xl bg-[#0A4FE8] px-6 text-sm font-semibold text-white transition hover:bg-[#0843c4]"
          >
            Apply <ArrowRight className="h-4 w-4" />
          </Link>
          <p className="mt-6 text-[14px] text-[#6B7280]">
            Or write to{" "}
            <a href={`mailto:${PROGRAMME.contactEmail}`} className="font-semibold text-[#0A4FE8] hover:underline">
              {PROGRAMME.contactEmail}
            </a>
          </p>
          <p className="mt-10 max-w-[560px] text-[12px] leading-5 text-[#8A94A6]">
            FigmaCreatives is an independent education programme run by CDS Space. Figma is a trademark of Figma, Inc.,
            which does not sponsor or endorse this programme.
          </p>
        </div>
      </section>
    </main>
  );
}
