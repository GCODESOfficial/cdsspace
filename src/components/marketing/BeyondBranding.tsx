import Link from "next/link";
import { ArrowRight } from "lucide-react";

/**
 * "We are beyond branding": four cards built in markup, each with its own
 * vector artwork from /public/beyond-branding. The artwork is drawn as SVG so
 * it stays sharp at every size; the copy is real text over it.
 *
 * The files there are optimised copies of the design exports: the vector
 * parts are untouched, the photos two of them embed are scaled to the size
 * they are drawn at, and the decorative star marks are left out.
 */
type Card = {
  id: "create" | "cmeet" | "cgifts" | "investors";
  title: string;
  description: string;
  action: string;
  href: string;
  art: { src: string; width: number; height: number };
  /** Grid placement and the card's own surface. */
  className: string;
  /** Where the artwork sits inside the card. */
  artClassName: string;
  /** How much of the card's width the copy may use. */
  copyClassName: string;
};

const assetRoot = "/beyond-branding";
const outlined = "border-4 border-white bg-[#F5F7FC]";
const solid = "bg-white";

const cards: Card[] = [
  {
    id: "create",
    title: "Letter-head & Barcodes",
    description: "Create official letter-heads on the go and generate barcodes for your product, business or events.",
    action: "Start creating",
    href: "/create?workspace=client",
    art: { src: `${assetRoot}/lh.svg`, width: 555, height: 557 },
    className: `order-1 aspect-[343/520] sm:col-span-2 sm:aspect-auto sm:h-[420px] lg:col-span-1 lg:row-span-2 lg:h-auto ${outlined}`,
    artClassName: "bottom-0 right-0 w-full sm:w-[58%] lg:w-full",
    copyClassName: "max-w-[78%] sm:max-w-[44%] lg:max-w-[66%]",
  },
  {
    id: "cmeet",
    title: "Conference Call Inference",
    description: "Experience clearer conversations with smarter call inference.",
    action: "Start a cMeet",
    href: "/dashboard/cmeet",
    art: { src: `${assetRoot}/call.svg`, width: 436, height: 380 },
    className: `order-2 min-h-[290px] sm:col-span-2 sm:min-h-[240px] lg:min-h-0 ${outlined}`,
    artClassName: "right-[-14%] top-1/2 h-[66%] w-auto -translate-y-1/2 sm:right-0 sm:h-[100%] lg:right-[1%] lg:h-[118%]",
    copyClassName: "max-w-[54%] lg:max-w-[38%]",
  },
  {
    id: "cgifts",
    title: "Corporate Gifts",
    description: "Premium, custom-branded gifts that leave a lasting impression.",
    action: "Explore cGifts",
    href: "/dashboard/cgifts",
    art: { src: `${assetRoot}/cgifts.svg`, width: 358, height: 274 },
    className: `order-3 aspect-[343/390] sm:aspect-square lg:aspect-auto ${solid}`,
    artClassName: "bottom-14 right-[-2%] w-[84%] sm:bottom-0 sm:w-[66%]",
    copyClassName: "max-w-[80%] sm:max-w-[60%] lg:max-w-[52%]",
  },
  {
    id: "investors",
    title: "Own a part of CDS Space",
    description: "Invest early and grow with us.",
    action: "Learn more",
    href: "/investors",
    art: { src: `${assetRoot}/invest.svg`, width: 299, height: 318 },
    className: `order-4 aspect-[343/340] sm:aspect-square lg:aspect-auto ${solid}`,
    artClassName: "bottom-0 right-0 h-[72%] w-auto lg:h-[78%]",
    copyClassName: "max-w-[80%] sm:max-w-[70%] lg:max-w-[66%]",
  },
];

function BentoCard({ card }: { card: Card }) {
  return (
    <Link
      href={card.href}
      aria-label={`${card.action}: ${card.title}`}
      className={`group relative isolate block min-h-0 overflow-hidden rounded-[28px] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#0A4FE8]/25 ${card.className}`}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={card.art.src}
        alt=""
        width={card.art.width}
        height={card.art.height}
        loading="lazy"
        decoding="async"
        className={`pointer-events-none absolute -z-10 max-w-none select-none ${card.artClassName}`}
      />

      <div className={`p-6 sm:p-7 ${card.copyClassName}`}>
        <h3 className="text-[1.5rem] font-semibold leading-[1.12] tracking-[-0.03em] text-[#07113F] sm:text-[1.7rem] lg:text-[clamp(1.5rem,2.1vw,2rem)]">
          {card.title}
        </h3>
        <p className="mt-2.5 text-[0.875rem] leading-[1.35] text-[#4D586D] lg:text-[clamp(0.85rem,1vw,0.95rem)]">
          {card.description}
        </p>
      </div>

      <span className="absolute bottom-6 left-6 inline-flex items-center gap-2 text-[0.95rem] font-medium text-[#3F4B62] transition-colors group-hover:text-[#0A4FE8] sm:bottom-7 sm:left-7 lg:text-base">
        {card.action}<ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
      </span>
    </Link>
  );
}

export function BeyondBranding() {
  return (
    <section className="bg-[#F3F5FA] px-4 py-20 sm:px-6 lg:py-28" aria-labelledby="beyond-branding-title">
      <div className="mx-auto max-w-[1240px]">
        <header className="mx-auto max-w-3xl text-center">
          <h2 id="beyond-branding-title" className="text-[clamp(2rem,4vw,3.5rem)] font-semibold leading-tight tracking-[-0.045em] text-[#07113F]">
            We are beyond branding
          </h2>
          <p className="mt-4 text-sm text-[#536075] sm:text-base lg:text-lg">
            Useful tools, services, and opportunities, all in one space.
          </p>
        </header>

        <div className="mt-14 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:mt-20 lg:grid-cols-[minmax(300px,418px)_minmax(0,1fr)_minmax(0,1fr)] lg:grid-rows-[314px_386px] lg:gap-3">
          {cards.map((card) => <BentoCard key={card.id} card={card} />)}
        </div>
      </div>
    </section>
  );
}
