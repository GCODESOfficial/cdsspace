"use client";

/**
 * The biodata every team member fills in once.
 *
 * Most of this has always been collected on paper and then been unfindable at
 * the moment it mattered: who to ring when somebody collapses at work, what
 * they must not be given to eat, where they are actually from, and the
 * account their salary goes to.
 *
 * Three things shape how this is built.
 *
 * It saves itself. This is a long form about things people have to look up,
 * so it is filled in across several sittings. Losing it to a closed laptop
 * once is enough for somebody never to start it again.
 *
 * Files go up the moment they are chosen, not when the form is submitted. A
 * form that sits open for days cannot hold a file in the browser, and a file
 * input is the one thing that cannot be restored after a refresh.
 *
 * Confirming the account details is deliberately separate and deliberately
 * final, with the consequence stated before the button rather than after it.
 * An account number that can be changed quietly is how a salary gets
 * diverted, so it locks, and only a finance officer can lift it.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle, BadgeCheck, CalendarDays, Check, Contact, HeartPulse, Loader2, Lock,
  MapPin, PenLine, ShieldCheck, Upload, UserRound, X,
} from "lucide-react";
import { toast } from "sonner";

import { SignaturePad } from "@/components/create/SignDocCanvas";

type Referee = { name: string; occupation: string; phone: string; email: string; relationship: string };
type EmergencyContact = { name: string; relationship: string; phone: string; alternate_phone: string; address: string };
type Allergy = { substance: string; trigger: string; reaction: string };

type Record = {
  status: "draft" | "submitted";
  due_at: string | null;
  submitted_at: string | null;
  date_of_birth: string | null;
  place_of_birth: string | null;
  village: string | null;
  lga: string | null;
  state_of_origin: string | null;
  nationality: string | null;
  home_address: string | null;
  personal_phone: string | null;
  id_type: string | null;
  id_number: string | null;
  referees: Referee[];
  emergency_contacts: EmergencyContact[];
  allergies: Allergy[];
  health_notes: string | null;
  passport_path: string | null;
  signature_path: string | null;
  bank_name: string | null;
  bank_account_name: string | null;
  bank_account_number: string | null;
  bank_confirmed_at: string | null;
  bank_locked: boolean;
};

const ID_TYPES = [
  { value: "nin", label: "National identification number (NIN)" },
  { value: "passport", label: "International passport" },
  { value: "drivers_licence", label: "Driver's licence" },
  { value: "voters_card", label: "Voter's card" },
];

const EMPTY_REFEREE: Referee = { name: "", occupation: "", phone: "", email: "", relationship: "" };
const EMPTY_CONTACT: EmergencyContact = { name: "", relationship: "", phone: "", alternate_phone: "", address: "" };
const EMPTY_ALLERGY: Allergy = { substance: "", trigger: "", reaction: "" };

const field = "h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-[#07133B] outline-none focus:border-[#0A4FE8]";
const area = "w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm leading-6 text-[#07133B] outline-none focus:border-[#0A4FE8]";
const labelText = "mb-1.5 block text-xs font-semibold text-slate-600";

function Section({ icon: Icon, title, hint, children }: {
  icon: typeof UserRound; title: string; hint?: string; children: React.ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="mb-4 flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-blue-50 text-[#0A4FE8]">
          <Icon className="h-4 w-4" />
        </span>
        <div>
          <h2 className="font-semibold text-[#07133B]">{title}</h2>
          {hint && <p className="mt-0.5 text-xs text-slate-500">{hint}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}

export default function BiodataForm() {
  const [record, setRecord] = useState<Record | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState("");
  /**
   * The photograph as it looks before the server has it.
   *
   * Choosing a file used to show nothing at all until the upload came back,
   * so on a slow connection a person could not tell whether they had picked
   * the right picture, or picked one at all, and some of them chose again.
   * The file is drawn straight from the browser the moment it is chosen, and
   * the stored copy takes over once it is saved.
   */
  const [preview, setPreview] = useState<{ kind: "passport" | "signature"; url: string } | null>(null);
  /** The photograph opened large enough to actually check. */
  const [viewing, setViewing] = useState<string | null>(null);

  // An object URL holds the file in memory until it is let go.
  useEffect(() => () => { if (preview?.url) URL.revokeObjectURL(preview.url); }, [preview?.url]);
  const [bank, setBank] = useState({ bank_name: "", bank_account_name: "", bank_account_number: "", confirm: false });
  const [drawing, setDrawing] = useState(false);
  const lastSaved = useRef("");
  const firstLoad = useRef(true);

  const apply = useCallback((payload: { record: Record; missing?: string[] }) => {
    setRecord(payload.record);
    if (payload.missing) setMissing(payload.missing);
  }, []);

  useEffect(() => {
    fetch("/api/team/biodata", { cache: "no-store" })
      .then((response) => response.json())
      .then((json) => {
        if (!json.ok) throw new Error(json.error || "This could not be loaded.");
        apply(json);
        lastSaved.current = JSON.stringify(json.record);
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : "This could not be loaded."))
      .finally(() => setLoading(false));
  }, [apply]);

  // Saves on a pause in typing rather than on every keystroke, and only when
  // something actually changed, so reopening the page does not write a row.
  useEffect(() => {
    if (!record || loading) return;
    if (firstLoad.current) { firstLoad.current = false; return; }
    const snapshot = JSON.stringify(record);
    if (snapshot === lastSaved.current) return;

    const timer = window.setTimeout(async () => {
      setSaveState("saving");
      try {
        const response = await fetch("/api/team/biodata", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "save", ...record }),
        });
        const json = await response.json();
        if (!response.ok || !json.ok) throw new Error(json.error || "Could not save.");
        lastSaved.current = JSON.stringify(json.record);
        setMissing(json.missing || []);
        setSaveState("saved");
      } catch {
        setSaveState("error");
      }
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [record, loading]);

  const set = <K extends keyof Record>(key: K, value: Record[K]) =>
    setRecord((current) => (current ? { ...current, [key]: value } : current));

  const upload = async (kind: "passport" | "signature", file: Blob, source?: "drawn") => {
    setUploading(kind);
    // Show it at once, from the file itself, rather than waiting for a round
    // trip to say what the person is already looking at.
    setPreview((current) => {
      if (current?.url) URL.revokeObjectURL(current.url);
      return { kind, url: URL.createObjectURL(file) };
    });
    try {
      const form = new FormData();
      form.set("kind", kind);
      form.set("file", file, kind === "passport" ? "passport" : "signature");
      if (source) form.set("source", source);
      const response = await fetch("/api/team/biodata/upload", { method: "POST", body: form });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "That file could not be saved.");
      apply(json);
      lastSaved.current = JSON.stringify(json.record);
      toast.success(kind === "passport" ? "Passport photograph saved." : "Signature saved.");
      setDrawing(false);
      // The stored copy is the record now, so the local one is let go.
      setPreview((current) => {
        if (current?.kind === kind) { URL.revokeObjectURL(current.url); return null; }
        return current;
      });
    } catch (error) {
      // A failed upload keeps nothing: showing the picture while the save
      // failed would read as saved.
      setPreview((current) => {
        if (current?.kind === kind) { URL.revokeObjectURL(current.url); return null; }
        return current;
      });
      toast.error(error instanceof Error ? error.message : "That file could not be saved.");
    } finally {
      setUploading("");
    }
  };

  const confirmBank = async () => {
    if (!bank.confirm) {
      toast.error("Tick the box to confirm these details are right.");
      return;
    }
    setSubmitting(true);
    try {
      const response = await fetch("/api/team/biodata", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "confirm_bank", ...bank }),
      });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "These could not be confirmed.");
      apply(json);
      toast.success("Account details confirmed and locked.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "These could not be confirmed.");
    } finally {
      setSubmitting(false);
    }
  };

  const submit = async () => {
    setSubmitting(true);
    try {
      const response = await fetch("/api/team/biodata", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "submit", record }),
      });
      const json = await response.json();
      if (!response.ok || !json.ok) {
        setMissing(json.missing || []);
        throw new Error(json.error || "Some of this is still missing.");
      }
      apply(json);
      toast.success("Your biodata has been submitted. Thank you.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "This could not be submitted.");
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return <div className="grid place-items-center py-24"><Loader2 className="h-6 w-6 animate-spin text-[#0A4FE8]" /></div>;
  }
  if (!record) {
    return <p className="rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-500">This could not be loaded. Refresh the page.</p>;
  }

  const referees = record.referees.length ? record.referees : [EMPTY_REFEREE, EMPTY_REFEREE];
  const contacts = record.emergency_contacts.length ? record.emergency_contacts : [EMPTY_CONTACT];
  const allergies = record.allergies;
  const daysLeft = record.due_at ? Math.ceil((new Date(record.due_at).getTime() - Date.now()) / 86_400_000) : null;
  const submitted = record.status === "submitted";

  const setReferee = (index: number, patch: Partial<Referee>) => {
    const next = [...referees];
    next[index] = { ...next[index], ...patch };
    set("referees", next);
  };
  const setContact = (index: number, patch: Partial<EmergencyContact>) => {
    const next = [...contacts];
    next[index] = { ...next[index], ...patch };
    set("emergency_contacts", next);
  };

  return (
    <div className="space-y-5 pb-24">
      {/* Where they stand, said plainly. A form this long needs to open with
          what is left rather than with the first question. */}
      {submitted ? (
        <div className="flex items-start gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
          <BadgeCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" />
          <div>
            <p className="text-sm font-semibold text-emerald-900">Your biodata is complete.</p>
            <p className="mt-0.5 text-xs text-emerald-800">
              You can still correct anything here except your account details. Changes save as you make them.
            </p>
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
          <div className="min-w-0">
            <p className="text-sm font-semibold text-amber-900">
              {daysLeft === null ? "This is needed from everyone."
                : daysLeft > 0 ? `${daysLeft} ${daysLeft === 1 ? "day" : "days"} left to complete this.`
                  : "This is now overdue."}
            </p>
            {missing.length > 0 && (
              <p className="mt-1 text-xs text-amber-800">Still needed: {missing.join(", ")}.</p>
            )}
          </div>
        </div>
      )}

      <Section icon={UserRound} title="About you" hint="Your own details, as they appear on your identification.">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className={labelText}>Date of birth</span>
            <input type="date" value={record.date_of_birth || ""} onChange={(event) => set("date_of_birth", event.target.value)} className={field} />
          </label>
          <label className="block">
            <span className={labelText}>Phone number</span>
            <input value={record.personal_phone || ""} onChange={(event) => set("personal_phone", event.target.value)} placeholder="08030000000" className={field} />
          </label>
          <label className="block">
            <span className={labelText}>Place of birth</span>
            <input value={record.place_of_birth || ""} onChange={(event) => set("place_of_birth", event.target.value)} className={field} />
          </label>
          <label className="block">
            <span className={labelText}>Nationality</span>
            <input value={record.nationality || ""} onChange={(event) => set("nationality", event.target.value)} placeholder="Nigerian" className={field} />
          </label>
        </div>
      </Section>

      <Section icon={MapPin} title="Where you are from" hint="Your origin and where you live now.">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className={labelText}>State of origin</span>
            <input value={record.state_of_origin || ""} onChange={(event) => set("state_of_origin", event.target.value)} className={field} />
          </label>
          <label className="block">
            <span className={labelText}>Local government area</span>
            <input value={record.lga || ""} onChange={(event) => set("lga", event.target.value)} className={field} />
          </label>
          <label className="block sm:col-span-2">
            <span className={labelText}>Village or home town</span>
            <input value={record.village || ""} onChange={(event) => set("village", event.target.value)} className={field} />
          </label>
          <label className="block sm:col-span-2">
            <span className={labelText}>Home address</span>
            <textarea rows={3} value={record.home_address || ""} onChange={(event) => set("home_address", event.target.value)} placeholder="Where you currently live" className={area} />
          </label>
        </div>
      </Section>

      <Section icon={ShieldCheck} title="Identification" hint="One government-issued number. Choose whichever you have to hand.">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className={labelText}>Type</span>
            <select value={record.id_type || ""} onChange={(event) => set("id_type", event.target.value)} className={field}>
              <option value="">Choose one</option>
              {ID_TYPES.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
            </select>
          </label>
          <label className="block">
            <span className={labelText}>Number</span>
            <input value={record.id_number || ""} onChange={(event) => set("id_number", event.target.value)} className={field} />
          </label>
        </div>
      </Section>

      <Section icon={Contact} title="References" hint="Two people who know your work. Not family.">
        <div className="space-y-4">
          {[0, 1].map((index) => (
            <div key={index} className="rounded-xl border border-slate-200 p-4">
              <p className="mb-3 text-xs font-semibold text-slate-600">Reference {index + 1}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <input value={referees[index]?.name || ""} onChange={(event) => setReferee(index, { name: event.target.value })} placeholder="Full name" className={field} />
                <input value={referees[index]?.occupation || ""} onChange={(event) => setReferee(index, { occupation: event.target.value })} placeholder="Occupation" className={field} />
                <input value={referees[index]?.phone || ""} onChange={(event) => setReferee(index, { phone: event.target.value })} placeholder="Phone number" className={field} />
                <input value={referees[index]?.email || ""} onChange={(event) => setReferee(index, { email: event.target.value })} placeholder="Email address" className={field} />
                <input value={referees[index]?.relationship || ""} onChange={(event) => setReferee(index, { relationship: event.target.value })} placeholder="How they know you" className={`${field} sm:col-span-2`} />
              </div>
            </div>
          ))}
        </div>
      </Section>

      <Section icon={HeartPulse} title="If something happens" hint="Who we ring, and what we need to know before anyone treats you.">
        <div className="space-y-4">
          {contacts.map((contact, index) => (
            <div key={index} className="rounded-xl border border-slate-200 p-4">
              <p className="mb-3 text-xs font-semibold text-slate-600">Emergency contact {contacts.length > 1 ? index + 1 : ""}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <input value={contact.name} onChange={(event) => setContact(index, { name: event.target.value })} placeholder="Full name" className={field} />
                <input value={contact.relationship} onChange={(event) => setContact(index, { relationship: event.target.value })} placeholder="Relationship to you" className={field} />
                <input value={contact.phone} onChange={(event) => setContact(index, { phone: event.target.value })} placeholder="Phone number" className={field} />
                <input value={contact.alternate_phone} onChange={(event) => setContact(index, { alternate_phone: event.target.value })} placeholder="Another number (optional)" className={field} />
                <input value={contact.address} onChange={(event) => setContact(index, { address: event.target.value })} placeholder="Address" className={`${field} sm:col-span-2`} />
              </div>
            </div>
          ))}
          <button
            type="button"
            onClick={() => set("emergency_contacts", [...contacts, EMPTY_CONTACT])}
            className="text-xs font-semibold text-[#0A4FE8]"
          >
            Add another contact
          </button>
        </div>

        <div className="mt-5 border-t border-slate-200 pt-5">
          <p className={labelText}>Allergies</p>
          <p className="mb-3 text-xs text-slate-500">
            Leave this empty if you have none. If you do, say what sets it off and what happens, so somebody can recognise it.
          </p>
          <div className="space-y-3">
            {allergies.map((allergy, index) => (
              <div key={index} className="grid gap-3 rounded-xl border border-slate-200 p-3 sm:grid-cols-3">
                <input
                  value={allergy.substance}
                  onChange={(event) => { const next = [...allergies]; next[index] = { ...allergy, substance: event.target.value }; set("allergies", next); }}
                  placeholder="What you react to" className={field}
                />
                <input
                  value={allergy.trigger}
                  onChange={(event) => { const next = [...allergies]; next[index] = { ...allergy, trigger: event.target.value }; set("allergies", next); }}
                  placeholder="What sets it off" className={field}
                />
                <input
                  value={allergy.reaction}
                  onChange={(event) => { const next = [...allergies]; next[index] = { ...allergy, reaction: event.target.value }; set("allergies", next); }}
                  placeholder="What happens" className={field}
                />
              </div>
            ))}
          </div>
          <button type="button" onClick={() => set("allergies", [...allergies, EMPTY_ALLERGY])} className="mt-3 text-xs font-semibold text-[#0A4FE8]">
            {allergies.length ? "Add another allergy" : "Add an allergy"}
          </button>

          <label className="mt-5 block">
            <span className={labelText}>Anything else about your health we should know</span>
            <textarea
              rows={3}
              value={record.health_notes || ""}
              onChange={(event) => set("health_notes", event.target.value)}
              placeholder="Conditions, medication you carry, anything that would matter in an emergency. Leave empty if there is nothing."
              className={area}
            />
          </label>
        </div>
      </Section>

      <Section icon={PenLine} title="Photograph and signature" hint="Both are saved as soon as you choose them.">
        <div className="grid gap-5 sm:grid-cols-2">
          <div>
            <p className={labelText}>Passport photograph</p>
            {(preview?.kind === "passport" || record.passport_path) && (
              <div className="relative mb-3 w-32">
                <button
                  type="button"
                  onClick={() => setViewing(preview?.kind === "passport" ? preview.url : "/api/team/biodata/file/passport")}
                  title="See it larger"
                  className="block overflow-hidden rounded-xl border border-slate-200 transition hover:border-[#0A4FE8]"
                >
                  <img
                    src={preview?.kind === "passport" ? preview.url : "/api/team/biodata/file/passport"}
                    alt="Your passport photograph"
                    className="h-32 w-32 object-cover"
                  />
                </button>
                {uploading === "passport" && (
                  <span className="absolute inset-0 grid place-items-center rounded-xl bg-white/70">
                    <Loader2 className="h-5 w-5 animate-spin text-[#0A4FE8]" />
                  </span>
                )}
                <p className="mt-1 text-center text-[11px] text-slate-400">
                  {uploading === "passport" ? "Saving" : "Tap to see it larger"}
                </p>
              </div>
            )}
            <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-[#0A4FE8] px-4 text-sm font-semibold text-[#0A4FE8]">
              {uploading === "passport" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
              {record.passport_path ? "Replace photograph" : "Choose a photograph"}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload("passport", file); event.target.value = ""; }}
              />
            </label>
          </div>

          <div>
            <p className={labelText}>Signature</p>
            {(preview?.kind === "signature" || record.signature_path) && !drawing && (
              <img
                src={preview?.kind === "signature" ? preview.url : "/api/team/biodata/file/signature"}
                alt="Your signature"
                className="mb-3 h-20 rounded-xl border border-slate-200 bg-white object-contain p-2"
              />
            )}
            {drawing ? (
              <div className="rounded-xl border border-slate-200 p-3">
                <SignaturePad onReady={(blob) => void upload("signature", blob, "drawn")} />
                <button type="button" onClick={() => setDrawing(false)} className="mt-2 text-xs font-semibold text-slate-500">Cancel</button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => setDrawing(true)} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[#0A4FE8] px-4 text-sm font-semibold text-[#0A4FE8]">
                  <PenLine className="h-4 w-4" /> Sign here
                </button>
                <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-600">
                  {uploading === "signature" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                  Upload instead
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload("signature", file); event.target.value = ""; }}
                  />
                </label>
              </div>
            )}
          </div>
        </div>
      </Section>

      <Section icon={Lock} title="Account details" hint="Where your salary goes.">
        {record.bank_locked ? (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-slate-500" />
              <p className="text-sm font-semibold text-[#07133B]">Confirmed and locked</p>
            </div>
            <dl className="mt-3 grid gap-2 text-sm text-slate-600 sm:grid-cols-3">
              <div><dt className="text-xs text-slate-500">Bank</dt><dd className="font-medium text-[#07133B]">{record.bank_name}</dd></div>
              <div><dt className="text-xs text-slate-500">Account name</dt><dd className="font-medium text-[#07133B]">{record.bank_account_name}</dd></div>
              <div><dt className="text-xs text-slate-500">Account number</dt><dd className="font-medium text-[#07133B]">{record.bank_account_number}</dd></div>
            </dl>
            <p className="mt-3 text-xs text-slate-500">
              These can no longer be changed here. If they are wrong, or your account changes, ask a finance officer to unlock them.
            </p>
          </div>
        ) : (
          <>
            {/* The consequence belongs before the button, not in a message
                after it. */}
            <p className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              Check these carefully. Once you confirm them they are locked, and only a finance officer can open them again.
              This is what protects your salary from being redirected.
            </p>
            <div className="grid gap-4 sm:grid-cols-3">
              <label className="block">
                <span className={labelText}>Bank</span>
                <input value={bank.bank_name} onChange={(event) => setBank({ ...bank, bank_name: event.target.value })} className={field} />
              </label>
              <label className="block">
                <span className={labelText}>Account name</span>
                <input value={bank.bank_account_name} onChange={(event) => setBank({ ...bank, bank_account_name: event.target.value })} className={field} />
              </label>
              <label className="block">
                <span className={labelText}>Account number</span>
                <input value={bank.bank_account_number} onChange={(event) => setBank({ ...bank, bank_account_number: event.target.value })} inputMode="numeric" className={field} />
              </label>
            </div>
            <label className="mt-4 flex items-start gap-2 text-sm text-slate-600">
              <input type="checkbox" checked={bank.confirm} onChange={(event) => setBank({ ...bank, confirm: event.target.checked })} className="mt-1 h-4 w-4 rounded border-slate-300 accent-[#0A4FE8]" />
              I have checked these details and they are correct.
            </label>
            <button
              type="button"
              onClick={confirmBank}
              disabled={submitting}
              className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-xl bg-[#0A4FE8] px-5 text-sm font-semibold text-white hover:bg-[#0846cf] disabled:opacity-50"
            >
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              Confirm and lock
            </button>
          </>
        )}
      </Section>

      {/* The save state and the submit sit together at the bottom, because
          that is where somebody looks when they think they have finished. */}
      <div className="sticky bottom-0 -mx-4 flex flex-col gap-2 border-t border-slate-200 bg-white/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur sm:mx-0 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:rounded-2xl sm:border sm:pb-3">
        <p className="min-w-0 text-xs text-slate-500">
          {saveState === "saving" ? "Saving" : saveState === "saved" ? "Saved" : saveState === "error" ? "Could not save. Check your connection." : "Changes save as you make them."}
        </p>
        {!submitted && (
          <button
            type="button"
            onClick={submit}
            disabled={submitting}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#0A4FE8] px-5 text-sm font-semibold text-white hover:bg-[#0846cf] disabled:opacity-50 sm:shrink-0"
          >
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarDays className="h-4 w-4" />}
            Submit my biodata
          </button>
        )}
      </div>

      {/* The photograph, big enough to tell whether it is the right one and
          whether it is the right way up. A passport photo is checked by
          somebody else later, so it is worth getting right now. */}
      {viewing && (
        <div
          className="layer-modal fixed inset-0 grid place-items-center bg-[#07133B]/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Your passport photograph, larger"
          onClick={() => setViewing(null)}
        >
          <div className="relative max-h-full" onClick={(event) => event.stopPropagation()}>
            <img src={viewing} alt="Your passport photograph" className="max-h-[80dvh] max-w-full rounded-2xl border border-white/20 object-contain" />
            <button
              type="button"
              onClick={() => setViewing(null)}
              aria-label="Close"
              className="absolute -right-2 -top-2 grid h-9 w-9 place-items-center rounded-full bg-white text-slate-600 shadow-lg hover:text-[#07133B]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
