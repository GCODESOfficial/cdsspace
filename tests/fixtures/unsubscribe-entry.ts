// Test entry point: the unsubscribe link, its signature and its footer. The
// suppression list itself needs a database, so it is not imported here.
export {
  normalizeEmail, unsubscribeToken, verifyUnsubscribeToken, unsubscribeUrl,
  unsubscribeFooterHtml, unsubscribeHeaders,
} from "@/lib/email-unsubscribe-link";
