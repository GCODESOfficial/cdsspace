import type { Metadata } from "next";
import { SignDocGuest } from "./SignDocGuest";

export const dynamic = "force-dynamic";

/** A signing link is personal and must never be indexed or cached as a page. */
export const metadata: Metadata = {
  title: "Signature request",
  robots: { index: false, follow: false },
};

export default async function SignDocPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <SignDocGuest token={token} />;
}
