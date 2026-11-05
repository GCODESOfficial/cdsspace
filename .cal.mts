import puppeteer from "puppeteer";
import { writeFileSync } from "node:fs";
import { glashQuery } from "@/lib/glashdb/postgres";
import { renderSite } from "@/lib/prospect-design-render";
import { reviewScreenshots, scoreMeasurements, combineDesignScore, statusForScore } from "@/lib/prospect-design-review";
const random = await glashQuery<any>(`select website from public.prospect_companies where website_status='modern' and enrichment_status='enriched' order by random() limit 6`);
const sites = ["https://stripe.com", "https://linear.app", "https://www.apple.com", "https://www.kuka.com", "https://reliablemetalstamping.com", "https://www.berkshirehathaway.com", "https://www.zulekhahospitals.com", ...random.map((r: any) => r.website)];
const browser = await puppeteer.launch({ headless: true, executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
await Promise.all([0, 1, 2, 3].map(async () => { for (;;) { const url = sites.shift(); if (!url) return;
  try {
    const r = await renderSite(browser, url);
    const m = scoreMeasurements(r.desktop, r.mobile);
    const v = await reviewScreenshots({ companyName: new URL(url).hostname, url: r.finalUrl, desktopJpeg: r.desktopJpeg, mobileJpeg: r.mobileJpeg });
    const name = new URL(url).hostname.replace(/^www\./, "");
    writeFileSync(`.shots/${name}.jpg`, r.desktopJpeg);
    const d = v ? combineDesignScore(m.score, v.score) : null;
    console.log(`\n== ${name} http ${r.status}: measured ${m.score} | vision ${v?.score ?? "n/a"} | design ${d} | ${d === null ? "unknown" : statusForScore(d)}\n  measured: ${m.findings.join(" / ") || "none"}\n  ${v ? v.criteria.map((c) => `${c.key} ${c.score}`).join(", ") : ""}\n  ${v?.summary || ""}`);
  } catch (e) { console.log(`\n== ${url} FAILED ${(e as Error).message}`); }
} }));
await browser.close();
process.exit(0);
