"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AuthLayout } from "@/components/layout/AuthLayout";
import { StaffSignInForm } from "@/components/auth/StaffSignInForm";

export default function TeamLoginPage() {
  const router = useRouter();
  const [checkingBridge, setCheckingBridge] = useState(true);

  useEffect(() => {
    let cancelled = false;

    // The page renders nothing while these two checks run, so a request that
    // hangs leaves a blank sign-in screen with no way forward. Both are
    // abandoned after three seconds and the form is shown regardless: a slow
    // bridge check must never be the reason somebody cannot sign in.
    const giveUpAfter = setTimeout(() => { if (!cancelled) setCheckingBridge(false); }, 3000);
    const abort = new AbortController();

    async function bridgeIfPossible() {
      try {
        const teamSession = await fetch("/api/team/session", {
          credentials: "include",
          cache: "no-store",
          signal: abort.signal,
        });
        if (!cancelled && teamSession.ok) {
          router.replace("/team");
          return;
        }

        const bridge = await fetch("/api/admin/team-bridge", {
          method: "POST",
          credentials: "include",
          cache: "no-store",
          signal: abort.signal,
        });
        if (!cancelled && bridge.ok) {
          router.replace("/team");
          return;
        }
      } catch {
        // Fall through to normal team login.
      } finally {
        clearTimeout(giveUpAfter);
        if (!cancelled) setCheckingBridge(false);
      }
    }

    bridgeIfPossible();
    return () => {
      cancelled = true;
      clearTimeout(giveUpAfter);
      abort.abort();
    };
  }, [router]);

  if (checkingBridge) return null;

  return (
    <AuthLayout>
      <Suspense fallback={null}>
        <StaffSignInForm initialTab="team" />
      </Suspense>
    </AuthLayout>
  );
}
