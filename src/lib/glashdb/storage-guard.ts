/**
 * The gate every stored object key has to pass.
 *
 * An uploaded file is checked hard for what is inside it: the magic bytes, the
 * malware scan, the active-content and trailing-payload checks. None of that
 * says anything about *where* it is written. The object key is assembled from
 * things the uploader influences - a file name, a folder from a dropped
 * directory, an id taken off the request - and a key is just a string until
 * something refuses a bad one. A key that climbs out of its own prefix is how
 * a chat attachment ends up written over an HR personnel file, or how a
 * client's document is read back from another client's folder.
 *
 * So this is enforced in one place rather than at fifty call sites. It wraps
 * the storage client itself, which means a route added next year is covered
 * without anybody remembering to call anything: there is no unguarded path to
 * the bucket left to use.
 *
 * What it refuses, and why each one matters:
 *
 *  - `..` or `.` as a segment, in any encoding, which is the traversal itself
 *  - a leading `/`, which some backends read as an absolute path
 *  - a backslash, because `a\..\b` normalises to a climb on some systems
 *  - empty segments from `//`, which collapse and shift what the prefix means
 *  - NUL and control characters, which truncate a key inside a C string
 *  - `://`, so a key can never be mistaken for a URL to fetch
 *  - an unreasonable length or depth, which is how a key is smuggled past a
 *    prefix check that only looks at the start of the string
 *  - a bucket that is not one of ours
 *
 * It does not try to decide who may write where; that is the caller's job and
 * the database's. It guarantees only that a key means what it looks like it
 * means, so that the prefix a caller chose is the prefix the object lands in.
 */

export class StoragePathError extends Error {
  status = 400;
  constructor(message: string) {
    super(message);
    this.name = "StoragePathError";
  }
}

/** Every bucket this product owns. A key for anything else is a mistake. */
export const KNOWN_BUCKETS = new Set([
  "ai-training-docs", "applications", "bank-statements", "banners",
  "brand-identity-deliveries", "chat-attachments", "client-brand-assets", "task-attachments",
  "client-deliverables", "client-drives", "consultation-uploads",
  "create-private-assets", "deals-assets", "equipment-private",
  "executive-board", "hr-personnel", "intelligence-documents", "media",
  "payment-proofs", "portfolio-designs", "sales-commerce",
  "sales-mailing-images", "secure-form-uploads", "team-avatars",
  "team-compliance", "team-documents", "team-report-attachments",
  "team-signatures", "testimonials", "tutorial-private-assets",
  "work-tracking-screenshots",
]);

const MAX_KEY_LENGTH = 1024;
const MAX_SEGMENTS = 32;
const MAX_SEGMENT_LENGTH = 255;

/**
 * The key as the storage backend will finally read it.
 *
 * Percent-encoding has to come off before anything is judged, and not only
 * one layer of it: `%252e` survives a single decode as `%2e`. Three rounds is
 * past anything a real file name needs and short of a loop.
 *
 * A malformed escape cannot be decoded at all, and a key nobody can agree on
 * the meaning of is exactly the kind that gets read differently by two
 * systems, so it is refused rather than guessed at.
 */
function fullyDecoded(key: string) {
  let decoded = key;
  for (let round = 0; round < 3; round += 1) {
    let next: string;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      throw new StoragePathError("That file path is not a valid storage location.");
    }
    if (next === decoded) break;
    decoded = next;
  }
  return decoded;
}

/**
 * Checks one object key. Returns it unchanged so it can be used inline;
 * nothing is silently rewritten, because a key quietly corrected is a key
 * nobody notices was wrong.
 */
export function assertSafeStorageKey(key: unknown, context = "file"): string {
  if (typeof key !== "string" || !key.length) {
    throw new StoragePathError(`A storage ${context} path is required.`);
  }
  if (key.length > MAX_KEY_LENGTH) {
    throw new StoragePathError(`That ${context} path is too long.`);
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(key)) {
    throw new StoragePathError(`That ${context} path contains characters that are not allowed.`);
  }
  if (key.includes("\\")) {
    throw new StoragePathError(`That ${context} path contains a backslash, which is not allowed.`);
  }
  if (key.startsWith("/")) {
    throw new StoragePathError(`That ${context} path must be relative to its bucket.`);
  }
  if (key.includes("://")) {
    throw new StoragePathError(`That ${context} path looks like a URL, not a stored file.`);
  }

  const segments = key.split("/");
  const decoded = fullyDecoded(key);
  const decodedSegments = decoded.split("/");

  // An encoded separator is the one that slips past a per-segment check:
  // `a/..%2fb` is a single segment until it is decoded, and then it is three.
  // Comparing the counts is what catches it, whatever the escape was.
  if (decodedSegments.length !== segments.length || decoded.includes("\\")) {
    throw new StoragePathError(`That ${context} path hides a folder separator, which is not allowed.`);
  }
  if (decoded.startsWith("/")) {
    throw new StoragePathError(`That ${context} path must be relative to its bucket.`);
  }
  if (segments.length > MAX_SEGMENTS) {
    throw new StoragePathError(`That ${context} path is nested too deeply.`);
  }
  for (const [index, segment] of segments.entries()) {
    if (!segment.length) {
      throw new StoragePathError(`That ${context} path has an empty folder name.`);
    }
    if (segment.length > MAX_SEGMENT_LENGTH) {
      throw new StoragePathError(`A folder or file name in that ${context} path is too long.`);
    }
    const plain = decodedSegments[index];
    if (plain === "." || plain === "..") {
      throw new StoragePathError(`That ${context} path tries to leave its folder, which is not allowed.`);
    }
  }
  return key;
}

/**
 * The same check for a listing prefix.
 *
 * A prefix is not a key: the empty string means "everything in the bucket",
 * and a folder is normally written with a trailing slash. Both are ordinary
 * here and neither is a way out of the bucket, so the slash is set aside
 * before the key rules are applied and the caller gets its own string back
 * untouched.
 */
export function assertSafeStoragePrefix(prefix: unknown): string {
  if (prefix === undefined || prefix === null || prefix === "") return "";
  if (typeof prefix !== "string") {
    throw new StoragePathError("That folder path is not valid.");
  }
  const withoutTrailingSlash = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  if (!withoutTrailingSlash) return prefix;
  assertSafeStorageKey(withoutTrailingSlash, "folder");
  return prefix;
}

export function assertKnownBucket(bucket: unknown): string {
  if (typeof bucket !== "string" || !KNOWN_BUCKETS.has(bucket)) {
    throw new StoragePathError("That storage area does not exist.");
  }
  return bucket;
}

/** Which argument of each storage method is an object key. */
const KEY_AT: Record<string, number> = {
  upload: 0, uploadToSignedUrl: 0, update: 0, download: 0,
  getPublicUrl: 0, createSignedUrl: 0, createSignedUploadUrl: 0,
  copy: 0, move: 0, info: 0, exists: 0,
};
/** Methods taking a list of keys instead of one. */
const KEY_LIST_AT: Record<string, number> = { remove: 0, createSignedUrls: 0 };
/** Methods whose second argument is a destination key. */
const SECOND_KEY: Record<string, number> = { copy: 1, move: 1 };

type StorageLike = { from: (bucket: string) => Record<string, unknown> };

/**
 * Wraps a storage client so every key it is handed is checked first.
 *
 * The wrapper is deliberately thin: it validates, then calls straight through
 * to the real client. Anything it does not know about is passed along
 * untouched, so a method added by the SDK keeps working rather than silently
 * disappearing.
 */
export function guardStorage<T extends StorageLike>(storage: T): T {
  const from = (bucket: string) => {
    assertKnownBucket(bucket);
    const target = storage.from(bucket);
    return new Proxy(target, {
      get(object, property, receiver) {
        const value = Reflect.get(object, property, receiver);
        if (typeof value !== "function" || typeof property !== "string") return value;
        const single = KEY_AT[property];
        const many = KEY_LIST_AT[property];
        const second = SECOND_KEY[property];
        const listing = property === "list";
        if (single === undefined && many === undefined && !listing) return value.bind(object);

        return (...args: unknown[]) => {
          if (listing) {
            if (args.length) args[0] = assertSafeStoragePrefix(args[0]);
          } else if (many !== undefined) {
            const keys = args[many];
            if (!Array.isArray(keys)) throw new StoragePathError("A list of file paths is required.");
            keys.forEach((entry) => assertSafeStorageKey(entry));
          } else {
            assertSafeStorageKey(args[single]);
            if (second !== undefined) assertSafeStorageKey(args[second], "destination");
          }
          return value.apply(object, args);
        };
      },
    });
  };
  return new Proxy(storage, {
    get(object, property, receiver) {
      if (property === "from") return from;
      const value = Reflect.get(object, property, receiver);
      return typeof value === "function" ? value.bind(object) : value;
    },
  }) as T;
}
