import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Careers at CDS Space",
  description: "Open roles, how we hire, and what it is like to build brands here.",
  alternates: { canonical: "https://cdsspace.pro/Career" },
  openGraph: { title: "Careers at CDS Space", description: "Open roles, how we hire, and what it is like to build brands here.", url: "https://cdsspace.pro/Career", siteName: "CDS Space", type: "website" },
  twitter: { card: "summary_large_image", title: "Careers at CDS Space", description: "Open roles, how we hire, and what it is like to build brands here." },
};

import CareerClient from "./CareerClient";

export default function CareerPage() {
    return <CareerClient />;
}
