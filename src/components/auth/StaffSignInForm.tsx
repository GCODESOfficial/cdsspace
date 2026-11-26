"use client";

import { useEffect, useState } from "react";
import NextLink from "next/link";
import { Eye, EyeOff, Loader2, ShieldCheck, Users } from "lucide-react";
import { AdminSecondStep, type AdminSecondStepMethod } from "@/components/auth/AdminSecondStep";

type Tab = "admin" | "team";

/**
 * Where the sign-in happened, when the browser will say.
 *
 * The geolocation timeout only starts once permission has been answered, so a
 * prompt left sitting on screen calls neither callback and sign-in waits for
 * it forever. The outer race is what guarantees the form submits: location is
 * a nice-to-have on a login, never a reason not to let somebody in.
 */
function captureOptionalLoginLocation(): Promise<Record<string, unknown> | null> {
  if (typeof navigator === "undefined" || !navigator.geolocation) return Promise.resolve(null);
  const position = new Promise<Record<string, unknown> | null>((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (result) => resolve({
        latitude: result.coords.latitude,
        longitude: result.coords.longitude,
        accuracy: result.coords.accuracy,
        captured_at: new Date(result.timestamp).toISOString(),
      }),
      () => resolve(null),
      { enableHighAccuracy: false, timeout: 2500, maximumAge: 60_000 },
    );
  });
  const giveUp = new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000));
  return Promise.race([position, giveUp]);
}

const SERVICE_UNREACHABLE = "We could not reach the sign-in service. Your details were not checked. Please try again in a moment.";

export function StaffSignInForm({ initialTab = "admin" }: { initialTab?: Tab }) {
  const [tab, setTab] = useState<Tab>(initialTab);

  // Sync URL without full reload when user flips the toggle
  useEffect(() => {
    if (typeof window === "undefined") return;
    const target = tab === "admin" ? "/admin/login" : "/team/login";
    if (window.location.pathname !== target) {
      window.history.replaceState({}, "", target);
    }
  }, [tab]);

  // Shared state for both forms
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  // Set once the super admin's password is accepted: the sign-in then moves
  // to its second step and no session exists until that is finished.
  const [secondStep, setSecondStep] = useState<AdminSecondStepMethod[] | null>(null);

  // Invite redemption from ?invite=TOKEN - works on both tabs. If a team
  // invite link is opened, we auto-switch to the Team tab so the pre-fill
  // lines up with the right endpoint.
  const [inviteStatus, setInviteStatus] = useState<"idle" | "redeeming" | "ready" | "error">("idle");
  const [inviteMessage, setInviteMessage] = useState<string | null>(null);
  const [inviteProcessed, setInviteProcessed] = useState(false);


  // Pre-fill from a just-redeemed team invite that walked the user through
  // /team/invite/[token]. The setup form stashes { username, password } in
  // sessionStorage and bounces here so the invitee can manually sign in.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (initialTab !== "team") return;
    const raw = sessionStorage.getItem("cds_team_invite_prefill");
    if (!raw) return;
    try {
      const { username, password: pw, full_name } = JSON.parse(raw) as {
        username?: string;
        password?: string;
        full_name?: string;
      };
      if (username) setIdentifier(username);
      if (pw) setPassword(pw);
      setInviteStatus("ready");
      setInviteMessage(
        `Welcome${full_name ? `, ${full_name.split(" ")[0]}` : ""}. Your account is ready - press Sign In to continue.`,
      );
    } catch {
      // ignore malformed payload
    } finally {
      sessionStorage.removeItem("cds_team_invite_prefill");
    }
  }, [initialTab]);

  useEffect(() => {
    if (typeof window === "undefined" || inviteProcessed) return;
    const params = new URLSearchParams(window.location.search);
    const token = params.get("invite");
    if (!token) return;

    const onTeamPath = window.location.pathname.startsWith("/team/");
    if (onTeamPath && tab !== "team") {
      setTab("team");
      return;
    }
    if (!onTeamPath && tab !== "admin") {
      setTab("admin");
      return;
    }

    setInviteProcessed(true);
    window.history.replaceState({}, "", window.location.pathname);

    const endpoint = onTeamPath ? "/api/team-invite-redeem" : "/api/admin-invite/redeem";
    setInviteStatus("redeeming");
    fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    })
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? "Invite could not be redeemed");
        // Team response: { username, email, password }
        // Admin response: { email, password }
        setIdentifier(json.username ?? json.email ?? "");
        setPassword(json.password ?? "");
        setInviteStatus("ready");
        setInviteMessage("Welcome. Your credentials are filled in - press Sign In to continue.");
      })
      .catch((e) => {
        setInviteStatus("error");
        setInviteMessage(e instanceof Error ? e.message : "Invite could not be redeemed.");
      });
  }, [tab, inviteProcessed]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setIsLoading(true);

    try {
      if (tab === "admin") {
        const res = await fetch("/api/admin-login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: identifier, password }),
          credentials: "include",
        });
        // A response with no JSON body is a server that fell over, not a
        // rejected password. Saying "invalid email or password" there sends
        // the person off to reset credentials that were correct.
        const json = await res.json().catch(() => ({ error: SERVICE_UNREACHABLE }));
        if (res.ok && json.mfaRequired) {
          setPassword("");
          setSecondStep(Array.isArray(json.methods) ? json.methods : []);
          return;
        }
        if (res.ok) {
          window.location.href = "/admin";
          return;
        }
        setError(json.error || (res.status >= 500 ? SERVICE_UNREACHABLE : "Invalid email or password"));
      } else {
        const location = await captureOptionalLoginLocation();
        const clientDevice = {
          platform: navigator.platform || null,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
          language: navigator.language || null,
          screen: `${window.screen.width}x${window.screen.height}`,
        };
        const res = await fetch("/api/team/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ identifier, password, location, client_device: clientDevice }),
          credentials: "include",
        });
        const json = await res.json().catch(() => ({ error: SERVICE_UNREACHABLE }));
        if (!res.ok || !json.ok) {
          setError(json.error || (res.status >= 500 ? SERVICE_UNREACHABLE : "Invalid credentials"));
          return;
        }
        window.location.href = "/team";
      }
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setIsLoading(false);
    }
  }

  function switchTab(next: Tab) {
    if (next === tab) return;
    setTab(next);
    setError(null);
    // Keep identifier/password so a user who mis-picked doesn't have to retype
  }

  const isAdmin = tab === "admin";

  if (secondStep) {
    return (
      <AdminSecondStep
        methods={secondStep}
        onRestart={(message) => { setSecondStep(null); setError(message || null); }}
      />
    );
  }

  return (
    <div className="w-full flex flex-col gap-6 lg:gap-8 xl:gap-[32px] 2xl:gap-[40px]">
      {/* Header */}
      <div className="flex flex-col gap-1.5 2xl:gap-2">
        <p className="text-[11px] lg:text-[12px] uppercase tracking-[0.2em] text-brand-blue font-bold">
          Team Portal
        </p>
        <h1 className="text-brand-navy text-[24px] lg:text-[28px] xl:text-[32px] 2xl:text-[40px] font-semibold tracking-[-0.02em] leading-tight">
          {isAdmin ? "Sign in as Admin" : "Sign in as Team"}
        </h1>
        <p className="text-brand-body text-[13px] lg:text-[14px] xl:text-[15px] 2xl:text-[16px] font-medium leading-relaxed">
          {isAdmin
            ? "Authorized personnel only. Access the staff dashboard to manage CDS Space."
            : "Welcome back. Pick up where you left off in your team workspace."}
        </p>
      </div>

      {/* Segmented toggle - Admin | Team side by side */}
      <div className="w-full bg-brand-bg border border-brand-stroke rounded-xl p-1 flex relative">
        <div
          className="absolute top-1 bottom-1 w-[calc(50%-4px)] rounded-xl bg-white border border-brand-stroke shadow-[0_4px_12px_rgba(4,11,55,0.06)] transition-transform duration-300"
          style={{ transform: isAdmin ? "translateX(0)" : "translateX(100%)" }}
        />
        <button
          type="button"
          onClick={() => switchTab("admin")}
          className={`relative z-10 flex-1 inline-flex items-center justify-center gap-2 py-2.5 lg:py-3 rounded-xl text-[13px] lg:text-[14px] font-semibold transition-colors ${
            isAdmin ? "text-brand-blue" : "text-brand-body hover:text-brand-navy"
          }`}
        >
          <ShieldCheck className="w-4 h-4" />
          Admin
        </button>
        <button
          type="button"
          onClick={() => switchTab("team")}
          className={`relative z-10 flex-1 inline-flex items-center justify-center gap-2 py-2.5 lg:py-3 rounded-xl text-[13px] lg:text-[14px] font-semibold transition-colors ${
            !isAdmin ? "text-brand-blue" : "text-brand-body hover:text-brand-navy"
          }`}
        >
          <Users className="w-4 h-4" />
          Team
        </button>
      </div>

      {/* Team policy notice: VPN + monitoring disclosure */}
      {!isAdmin && (
        <div className="px-4 py-3 rounded-xl text-[12.5px] leading-relaxed border bg-amber-50 border-amber-200 text-amber-800">
          <p className="font-semibold">Before you sign in</p>
          <ul className="mt-1 list-disc pl-4 space-y-0.5">
            <li><b>Do not use a VPN</b> when logging in or checking in - it interferes with attendance and location verification.</li>
            <li>You can be signed in on one computer or browser at a time. Signing in somewhere new signs out the previous one (the mobile app is not affected).</li>
            <li>Login time, device, browser, operating system, IP address and available location are recorded for security.</li>
            <li>Work sessions are monitored during work hours (activity and periodic screen viewing) to keep reporting, compliance and productive use of work time fair for everyone. Screen images are analysed in real time and are <b>not stored</b>.</li>
          </ul>
        </div>
      )}

      {/* Invite banner - shows for whichever tab redeemed the invite */}
      {inviteStatus !== "idle" && (
        <div
          className={
            "px-4 py-3 rounded-xl text-sm border " +
            (inviteStatus === "ready"
              ? "bg-emerald-50 border-emerald-200 text-emerald-700"
              : inviteStatus === "error"
                ? "bg-rose-50 border-rose-200 text-rose-700"
                : "bg-blue-50 border-blue-200 text-blue-700")
          }
        >
          {inviteStatus === "redeeming" ? (
            <span className="flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Redeeming invite…
            </span>
          ) : (
            inviteMessage
          )}
        </div>
      )}

      {/* Form */}
      <form onSubmit={handleSubmit} className="flex flex-col gap-4 lg:gap-5 2xl:gap-6">
        <div className="flex flex-col gap-1.5 2xl:gap-2">
          <label className="text-brand-body text-[13px] lg:text-[14px] 2xl:text-[15px] font-medium">
            {isAdmin ? "Email address" : "Username"}
          </label>
          <div className="bg-brand-bg border border-brand-stroke rounded-xl px-3 lg:px-4 py-3 lg:py-3.5 2xl:py-4 flex items-center transition-colors focus-within:border-brand-blue/40">
            <input
              type={isAdmin ? "email" : "text"}
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder={isAdmin ? "admin@cdsspace.pro" : "Enter your username"}
              required
              disabled={isLoading}
              autoComplete={isAdmin ? "email" : "username"}
              className="w-full bg-transparent outline-none text-brand-navy text-[16px] lg:text-[14px] 2xl:text-[15px] font-medium placeholder:text-brand-mute disabled:opacity-50"
            />
          </div>
        </div>

        <div className="flex flex-col gap-1.5 2xl:gap-2">
          <label className="text-brand-body text-[13px] lg:text-[14px] 2xl:text-[15px] font-medium">
            Password
          </label>
          <div className="bg-brand-bg border border-brand-stroke rounded-xl px-3 lg:px-4 py-3 lg:py-3.5 2xl:py-4 flex items-center transition-colors focus-within:border-brand-blue/40">
            <input
              type={showPassword ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
              required
              disabled={isLoading}
              autoComplete="current-password"
              className="w-full bg-transparent outline-none text-brand-navy text-[16px] lg:text-[14px] 2xl:text-[15px] font-medium placeholder:text-brand-mute disabled:opacity-50"
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              className="text-brand-mute hover:text-brand-body transition-colors"
              aria-label={showPassword ? "Hide password" : "Show password"}
            >
              {showPassword ? (
                <EyeOff className="w-4 h-4 2xl:w-5 2xl:h-5" />
              ) : (
                <Eye className="w-4 h-4 2xl:w-5 2xl:h-5" />
              )}
            </button>
          </div>
        </div>

        {error && (
          <div className="bg-rose-50 border border-rose-200 text-rose-600 px-3 lg:px-4 py-2.5 lg:py-3 rounded-xl text-xs lg:text-sm font-medium">
            {error}
          </div>
        )}

        {/* CTA - mirrors client sign-in button */}
        <button
          type="submit"
          disabled={isLoading}
          className="w-full h-[44px] lg:h-[48px] 2xl:h-[56px] rounded-xl p-[2px] bg-brand-bg border border-[#648EFC] shadow-[0_4px_8px_rgba(0,0,0,0.04)] group overflow-hidden disabled:opacity-70 disabled:cursor-not-allowed"
        >
          <div className="w-full h-full rounded-xl flex items-center justify-center transition-opacity group-hover:opacity-90 bg-[#0A4FE8]">
            {isLoading ? (
              <Loader2 className="w-4 h-4 lg:w-5 lg:h-5 2xl:w-6 2xl:h-6 animate-spin text-white" />
            ) : (
              <span className="text-white text-[14px] lg:text-[15px] 2xl:text-[18px] font-medium">
                Sign in{isAdmin ? " to Admin" : " to Team Portal"}
              </span>
            )}
          </div>
        </button>
      </form>

      {/* Client sign-in cross-link */}
      <div className="flex items-center justify-center gap-1.5 lg:gap-2 text-[12px] lg:text-[13px]">
        <span className="text-brand-body font-medium">Are you a client?</span>
        <NextLink
          href="/login"
          className="text-brand-blue font-semibold hover:underline decoration-2 underline-offset-4"
        >
          Sign in here
        </NextLink>
      </div>
    </div>
  );
}
