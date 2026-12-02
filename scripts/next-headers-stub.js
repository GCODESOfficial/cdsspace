// Stands in for next/headers when a module graph is bundled for a test.
// Nothing under test runs inside a request, so asking for one is a mistake
// worth failing loudly rather than answering with an empty object.
export function cookies() { throw new Error("cookies() is not available in this test."); }
export function headers() { throw new Error("headers() is not available in this test."); }
export function draftMode() { throw new Error("draftMode() is not available in this test."); }
