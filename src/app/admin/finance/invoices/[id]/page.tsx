'use client';

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useEffect, useState, use } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Banknote, BellRing, Copy, Download, Trash2, ExternalLink, Truck, Rocket, Zap, Clock as ClockIcon, Check, Pencil, History, RotateCcw, Loader2, Mail, Lock } from "lucide-react";
import { UniversalShareButton } from "@/components/share/UniversalShareButton";
import FinanceShell, { glassCard } from "@/components/finance/FinanceShell";
import InvoiceDocument from "@/components/finance/InvoiceDocument";
import { DELIVERY_SPEEDS, formatMoney, type DeliverySpeed, type FinanceBankAccount, type FinanceInvoice, type FinanceInvoiceItem, type FinanceInvoicePayment, type FinanceReceipt, type InvoicePaymentSubmission } from "@/lib/finance/types";
import { buildInvoiceShareMessage } from "@/lib/finance/share";
import DeliverySurchargeModal from "@/components/finance/DeliverySurchargeModal";
import CreateProjectFromInvoiceModal, { type InvoiceForProject } from "@/components/finance/CreateProjectFromInvoiceModal";
import { appAlert, appConfirm, appToast, appPrompt } from "@/lib/app-notify";
import RecordInvoicePaymentModal from "@/components/finance/RecordInvoicePaymentModal";

interface VersionRow {
  id: string;
  action: string;
  actor_name: string;
  resource_label: string | null;
  created_at: string;
  before_data?: { invoice?: unknown };
  metadata: Record<string, unknown> | null;
}

interface PaymentReminderRow {
  id: string;
  sent_by: string;
  chat_sent_at: string | null;
  email_to: string | null;
  email_sent_at: string | null;
  email_error: string | null;
  created_at: string;
}

const VERSION_ACTION_LABELS: Record<string, string> = {
  "invoice.create": "Created invoice",
  "invoice.draft_saved": "Autosaved invoice draft",
  "invoice.update": "Updated invoice",
  "invoice.send": "Marked as sent",
  "invoice.mark_paid": "Marked as paid",
  "invoice.surcharge": "Added delivery surcharge",
  "invoice.restore_version": "Restored version",
  "invoice.delete": "Deleted invoice",
};

function versionActionLabel(action: string) {
  return VERSION_ACTION_LABELS[action] ?? action.replace(/\./g, " ");
}

export default function InvoiceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const router = useRouter();
  const { id } = use(params);
  const [invoice, setInvoice] = useState<FinanceInvoice | null>(null);
  const [items, setItems] = useState<FinanceInvoiceItem[]>([]);
  // The accounts a client can actually pay into, read from Sales settings. The
  // preview used to fall back to a hard-coded naira pair, so a dollar invoice
  // claimed no account was listed while one was configured.
  const [bankAccounts, setBankAccounts] = useState<FinanceBankAccount[] | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  const [savedTerms, setSavedTerms] = useState(false);
  const [pendingSpeed, setPendingSpeed] = useState<DeliverySpeed | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [projectPrompt, setProjectPrompt] = useState<InvoiceForProject | null>(null);
  const [versions, setVersions] = useState<VersionRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [restoringVersionId, setRestoringVersionId] = useState<string | null>(null);
  const [emailing, setEmailing] = useState(false);
  const [bannerOrder, setBannerOrder] = useState<{ id: string; is_custom: boolean } | null>(null);
  const [paymentSubmissions, setPaymentSubmissions] = useState<InvoicePaymentSubmission[]>([]);
  const [receipt, setReceipt] = useState<FinanceReceipt | null>(null);
  const [reviewingPayment, setReviewingPayment] = useState<string | null>(null);
  const [paymentReminders, setPaymentReminders] = useState<PaymentReminderRow[]>([]);
  const [sendingReminder, setSendingReminder] = useState(false);
  const [payments, setPayments] = useState<FinanceInvoicePayment[]>([]);
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [isSuperAdmin, setIsSuperAdmin] = useState(false);
  // A paid invoice is a settled record. The API enforces the same rule.
  const locked = invoice?.status === "paid" && !isSuperAdmin;

  const onSpeedClick = (value: DeliverySpeed) => {
    if (locked || invoice?.delivery_speed === value) return;
    if (value === "standard") {
      patchInvoice({ delivery_speed: "standard" });
      return;
    }
    setPendingSpeed(value);
  };

  const confirmSurcharge = async ({ amount, note }: { amount: number; note: string }) => {
    if (!pendingSpeed) return;
    await fetch(`/api/admin/finance/invoices/${id}/surcharge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount, note }),
    });
    await fetch(`/api/admin/finance/invoices/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ delivery_speed: pendingSpeed }),
    });
    setPendingSpeed(null);
    load();
  };

  const load = async () => {
    setLoadError(null);
    try {
      const r = await fetch(`/api/admin/finance/invoices/${id}`);
      if (!r.ok) {
        let msg = `Couldn't load invoice (${r.status}).`;
        try {
          const d = await r.json();
          if (d?.error) msg = d.error;
        } catch {}
        setLoadError(msg);
        return;
      }
      const d = await r.json();
      if (!d?.invoice) {
        setLoadError("Invoice not found.");
        return;
      }
      setInvoice(d.invoice);
      setItems(d.items ?? []);
      setBannerOrder(d.bannerOrder ?? null);
      setPaymentSubmissions(d.paymentSubmissions ?? []);
      setPaymentReminders(d.paymentReminders ?? []);
      setPayments(d.payments ?? []);
      setReceipt(d.receipt ?? null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Network error");
    }
  };
  useEffect(() => { load(); }, [id]);
  useEffect(() => {
    fetch("/api/admin-check", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => setIsSuperAdmin(data?.role === "super_admin"))
      .catch(() => undefined);
  }, []);

  // Matched to the invoice's own currency, the same rule the client's copy of
  // the invoice follows, so the preview and the sent document agree.
  useEffect(() => {
    const currency = invoice?.currency;
    if (!currency) return;
    let cancelled = false;
    // The admin settings endpoint, not the client one: this page is reached
    // with an admin session, and the client endpoint would simply refuse it.
    fetch("/api/admin/sales-settings", { cache: "no-store", credentials: "include" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        const accounts: FinanceBankAccount[] = (data.bankAccounts || [])
          .filter((account: FinanceBankAccount & { active?: boolean }) =>
            account.currency === currency && account.active !== false);
        setBankAccounts(accounts);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [invoice?.currency]);

  const loadVersions = async () => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const r = await fetch(`/api/admin/finance/invoices/${id}/versions`, { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) {
        setHistoryError(d?.error || "Couldn't load edit history.");
        setVersions([]);
        return;
      }
      setVersions(Array.isArray(d.versions) ? d.versions : []);
    } catch (e) {
      setHistoryError(e instanceof Error ? e.message : "Couldn't load edit history.");
      setVersions([]);
    } finally {
      setHistoryLoading(false);
    }
  };

  const toggleHistory = () => {
    setHistoryOpen((open) => {
      const next = !open;
      if (next && versions.length === 0 && !historyLoading) void loadVersions();
      return next;
    });
  };

  const restoreVersion = async (version: VersionRow) => {
    if (!(await appConfirm(`Restore the invoice to the version before "${versionActionLabel(version.action)}"?`))) return;
    setRestoringVersionId(version.id);
    try {
      const r = await fetch(`/api/admin/finance/invoices/${id}/versions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version_id: version.id }),
      });
      const d = await r.json();
      if (!r.ok) {
        appAlert(d?.error || "Couldn't restore that version.");
        return;
      }
      setInvoice(d.invoice);
      setItems(d.items ?? []);
      await loadVersions();
      appAlert("Invoice restored.");
    } catch (e) {
      appAlert(e instanceof Error ? e.message : "Couldn't restore that version.");
    } finally {
      setRestoringVersionId(null);
    }
  };

  const updateStatus = async (status: string) => {
    if (status === "paid") {
      setPaymentModalOpen(true);
      return;
    }
    const response = await fetch(`/api/admin/finance/invoices/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      appAlert(data.error || "The invoice status could not be updated.");
      await load();
      return;
    }
    await load();
    // Offer to create a project once it's settled (unless already linked).
    if (status === "paid" && invoice && !(invoice as { project_id?: string | null }).project_id) {
      setProjectPrompt(invoice as unknown as InvoiceForProject);
    }
  };

  const reviewPayment = async (submission: InvoicePaymentSubmission, action: "confirm" | "reject") => {
    if (action === "confirm" && !(await appConfirm(`Confirm ${formatMoney(submission.amount, submission.currency)} as received? The invoice balance will update automatically.`))) return;
    if (action === "reject" && !(await appConfirm("Reject this transfer submission? The invoice will remain unpaid."))) return;
    setReviewingPayment(submission.id);
    try {
      const response = await fetch(`/api/admin/finance/invoices/${id}/payment/${submission.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Payment review failed.");
      await load();
      appToast({ message: action === "confirm" ? (data.invoice?.status === "paid" ? "Payment confirmed and receipt issued." : "Part payment confirmed and balance updated.") : "Payment submission rejected.", kind: "success" });
    } catch (reason) {
      appAlert(reason instanceof Error ? reason.message : "Payment review failed.");
    } finally {
      setReviewingPayment(null);
    }
  };

  const patchInvoice = async (patch: Partial<FinanceInvoice>) => {
    if (locked) return;
    setInvoice((prev) => (prev ? { ...prev, ...patch } : prev));
    const response = await fetch(`/api/admin/finance/invoices/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      appAlert(data.error || "The invoice could not be updated.");
      await load();
      return;
    }
    setSavedTerms(true);
    setTimeout(() => setSavedTerms(false), 1500);
  };

  /**
   * Archives the invoice.
   *
   * The server requires a reason of at least five characters and keeps the
   * record rather than destroying it. This used to send no body at all, so
   * every attempt was refused for a missing reason and the refusal was
   * discarded, which left the button looking dead.
   */
  const remove = async () => {
    const reason = await appPrompt({
      title: "Archive this invoice",
      message: "Why is it being archived? At least five characters, and the reason stays in the audit log. The invoice is kept and leaves the financial records.",
      confirmLabel: "Archive invoice",
    });
    if (reason === null) return;
    if (reason.trim().length < 5) return void appAlert("Give a reason of at least five characters so the audit log explains this later.");
    const r = await fetch(`/api/admin/finance/invoices/${id}`, {
      method: "DELETE",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: reason.trim() }),
    });
    const payload = await r.json().catch(() => ({}));
    if (!r.ok) return void appAlert(payload.error || "This invoice could not be archived.");
    appToast({ message: "Invoice archived and removed from the financial records.", kind: "success" });
    router.push("/admin/finance/invoices");
  };

  const publicUrl = invoice ? `${typeof window !== "undefined" ? window.location.origin : ""}/invoice/${invoice.public_token}` : "";
  const shareMessage = invoice ? buildInvoiceShareMessage(invoice.invoice_number, publicUrl) : publicUrl;
  const invoiceCanBeSent = Boolean(
    invoice
      && invoice.status !== "cancelled"
      && Number(invoice.total) > 0
      && items.some((item) => Boolean(item.name?.trim()) && Number(item.quantity) > 0),
  );

  const copyLink = () => {
    navigator.clipboard.writeText(shareMessage);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const sendViaEmail = async () => {
    if (!invoice) return;
    const to = await appPrompt({
      title: "Email invoice",
      message: `Send ${invoice.invoice_number} to:`,
      defaultValue: invoice.client_email || "",
      placeholder: "client@email.com",
      inputType: "email",
      confirmLabel: "Send",
    });
    if (!to || !to.trim()) return;
    setEmailing(true);
    try {
      const r = await fetch("/api/admin/finance/share", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "invoice", id, to: to.trim() }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error || "Failed to send");
      appToast({ message: `Invoice emailed to ${j.to}`, kind: "success" });
      await load();
    } catch (e) {
      appAlert(e instanceof Error ? e.message : "Could not send the email");
    } finally {
      setEmailing(false);
    }
  };

  const sendPaymentReminder = async () => {
    if (!invoice) return;
    if (!(await appConfirm(`Send ${invoice.client_name} a payment reminder for ${invoice.invoice_number} by client chat and email?`))) return;
    setSendingReminder(true);
    try {
      const response = await fetch(`/api/admin/finance/invoices/${id}/reminder`, { method: "POST" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not send the payment reminder.");
      await load();
      const channels = [data.chat_sent ? "client chat" : null, data.email_sent ? "email" : null].filter(Boolean).join(" and ");
      appToast({ message: `Payment reminder sent by ${channels || "the available channel"}.`, kind: "success" });
      if (data.warning) appAlert(`The chat reminder was sent, but email delivery reported: ${data.warning}`);
    } catch (reason) {
      appAlert(reason instanceof Error ? reason.message : "Could not send the payment reminder.");
    } finally {
      setSendingReminder(false);
    }
  };

  if (loadError) {
    return (
      <FinanceShell title="Invoice" back={{ href: "/admin/finance/invoices", label: "Invoices" }}>
        <div className={`${glassCard} p-8`}>
          <h3 className="text-lg font-semibold text-gray-900 mb-2">Couldn&apos;t open this invoice</h3>
          <p className="text-gray-600 text-sm mb-4">{loadError}</p>
          <div className="flex gap-2">
            <Button onClick={load} className="h-10 px-4 rounded-xl">Retry</Button>
            <Button
              variant="outline"
              onClick={() => (router.push("/admin/finance/invoices"))}
              className="h-10 px-4 rounded-xl"
            >
              Back to invoices
            </Button>
          </div>
        </div>
      </FinanceShell>
    );
  }

  if (!invoice) {
    return <FinanceShell title="Loading…"><div className={`${glassCard} p-10 text-gray-500`}>Loading invoice…</div></FinanceShell>;
  }

  return (
    <FinanceShell
      title={invoice.invoice_number}
      subtitle={invoice.client_name}
      back={{ href: "/admin/finance/invoices", label: "Invoices" }}
      actions={
        <>
          {["sent", "partially_paid", "overdue"].includes(invoice.status) && (
            <Button variant="outline" className="h-11 rounded-xl px-4" onClick={sendPaymentReminder} disabled={sendingReminder}>
              {sendingReminder ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <BellRing className="mr-1.5 h-4 w-4" />} Remind payment
            </Button>
          )}
          {locked && (
            <span className="inline-flex h-11 items-center gap-1.5 rounded-xl bg-emerald-50 px-3 text-xs font-semibold text-emerald-700" title="Only a super admin can edit a paid invoice">
              <Lock className="h-3.5 w-3.5" /> Paid and locked
            </span>
          )}
          <Select value={invoice.status} onValueChange={updateStatus} disabled={locked}>
            <SelectTrigger className="h-11 w-36 rounded-xl"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="draft">Draft</SelectItem>
              <SelectItem value="sent">Sent</SelectItem>
              <SelectItem value="partially_paid" disabled>Partially paid (calculated)</SelectItem>
              <SelectItem value="paid">Paid</SelectItem>
              <SelectItem value="overdue">Overdue</SelectItem>
              <SelectItem value="cancelled">Cancelled</SelectItem>
            </SelectContent>
          </Select>
          {invoice.status !== "paid" && invoice.status !== "cancelled" && (
            <Button className="h-11 rounded-xl bg-[#0A4FE8] px-4 text-white" onClick={() => setPaymentModalOpen(true)}>
              <Banknote className="mr-1.5 h-4 w-4" /> Record payment
            </Button>
          )}
          {!locked && (
            <Button variant="outline" className="h-11 px-4 rounded-xl" onClick={() => router.push(`/admin/finance/invoices/new?draft=${id}`)}>
              <Pencil className="w-4 h-4 mr-1.5" /> Edit
            </Button>
          )}
          <Button variant="outline" className="h-11 px-4 rounded-xl" onClick={toggleHistory}>
            <History className="w-4 h-4 mr-1.5" /> History
          </Button>
          <Button
            variant="outline"
            className="h-11 px-4 rounded-xl"
            onClick={async () => { if (invoice) { const { exportInvoiceToPdf } = await import("@/lib/invoice-pdf"); exportInvoiceToPdf(invoice, items); } }}
          >
            <Download className="w-4 h-4 mr-1.5" /> PDF
          </Button>
          {!locked && <Button variant="outline" className="h-11 px-4 rounded-xl" onClick={remove}><Trash2 className="w-4 h-4 text-red-600" /></Button>}
        </>
      }
    >
      <div className={`${glassCard} p-5 mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between`}>
        <div className="min-w-0 flex-1">
          <div className="text-[10px] text-gray-500 mb-1">Public share link</div>
          <div className="text-sm font-mono text-gray-700 truncate">{publicUrl}</div>
        </div>
        <div className="flex flex-wrap gap-2 items-center">
          <Button
            variant="outline"
            size="sm"
            className="rounded-lg"
            onClick={sendViaEmail}
            disabled={emailing || !invoiceCanBeSent}
            title={invoiceCanBeSent ? "Email the saved invoice" : "Complete and save the invoice before emailing it"}
          >
            {emailing ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Mail className="w-4 h-4 mr-1" />}Email
          </Button>
          <Button variant="outline" size="sm" className="rounded-lg" onClick={copyLink} disabled={!invoiceCanBeSent} title={invoiceCanBeSent ? "Copy the saved invoice link" : "Complete and save the invoice before sharing it"}><Copy className="w-4 h-4 mr-1" />{copied ? "Copied" : "Copy"}</Button>
          <Link href={publicUrl} target="_blank" rel="noopener noreferrer">
            <Button variant="outline" size="sm" className="rounded-lg"><ExternalLink className="w-4 h-4 mr-1" />Open</Button>
          </Link>
          <UniversalShareButton title={`Invoice ${invoice.invoice_number}`} text={shareMessage} url={publicUrl} disabled={!invoiceCanBeSent} className="min-h-10 rounded-lg px-3" />
        </div>
      </div>

      {Number(invoice.amount_paid || 0) > 0 && (
        <section className={`${glassCard} mb-6 p-5`}>
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div><h3 className="font-semibold text-[#0D1B39]">Payment progress</h3><p className="mt-1 text-xs text-gray-500">Every confirmed payment contributes to this invoice balance.</p></div>
            <span className="rounded-full bg-blue-50 px-3 py-1.5 text-xs font-bold text-[#0A4FE8]">{Number(invoice.payment_percentage || 0).toFixed(0)}% paid</span>
          </div>
          <div className="mt-4 h-2.5 overflow-hidden rounded-full bg-gray-100"><div className="h-full rounded-full bg-[#0A4FE8]" style={{ width: `${Math.min(100, Number(invoice.payment_percentage || 0))}%` }} /></div>
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3 text-center">
            <div className="rounded-xl bg-gray-50 p-3"><p className="text-[10px] text-gray-500">Invoice total</p><p className="mt-1 text-sm font-bold text-[#0D1B39]">{formatMoney(invoice.total, invoice.currency)}</p></div>
            <div className="rounded-xl bg-emerald-50 p-3"><p className="text-[10px] text-emerald-700">Amount paid</p><p className="mt-1 text-sm font-bold text-emerald-800">{formatMoney(invoice.amount_paid, invoice.currency)}</p></div>
            <div className="rounded-xl bg-amber-50 p-3"><p className="text-[10px] text-amber-700">Balance due</p><p className="mt-1 text-sm font-bold text-amber-800">{formatMoney(invoice.balance_due, invoice.currency)}</p></div>
          </div>
          {payments.length > 0 && (
            <div className="mt-4 divide-y divide-gray-100 rounded-xl border border-gray-100">
              {payments.map((payment) => (
                <div key={payment.id} className="flex flex-col gap-1 px-4 py-3 text-xs sm:flex-row sm:items-center sm:justify-between">
                  <div><span className="font-bold text-[#0D1B39]">{formatMoney(payment.amount, payment.currency)}</span><span className="text-gray-500"> · {new Date(`${payment.paid_on}T12:00:00`).toLocaleDateString()}</span></div>
                  <div className="text-gray-500">{payment.payment_method.replace(/_/g, " ")}{payment.payment_reference ? ` · ${payment.payment_reference}` : ""}{payment.recorded_by ? ` · ${payment.recorded_by}` : ""}</div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {paymentReminders.length > 0 && (
        <section id="payment-verification" className={`${glassCard} mb-6 scroll-mt-24 p-5`}>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="flex items-center gap-2 font-semibold text-gray-900"><BellRing className="h-4 w-4 text-blue-600" />Payment reminders</h3>
              <p className="mt-1 text-xs text-gray-500">Every reminder is retained with its sender, delivery channels, date, and time.</p>
            </div>
            <span className="rounded-full bg-blue-50 px-3 py-1 text-[11px] font-bold text-blue-700">{paymentReminders.length} sent</span>
          </div>
          <div className="mt-4 divide-y divide-gray-100 rounded-xl border border-gray-100 bg-white/70">
            {paymentReminders.slice(0, 5).map((reminder) => (
              <div key={reminder.id} className="flex flex-col gap-1 px-4 py-3 text-xs sm:flex-row sm:items-center sm:justify-between">
                <div><span className="font-bold text-[#0D1B39]">{reminder.sent_by}</span><span className="text-gray-500"> · {new Date(reminder.created_at).toLocaleString()}</span></div>
                <div className="text-gray-500">{reminder.chat_sent_at ? "Chat sent" : "No client chat"} · {reminder.email_sent_at ? `Email sent to ${reminder.email_to}` : reminder.email_error ? "Email failed" : "No email"}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {historyOpen && (
        <div className={`${glassCard} p-5 mb-6`}>
          <div className="flex flex-col gap-3 mb-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="font-semibold text-gray-900">Edit history</h3>
              <p className="text-xs text-gray-500 mt-0.5">Shared activity for admins with invoice access.</p>
            </div>
            <Button variant="outline" size="sm" className="rounded-lg" onClick={loadVersions} disabled={historyLoading}>
              {historyLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : "Refresh"}
            </Button>
          </div>
          {historyLoading ? (
            <div className="py-8 flex justify-center text-gray-400">
              <Loader2 className="w-5 h-5 animate-spin" />
            </div>
          ) : historyError ? (
            <p className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-xl px-4 py-3">{historyError}</p>
          ) : versions.length === 0 ? (
            <p className="text-sm text-gray-500 bg-white/60 rounded-xl px-4 py-4">No saved versions yet.</p>
          ) : (
            <div className="divide-y divide-gray-100 rounded-xl overflow-hidden border border-white/70 bg-white/60">
              {versions.map((version) => {
                const canRestore = Boolean(version.before_data?.invoice);
                return (
                  <div key={version.id} className="p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-gray-900">{versionActionLabel(version.action)}</p>
                      <p className="text-xs text-gray-500 mt-0.5">
                        {version.actor_name || "System"} · {new Date(version.created_at).toLocaleString()}
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      className="rounded-lg shrink-0"
                      disabled={locked || !canRestore || restoringVersionId === version.id}
                      onClick={() => restoreVersion(version)}
                    >
                      {restoringVersionId === version.id ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : canRestore ? (
                        <>
                          <RotateCcw className="w-4 h-4 mr-1.5" /> Restore
                        </>
                      ) : (
                        "No restore"
                      )}
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {(paymentSubmissions.length > 0 || receipt) && (
        <section className={`${glassCard} mb-6 p-5`}>
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"><div className="min-w-0 flex-1"><h3 className="flex items-center gap-2 font-semibold text-gray-900"><Banknote className="h-4 w-4 text-blue-600" />Payment review</h3><p className="mt-1 text-xs text-gray-500">Only admins with payment confirmation clearance can approve a transfer and start linked work.</p></div>{receipt && <Link href={`/receipt/${receipt.public_token}`} target="_blank" rel="noreferrer" className="rounded-lg bg-emerald-50 px-3 py-2 text-[11px] font-bold text-emerald-700">Open receipt</Link>}</div>
          <div className="space-y-3">{paymentSubmissions.map((submission) => <div key={submission.id} className="rounded-2xl border border-slate-100 bg-white/80 p-4"><div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between"><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><span className={`rounded-full px-2.5 py-1 text-[9px] font-bold capitalize ${submission.status === "confirmed" ? "bg-emerald-50 text-emerald-700" : submission.status === "rejected" ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-700"}`}>{submission.status}</span><span className="text-sm font-black text-[#0D1B39]">{formatMoney(submission.amount, submission.currency)}</span></div><p className="mt-2 text-xs text-slate-500">Submitted {new Date(submission.submitted_at).toLocaleString()}{submission.transfer_reference ? ` · Ref: ${submission.transfer_reference}` : ""}</p>{submission.proof_file_name && <p className="mt-1 text-[11px] font-semibold text-slate-600">Proof: {submission.proof_file_name}</p>}</div><div className="flex shrink-0 flex-wrap gap-2">{submission.proof_url && <a href={submission.proof_url} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center rounded-lg border border-blue-100 px-3 text-[11px] font-bold text-blue-700">View proof</a>}{submission.status === "pending" && submission.method === "paystack" && <span className="inline-flex h-9 items-center rounded-lg bg-blue-50 px-3 text-[11px] font-bold text-blue-700">Awaiting provider verification</span>}{submission.status === "pending" && submission.method !== "paystack" && <><button onClick={() => reviewPayment(submission, "reject")} disabled={reviewingPayment === submission.id} className="h-9 rounded-lg border border-red-100 px-3 text-[11px] font-bold text-red-600">Reject</button><button onClick={() => reviewPayment(submission, "confirm")} disabled={reviewingPayment === submission.id} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-[11px] font-bold text-white disabled:opacity-60">{reviewingPayment === submission.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}Confirm payment</button></>}</div></div></div>)}</div>
        </section>
      )}

      {/* Payment terms & delivery editor */}
      <div className={`${glassCard} p-5 mb-6`}>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <h3 className="font-semibold text-gray-900">Payment terms and delivery</h3>
          {locked && <span className="text-[11px] text-gray-500">Locked because this invoice is paid</span>}
          {savedTerms && (
            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700"><Check className="w-3 h-3" /> Saved</span>
          )}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <Label className="text-[11px] text-gray-500">Payment terms</Label>
            <Input
              className="h-11 rounded-xl mt-1.5"
              defaultValue={invoice.payment_terms || ""}
              disabled={locked}
              onBlur={(e) => patchInvoice({ payment_terms: e.target.value })}
            />
          </div>
          <div>
            <Label className="text-[11px] text-gray-500">Number of revisions</Label>
            <Input
              className="h-11 rounded-xl mt-1.5"
              defaultValue={invoice.revisions_note || ""}
              disabled={locked}
              onBlur={(e) => patchInvoice({ revisions_note: e.target.value })}
            />
          </div>
          <div className="md:col-span-2">
            <Label className="text-[11px] text-gray-500">Service hours</Label>
            <Input
              className="h-11 rounded-xl mt-1.5"
              defaultValue={invoice.working_hours || ""}
              disabled={locked}
              onBlur={(e) => patchInvoice({ working_hours: e.target.value })}
            />
          </div>
          <div className="md:col-span-2">
            <Label className="text-[11px] text-gray-500">Delivery speed</Label>
            <div className="mt-1.5 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2">
              {DELIVERY_SPEEDS.map((s) => {
                const Icon = s.value === "flash" ? Zap : s.value === "super_express" ? Rocket : s.value === "express" ? ClockIcon : Truck;
                const active = (invoice.delivery_speed || "standard") === s.value;
                return (
                  <button
                    key={s.value}
                    type="button"
                    onClick={() => onSpeedClick(s.value as DeliverySpeed)}
                    disabled={locked}
                    className={`p-3 rounded-xl text-left transition border ${
                      active
                        ? "bg-[#0A4FE8] text-white border-transparent shadow-lg shadow-blue-600/30"
                        : "bg-white/70 text-gray-700 border-white/80 hover:bg-white"
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <Icon className="w-3.5 h-3.5" />
                      <span className="text-[12.5px] font-semibold">{s.label}</span>
                    </div>
                    <p className={`text-[10.5px] mt-0.5 ${active ? "text-white/80" : "text-gray-500"}`}>{s.helper}</p>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="md:col-span-2">
            <Label className="text-[11px] text-gray-500">{bannerOrder && !bannerOrder.is_custom ? "Production period (fixed)" : "Delivery period (manual)"}</Label>
            <Input
              className="h-11 rounded-xl mt-1.5"
              defaultValue={invoice.delivery_period || ""}
              placeholder="e.g. 3 Working Days"
              disabled={locked || Boolean(bannerOrder && !bannerOrder.is_custom)}
              onBlur={(e) => patchInvoice({ delivery_period: e.target.value })}
            />
            {bannerOrder && !bannerOrder.is_custom && <p className="mt-1.5 text-[11px] text-gray-500">Standard banners are fixed at 3 business days. Custom banner quotations remain editable.</p>}
          </div>
        </div>
      </div>

      <InvoiceDocument invoice={invoice} items={items} bankAccounts={bankAccounts} />

      {pendingSpeed && (
        <DeliverySurchargeModal
          speed={pendingSpeed}
          subtotal={Number(invoice.subtotal || 0)}
          currency={invoice.currency}
          onCancel={() => setPendingSpeed(null)}
          onConfirm={confirmSurcharge}
        />
      )}

      {projectPrompt && (
        <CreateProjectFromInvoiceModal
          invoice={projectPrompt}
          onClose={() => setProjectPrompt(null)}
          onCreated={() => { setProjectPrompt(null); load(); appAlert("Project created from invoice."); }}
        />
      )}

      {paymentModalOpen && (
        <RecordInvoicePaymentModal
          invoice={invoice}
          onClose={() => setPaymentModalOpen(false)}
          onRecorded={(updated, fullyPaid) => {
            setPaymentModalOpen(false);
            setInvoice(updated as unknown as FinanceInvoice);
            void load();
            appToast({ message: fullyPaid ? "Invoice paid in full." : "Part payment recorded.", kind: "success" });
            if (fullyPaid && !invoice.project_id) setProjectPrompt(updated as unknown as InvoiceForProject);
          }}
        />
      )}

    </FinanceShell>
  );
}
