/**
 * The biodata record each team member keeps for themselves.
 *
 * Everything a company has to know about a person and usually cannot find at
 * the moment it needs it: who to ring when they collapse at work, what they
 * must not be given to eat, where they are actually from, and the account
 * their salary goes to.
 *
 * Three things here are worth more care than the rest of the product put
 * together, and they are all in one record: a national identification number,
 * a bank account, and someone's health. So the rules below are not
 * conveniences.
 *
 * - Nothing is readable without a route that has checked who is asking.
 * - The bank details lock when the person confirms them, because an account
 *   number that can be changed quietly is how a salary is diverted. Lifting
 *   the lock is a finance officer's decision and it leaves a record.
 * - Health notes and allergies are shown to whoever handles personnel, not to
 *   whoever can see a staff list.
 */
import "server-only";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";

/** How long a person has from being asked. */
export const BIODATA_WINDOW_DAYS = 7;

export type IdentificationType = "nin" | "passport" | "drivers_licence" | "voters_card";

export const IDENTIFICATION_TYPES: Array<{ value: IdentificationType; label: string }> = [
  { value: "nin", label: "National identification number (NIN)" },
  { value: "passport", label: "International passport" },
  { value: "drivers_licence", label: "Driver's licence" },
  { value: "voters_card", label: "Voter's card" },
];

export type Referee = {
  name: string;
  occupation: string;
  phone: string;
  email: string;
  relationship: string;
};

export type EmergencyContact = {
  name: string;
  relationship: string;
  phone: string;
  alternate_phone: string;
  address: string;
};

export type Allergy = {
  /** What they react to. */
  substance: string;
  /** What sets it off, in their words. */
  trigger: string;
  /** What happens, so somebody can recognise it. */
  reaction: string;
};

export type Biodata = {
  team_member_id: string;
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
  id_type: IdentificationType | null;
  id_number: string | null;
  referees: Referee[];
  emergency_contacts: EmergencyContact[];
  allergies: Allergy[];
  health_notes: string | null;
  passport_path: string | null;
  passport_mime: string | null;
  passport_name: string | null;
  signature_path: string | null;
  signature_mime: string | null;
  signature_source: "drawn" | "uploaded" | null;
  bank_name: string | null;
  bank_account_name: string | null;
  bank_account_number: string | null;
  bank_confirmed_at: string | null;
  bank_locked: boolean;
  updated_at: string | null;
};

/** The empty record, so a first visit and a saved draft render the same way. */
export function emptyBiodata(teamMemberId: string): Biodata {
  return {
    team_member_id: teamMemberId,
    status: "draft",
    due_at: null,
    submitted_at: null,
    date_of_birth: null,
    place_of_birth: null,
    village: null,
    lga: null,
    state_of_origin: null,
    nationality: null,
    home_address: null,
    personal_phone: null,
    id_type: null,
    id_number: null,
    referees: [],
    emergency_contacts: [],
    allergies: [],
    health_notes: null,
    passport_path: null,
    passport_mime: null,
    passport_name: null,
    signature_path: null,
    signature_mime: null,
    signature_source: null,
    bank_name: null,
    bank_account_name: null,
    bank_account_number: null,
    bank_confirmed_at: null,
    bank_locked: false,
    updated_at: null,
  };
}

const text = (value: unknown, max = 300): string | null => {
  const trimmed = String(value ?? "").trim().slice(0, max);
  return trimmed || null;
};

/** A date that is actually a date, and actually a birth date. */
function birthDate(value: unknown): string | null {
  const raw = text(value, 10);
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const parsed = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return null;
  const year = parsed.getUTCFullYear();
  const now = new Date();
  // Nobody working here was born before 1920 or after today. A typo in a year
  // is the most common way this field goes wrong, and it is silent.
  if (year < 1920 || parsed.getTime() > now.getTime()) return null;
  return raw;
}

function list<T>(value: unknown, shape: (entry: Record<string, unknown>) => T, limit: number): T[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object")
    .slice(0, limit)
    .map(shape);
}

const referee = (entry: Record<string, unknown>): Referee => ({
  name: text(entry.name, 160) || "",
  occupation: text(entry.occupation, 160) || "",
  phone: text(entry.phone, 40) || "",
  email: text(entry.email, 200) || "",
  relationship: text(entry.relationship, 120) || "",
});

const emergency = (entry: Record<string, unknown>): EmergencyContact => ({
  name: text(entry.name, 160) || "",
  relationship: text(entry.relationship, 120) || "",
  phone: text(entry.phone, 40) || "",
  alternate_phone: text(entry.alternate_phone, 40) || "",
  address: text(entry.address, 400) || "",
});

const allergy = (entry: Record<string, unknown>): Allergy => ({
  substance: text(entry.substance, 160) || "",
  trigger: text(entry.trigger, 300) || "",
  reaction: text(entry.reaction, 300) || "",
});

/**
 * Everything a team member is allowed to set, cleaned.
 *
 * The bank fields are deliberately absent: they move through their own path,
 * because confirming them is a different act from saving a draft.
 */
export function cleanBiodataInput(body: Record<string, unknown>) {
  return {
    date_of_birth: birthDate(body.date_of_birth),
    place_of_birth: text(body.place_of_birth, 200),
    village: text(body.village, 200),
    lga: text(body.lga, 200),
    state_of_origin: text(body.state_of_origin, 200),
    nationality: text(body.nationality, 120),
    home_address: text(body.home_address, 600),
    personal_phone: text(body.personal_phone, 40),
    id_type: (["nin", "passport", "drivers_licence", "voters_card"] as const)
      .find((value) => value === body.id_type) || null,
    id_number: text(body.id_number, 60),
    referees: list(body.referees, referee, 4),
    emergency_contacts: list(body.emergency_contacts, emergency, 4),
    allergies: list(body.allergies, allergy, 12),
    health_notes: text(body.health_notes, 2000),
  };
}

/**
 * What is still missing, named the way the person would name it.
 *
 * Used both to decide whether a record may be submitted and to tell somebody
 * what is left. "Incomplete" on its own sends people hunting.
 */
export function missingFrom(record: Biodata): string[] {
  const missing: string[] = [];
  if (!record.date_of_birth) missing.push("Date of birth");
  if (!record.place_of_birth) missing.push("Place of birth");
  if (!record.state_of_origin) missing.push("State of origin");
  if (!record.nationality) missing.push("Nationality");
  if (!record.home_address) missing.push("Home address");
  if (!record.personal_phone) missing.push("Phone number");
  if (!record.id_type || !record.id_number) missing.push("Identification number");

  const usableReferees = record.referees.filter((entry) => entry.name && entry.occupation && (entry.phone || entry.email));
  if (usableReferees.length < 2) missing.push("Two references, each with a name, occupation and a way to reach them");

  const usableContacts = record.emergency_contacts.filter((entry) => entry.name && entry.phone);
  if (!usableContacts.length) missing.push("An emergency contact with a phone number");

  if (!record.passport_path) missing.push("Passport photograph");
  if (!record.signature_path) missing.push("Signature");
  if (!record.bank_confirmed_at) missing.push("Confirmed account details");
  return missing;
}

/**
 * Allergies and health are not in the missing list on purpose.
 *
 * Most people have neither, and an empty box is a real answer. Making them
 * required would teach everyone to type "none", which is indistinguishable
 * from not having been asked.
 */
export function biodataIsComplete(record: Biodata): boolean {
  return missingFrom(record).length === 0;
}

/**
 * Biodata's own columns. The bank details and the birth date are deliberately
 * not here: they live on team_members, where payroll, the HR dossier and the
 * birthday reminders already read them, and a second copy would eventually
 * disagree with the first.
 */
const OWN_COLUMNS = `team_member_id, status, due_at, submitted_at, place_of_birth, village,
  lga, state_of_origin, nationality, home_address, personal_phone, id_type, id_number, referees,
  emergency_contacts, allergies, health_notes, passport_path, passport_mime, passport_name,
  signature_path, signature_mime, signature_source, bank_confirmed_at, bank_locked, updated_at`;

/** The same row, with the shared fields fetched from where they really live. */
const JOINED_SELECT = `select b.team_member_id, b.status, b.due_at, b.submitted_at, b.place_of_birth,
    b.village, b.lga, b.state_of_origin, b.nationality, b.home_address, b.personal_phone,
    b.id_type, b.id_number, b.referees, b.emergency_contacts, b.allergies, b.health_notes,
    b.passport_path, b.passport_mime, b.passport_name, b.signature_path, b.signature_mime,
    b.signature_source, b.bank_confirmed_at, b.bank_locked, b.updated_at,
    to_char(m.date_of_birth, 'YYYY-MM-DD') as date_of_birth,
    m.bank_name, m.account_name as bank_account_name,
    m.account_number as bank_account_number
  from public.team_biodata b
  join public.team_members m on m.id = b.team_member_id`;

function shape(row: Record<string, unknown> | null, teamMemberId: string): Biodata {
  if (!row) return emptyBiodata(teamMemberId);
  const asArray = (value: unknown) => (Array.isArray(value) ? value : []);
  return {
    ...emptyBiodata(teamMemberId),
    ...row,
    referees: asArray(row.referees) as Referee[],
    emergency_contacts: asArray(row.emergency_contacts) as EmergencyContact[],
    allergies: asArray(row.allergies) as Allergy[],
    bank_locked: Boolean(row.bank_locked),
    // Already text from the query. A `date` column read as a JS Date lands on
    // local midnight, which in any positive offset serialises to the previous
    // day: every birthday would be a day early.
    date_of_birth: row.date_of_birth ? String(row.date_of_birth).slice(0, 10) : null,
  } as Biodata;
}

/**
 * The person's own record, creating the empty one on first look.
 *
 * Creating it on read is what starts their seven days: the clock runs from
 * being asked, and the first time the page opens is when they were asked.
 */
export async function readOwnBiodata(teamMemberId: string): Promise<Biodata> {
  const existing = await glashMaybeOne<Record<string, unknown>>(
    `${JOINED_SELECT} where b.team_member_id = $1`,
    [teamMemberId],
  );
  if (existing) return shape(existing, teamMemberId);

  const created = await glashMaybeOne<Record<string, unknown>>(
    `insert into public.team_biodata (team_member_id, due_at)
     values ($1, now() + ($2 || ' days')::interval)
     on conflict (team_member_id) do update set updated_at = public.team_biodata.updated_at
     returning ${OWN_COLUMNS}`,
    [teamMemberId, String(BIODATA_WINDOW_DAYS)],
  );
  void created;
  const joined = await glashMaybeOne<Record<string, unknown>>(
    `${JOINED_SELECT} where b.team_member_id = $1`,
    [teamMemberId],
  );
  return shape(joined, teamMemberId);
}

/**
 * Saves a draft.
 *
 * Never touches the bank details or the submitted state: confirming an
 * account is a separate act from typing into a form, and autosave must not
 * perform it by accident.
 *
 * The birth date is written to team_members rather than here, because that is
 * the column the birthday reminders read. Filling in biodata should make the
 * reminder work, not leave it silently empty beside an answer we already have.
 */
export async function saveBiodataDraft(teamMemberId: string, input: ReturnType<typeof cleanBiodataInput>): Promise<Biodata> {
  await glashQuery(
    `insert into public.team_biodata
       (team_member_id, due_at, place_of_birth, village, lga, state_of_origin,
        nationality, home_address, personal_phone, id_type, id_number, referees,
        emergency_contacts, allergies, health_notes, updated_at)
     values ($1, now() + ($15 || ' days')::interval, $2, $3, $4, $5, $6, $7, $8, $9, $10,
             $11::jsonb, $12::jsonb, $13::jsonb, $14, now())
     on conflict (team_member_id) do update set
       place_of_birth = excluded.place_of_birth,
       village = excluded.village,
       lga = excluded.lga,
       state_of_origin = excluded.state_of_origin,
       nationality = excluded.nationality,
       home_address = excluded.home_address,
       personal_phone = excluded.personal_phone,
       id_type = excluded.id_type,
       id_number = excluded.id_number,
       referees = excluded.referees,
       emergency_contacts = excluded.emergency_contacts,
       allergies = excluded.allergies,
       health_notes = excluded.health_notes,
       updated_at = now()`,
    [
      teamMemberId,
      input.place_of_birth,
      input.village,
      input.lga,
      input.state_of_origin,
      input.nationality,
      input.home_address,
      input.personal_phone,
      input.id_type,
      input.id_number,
      JSON.stringify(input.referees),
      JSON.stringify(input.emergency_contacts),
      JSON.stringify(input.allergies),
      input.health_notes,
      String(BIODATA_WINDOW_DAYS),
    ],
  );

  // Only overwrite a birth date we were actually given. An autosave that fires
  // while the field is momentarily empty must not erase the one on file.
  if (input.date_of_birth) {
    await glashQuery(
      `update public.team_members set date_of_birth = $2, updated_at = now() where id = $1`,
      [teamMemberId, input.date_of_birth],
    );
  }
  return readOwnBiodata(teamMemberId);
}

/** Records an uploaded passport photograph or signature. */
export async function attachBiodataFile(input: {
  teamMemberId: string;
  kind: "passport" | "signature";
  storagePath: string;
  mime: string;
  fileName: string;
  source?: "drawn" | "uploaded";
}): Promise<Biodata> {
  if (input.kind === "passport") {
    await glashQuery(
      `update public.team_biodata
          set passport_path = $2, passport_mime = $3, passport_name = $4, updated_at = now()
        where team_member_id = $1`,
      [input.teamMemberId, input.storagePath, input.mime, input.fileName],
    );
  } else {
    await glashQuery(
      `update public.team_biodata
          set signature_path = $2, signature_mime = $3, signature_source = $4, updated_at = now()
        where team_member_id = $1`,
      [input.teamMemberId, input.storagePath, input.mime, input.source || "uploaded"],
    );
  }
  return readOwnBiodata(input.teamMemberId);
}

/**
 * Confirms the account details, which locks them.
 *
 * The values go to team_members, where payroll and the HR dossier read them.
 * What is recorded here is the confirmation: that the person looked at these
 * details and said they were right, and that they are now closed to them.
 *
 * The update is conditional on the record still being unlocked, so two
 * requests racing cannot both win.
 */
export async function confirmBankDetails(input: {
  teamMemberId: string;
  bankName: string;
  accountName: string;
  accountNumber: string;
}): Promise<{ ok: true; record: Biodata } | { ok: false; error: string }> {
  const bankName = text(input.bankName, 160);
  const accountName = text(input.accountName, 200);
  // Digits only, and long enough to be an account rather than a slip. Spaces
  // and dashes are stripped rather than refused: people write them in.
  const accountNumber = String(input.accountNumber ?? "").replace(/[\s-]/g, "").slice(0, 34);
  if (!bankName || !accountName) return { ok: false, error: "The bank and the name on the account are both needed." };
  if (!/^\d{8,34}$/.test(accountNumber)) {
    return { ok: false, error: "That account number does not look right. Enter the digits only." };
  }

  const locked = await glashMaybeOne<{ team_member_id: string }>(
    `update public.team_biodata
        set bank_confirmed_at = now(), bank_locked = true, updated_at = now()
      where team_member_id = $1 and bank_locked = false
      returning team_member_id`,
    [input.teamMemberId],
  );
  if (!locked) {
    return { ok: false, error: "Your account details are confirmed and can only be changed by a finance officer." };
  }

  await glashQuery(
    `update public.team_members
        set bank_name = $2, account_name = $3, account_number = $4, updated_at = now()
      where id = $1`,
    [input.teamMemberId, bankName, accountName, accountNumber],
  );
  return { ok: true, record: await readOwnBiodata(input.teamMemberId) };
}

/** Marks the record submitted, if nothing is missing. */
export async function submitBiodata(teamMemberId: string): Promise<{ ok: true; record: Biodata } | { ok: false; missing: string[] }> {
  const current = await readOwnBiodata(teamMemberId);
  const missing = missingFrom(current);
  if (missing.length) return { ok: false, missing };
  await glashQuery(
    `update public.team_biodata
        set status = 'submitted', submitted_at = coalesce(submitted_at, now()), updated_at = now()
      where team_member_id = $1`,
    [teamMemberId],
  );
  return { ok: true, record: await readOwnBiodata(teamMemberId) };
}

/**
 * Whether this person still owes their biodata, and how long they have.
 *
 * Cheap enough to call on every team page load, because that is where the
 * reminder has to appear.
 */
export async function biodataStanding(teamMemberId: string): Promise<{
  status: "submitted" | "due" | "overdue";
  dueAt: string | null;
  daysLeft: number | null;
}> {
  const row = await glashMaybeOne<{ status: string; due_at: string | null }>(
    `select status, due_at from public.team_biodata where team_member_id = $1`,
    [teamMemberId],
  );
  if (row?.status === "submitted") return { status: "submitted", dueAt: row.due_at, daysLeft: null };

  // No row yet means they have not opened it. They are due, with the full
  // window, which only starts once the record exists.
  const dueAt = row?.due_at || null;
  if (!dueAt) return { status: "due", dueAt: null, daysLeft: BIODATA_WINDOW_DAYS };

  const remaining = new Date(dueAt).getTime() - Date.now();
  const daysLeft = Math.ceil(remaining / 86_400_000);
  return { status: remaining <= 0 ? "overdue" : "due", dueAt, daysLeft: Math.max(daysLeft, 0) };
}

export type BiodataSummary = {
  team_member_id: string;
  full_name: string;
  email: string | null;
  job_title: string | null;
  status: "submitted" | "due" | "overdue" | "not_started";
  due_at: string | null;
  submitted_at: string | null;
  missing_count: number;
};

/**
 * Everyone, with where they stand. The point of the admin page is the people
 * who have not done it, so somebody who has never opened it has to appear
 * rather than simply be absent.
 */
export async function listBiodataStanding(): Promise<BiodataSummary[]> {
  const rows = await glashQuery<Record<string, unknown>>(
    `select m.id as team_member_id, m.full_name, m.email, m.role_title,
            to_char(m.date_of_birth, 'YYYY-MM-DD') as date_of_birth,
            m.bank_name, m.account_name as bank_account_name, m.account_number as bank_account_number,
            b.status, b.due_at, b.submitted_at, b.place_of_birth, b.village, b.lga,
            b.state_of_origin, b.nationality, b.home_address, b.personal_phone,
            b.id_type, b.id_number, b.referees, b.emergency_contacts, b.allergies,
            b.health_notes, b.passport_path, b.signature_path, b.signature_source,
            b.bank_confirmed_at, b.bank_locked
       from public.team_members m
       left join public.team_biodata b on b.team_member_id = m.id
      where coalesce(m.is_active, true) = true
      order by m.full_name asc`,
  );
  const now = Date.now();
  return rows.map((row) => {
    const record = shape(row, String(row.team_member_id));
    const submitted = row.status === "submitted";
    const dueAt = row.due_at ? String(row.due_at) : null;
    const overdue = Boolean(dueAt) && new Date(dueAt as string).getTime() <= now;
    return {
      team_member_id: String(row.team_member_id),
      full_name: String(row.full_name || "Unnamed"),
      email: row.email ? String(row.email) : null,
      job_title: row.role_title ? String(row.role_title) : null,
      status: submitted ? "submitted" : !row.status ? "not_started" : overdue ? "overdue" : "due",
      due_at: dueAt,
      submitted_at: row.submitted_at ? String(row.submitted_at) : null,
      missing_count: submitted ? 0 : missingFrom(record).length,
    };
  });
}

/** One person's whole record, for personnel. */
export async function readBiodataFor(teamMemberId: string): Promise<Biodata | null> {
  const row = await glashMaybeOne<Record<string, unknown>>(
    `${JOINED_SELECT} where b.team_member_id = $1`,
    [teamMemberId],
  );
  return row ? shape(row, teamMemberId) : null;
}

/**
 * Hides the bank account from a reader who is not a finance officer.
 *
 * The last four digits stay, because personnel genuinely need to tell two
 * accounts apart without being able to read either in full.
 */
export function withoutBankAccess(record: Biodata): Biodata {
  const number = record.bank_account_number;
  return {
    ...record,
    bank_account_number: number ? `${"*".repeat(Math.max(number.length - 4, 0))}${number.slice(-4)}` : null,
  };
}

/**
 * Lifts the lock on the account details, and records that it happened.
 *
 * The lock is only worth having if taking it off leaves a mark. The details
 * as they stood are copied into the audit row first, so a change made
 * afterwards can be seen for what it is.
 */
export async function unlockBankDetails(input: {
  teamMemberId: string;
  actor: string;
  reason: string;
}): Promise<{ ok: boolean; error?: string }> {
  const current = await glashMaybeOne<{
    bank_locked: boolean; bank_name: string | null; account_name: string | null; account_number: string | null;
  }>(
    `select b.bank_locked, m.bank_name, m.account_name, m.account_number
       from public.team_biodata b
       join public.team_members m on m.id = b.team_member_id
      where b.team_member_id = $1`,
    [input.teamMemberId],
  );
  if (!current) return { ok: false, error: "This team member has no biodata record yet." };
  if (!current.bank_locked) return { ok: false, error: "These account details are not locked." };

  await glashQuery(
    `insert into public.team_biodata_bank_unlocks
       (team_member_id, unlocked_by, reason, previous_bank_name, previous_account_name, previous_account_number)
     values ($1, $2, $3, $4, $5, $6)`,
    [
      input.teamMemberId,
      input.actor.slice(0, 200),
      text(input.reason, 500),
      current.bank_name,
      current.account_name,
      current.account_number,
    ],
  );
  await glashQuery(
    `update public.team_biodata
        set bank_locked = false, bank_confirmed_at = null, updated_at = now()
      where team_member_id = $1`,
    [input.teamMemberId],
  );
  return { ok: true };
}

/** Who has opened these account details back up, most recent first. */
export async function bankUnlockHistory(teamMemberId: string) {
  return glashQuery<{ unlocked_by: string; reason: string | null; created_at: string }>(
    `select unlocked_by, reason, created_at
       from public.team_biodata_bank_unlocks
      where team_member_id = $1 order by created_at desc limit 25`,
    [teamMemberId],
  );
}
