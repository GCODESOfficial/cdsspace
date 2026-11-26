'use client';

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Pencil, Plus, Receipt, Trash2, Repeat, Zap } from "lucide-react";
import FinanceShell, { glassCard } from "@/components/finance/FinanceShell";
import StatCard from "@/components/finance/StatCard";
import ActivityPanel from "@/components/admin/ActivityPanel";
import ModalHeader from "@/components/finance/ModalHeader";
import { SuggestionInput } from "@/components/finance/SuggestionInput";
import { CURRENCIES, Currency, FinanceExpenditure, formatMoney } from "@/lib/finance/types";
import { convertFinanceAmount } from "@/lib/finance/currency-display";
import { useFinanceDisplayCurrency } from "@/components/finance/FinanceCurrencySelector";
import { appAlert, appConfirm } from "@/lib/app-notify";

type Cycle = "daily" | "weekly" | "monthly" | "quarterly" | "yearly" | "custom";

const EMPTY: {
  title: string; category: string; amount: string; currency: Currency;
  spent_on: string; recurring: boolean; recurrence_cycle: Cycle;
  custom_interval_days: string; next_due_date: string; notes: string;
} = {
  title: "", category: "", amount: "", currency: "NGN",
  spent_on: new Date().toISOString().slice(0, 10),
  recurring: false, recurrence_cycle: "monthly",
  custom_interval_days: "", next_due_date: "", notes: "",
};

export default function ExpendituresPage() {
  const { currency: displayCurrency, rates } = useFinanceDisplayCurrency();
  const [list, setList] = useState<FinanceExpenditure[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<FinanceExpenditure | null>(null);
  const [form, setForm] = useState<typeof EMPTY>(EMPTY);

  const load = async () => {
    setLoading(true);
    const r = await fetch("/api/admin/finance/expenditures");
    const d = await r.json();
    setList(d.expenditures ?? []); setLoading(false);
  };
  useEffect(() => { load(); }, []);

  const openNew = () => {
    setEditing(null);
    setForm({ ...EMPTY, spent_on: new Date().toISOString().slice(0, 10) });
    setOpen(true);
  };

  const openEdit = (entry: FinanceExpenditure) => {
    setEditing(entry);
    setForm({
      title: entry.title,
      category: entry.category ?? "",
      amount: String(entry.amount),
      currency: entry.currency,
      spent_on: entry.spent_on?.slice(0, 10) || new Date().toISOString().slice(0, 10),
      recurring: !!entry.recurring,
      recurrence_cycle: (entry.recurrence_cycle as Cycle | null) ?? "monthly",
      custom_interval_days: String(entry.custom_interval_days ?? ""),
      next_due_date: entry.next_due_date?.slice(0, 10) || "",
      notes: entry.notes ?? "",
    });
    setOpen(true);
  };

  const save = async () => {
    if (!form.title || !form.amount) return;
    const payload = {
      ...form,
      amount: Number(form.amount),
      category: form.category.trim() || null,
      notes: form.notes.trim() || null,
      recurrence_cycle: form.recurring ? form.recurrence_cycle : null,
      custom_interval_days: form.recurring && form.recurrence_cycle === "custom" ? Number(form.custom_interval_days || 0) || null : null,
      next_due_date: form.recurring ? form.next_due_date || null : null,
    };
    const url = editing ? `/api/admin/finance/expenditures/${editing.id}` : "/api/admin/finance/expenditures";
    const method = editing ? "PATCH" : "POST";
    const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    if (r.ok) { setOpen(false); setEditing(null); setForm(EMPTY); load(); }
    else {
      const json = await r.json().catch(() => ({}));
      appAlert(json.error || "Could not save expenditure.");
    }
  };
  const remove = async (id: string) => {
    if (!(await appConfirm("Delete this expenditure?"))) return;
    await fetch(`/api/admin/finance/expenditures/${id}`, { method: "DELETE" }); load();
  };

  const total = list.reduce((s, e) => s + convertFinanceAmount(e.amount, e.currency, displayCurrency, rates), 0);
  const recurring = list.filter((e) => e.recurring).reduce((s, e) => s + convertFinanceAmount(e.amount, e.currency, displayCurrency, rates), 0);
  const oneOff = total - recurring;

  return (
    <FinanceShell
      title="Expenditures"
      subtitle="Track every outgoing spend, one-time or recurring."
      actions={
        <Dialog
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) {
              setEditing(null);
              setForm(EMPTY);
            }
          }}
        >
          <DialogTrigger asChild>
            <Button onClick={openNew} className="h-11 px-5 rounded-xl bg-[#0A4FE8] shadow-lg shadow-blue-600/30">
              <Plus className="w-4 h-4 mr-1.5" /> New expenditure
            </Button>
          </DialogTrigger>
          <DialogContent className="bg-white max-w-xl rounded-2xl border-0 shadow-2xl p-7">
            <ModalHeader icon={Receipt} title={editing ? "Edit expenditure" : "New expenditure"} subtitle="Track outgoing spend, one-time or recurring" accent="from-rose-500 to-red-500" />
            <div className="space-y-4 mt-2">
              <Field label="Title">
                <SuggestionInput
                  field="title"
                  value={form.title}
                  onChange={(v) => setForm({ ...form, title: v })}
                  placeholder="Start typing - Fuel, Food, Transport…"
                />
              </Field>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Category">
                  <SuggestionInput
                    field="category"
                    value={form.category}
                    onChange={(v) => setForm({ ...form, category: v })}
                    placeholder="Office, Travel, Utility…"
                  />
                </Field>
                <Field label="Date"><Input type="date" className="h-11 rounded-xl" value={form.spent_on} onChange={(e) => setForm({ ...form, spent_on: e.target.value })} /></Field>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Amount"><Input type="number" className="h-11 rounded-xl" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
                <Field label="Currency">
                  <Select value={form.currency} onValueChange={(v) => setForm({ ...form, currency: v as Currency })}>
                    <SelectTrigger className="h-11 rounded-xl"><SelectValue /></SelectTrigger>
                    <SelectContent>{CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
                  </Select>
                </Field>
              </div>
              <div className="rounded-xl bg-blue-50 border border-blue-200 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <Label className="text-sm font-medium text-blue-900">Recurring expense</Label>
                  <Switch checked={form.recurring} onCheckedChange={(v) => setForm({ ...form, recurring: v })} className="data-[state=checked]:bg-blue-600 data-[state=unchecked]:bg-blue-200" />
                </div>
                {form.recurring && (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      <Field label="Cycle">
                        <Select value={form.recurrence_cycle} onValueChange={(v) => setForm({ ...form, recurrence_cycle: v as Cycle })}>
                          <SelectTrigger className="h-11 rounded-xl bg-white"><SelectValue /></SelectTrigger>
                          <SelectContent position="popper" sideOffset={4} className="layer-popover bg-white">
                            <SelectItem value="daily">Daily</SelectItem>
                            <SelectItem value="weekly">Weekly</SelectItem>
                            <SelectItem value="monthly">Monthly</SelectItem>
                            <SelectItem value="quarterly">Quarterly</SelectItem>
                            <SelectItem value="yearly">Yearly</SelectItem>
                            <SelectItem value="custom">Custom</SelectItem>
                          </SelectContent>
                        </Select>
                      </Field>
                      <Field label="Next due"><Input type="date" className="h-11 rounded-xl bg-white" value={form.next_due_date} onChange={(e) => setForm({ ...form, next_due_date: e.target.value })} /></Field>
                    </div>
                    {form.recurrence_cycle === "custom" && (
                      <Field label="Repeat every (days)">
                        <Input
                          type="number"
                          min="1"
                          className="h-11 rounded-xl bg-white"
                          placeholder="e.g. 10"
                          value={form.custom_interval_days}
                          onChange={(e) => setForm({ ...form, custom_interval_days: e.target.value })}
                        />
                      </Field>
                    )}
                  </>
                )}
              </div>
              <Field label="Notes"><Textarea className="rounded-xl" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
            </div>
            <DialogFooter className="mt-5">
              <Button variant="outline" className="h-11 px-5 rounded-xl" onClick={() => setOpen(false)}>Cancel</Button>
              <Button onClick={save} className="h-11 px-5 rounded-xl bg-[#0A4FE8] shadow-lg shadow-blue-600/30">Save</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      }
    >
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mb-8">
        <StatCard icon={Receipt} label="Total spend" value={formatMoney(total, displayCurrency)} accent="from-rose-500 to-red-500" />
        <StatCard icon={Repeat} label="Recurring" value={formatMoney(recurring, displayCurrency)} accent="from-amber-500 to-orange-500" />
        <StatCard icon={Zap} label="One-off" value={formatMoney(oneOff, displayCurrency)} accent="bg-[#0A4FE8]" />
      </div>

      {loading ? (
        <div className={`${glassCard} p-10 text-center text-gray-500`}>Loading…</div>
      ) : list.length === 0 ? (
        <div className={`${glassCard} p-14 text-center`}>
          <div className="w-14 h-14 rounded-2xl bg-rose-50 grid place-items-center mx-auto mb-4">
            <Receipt className="w-7 h-7 text-rose-600" />
          </div>
          <h3 className="text-lg font-semibold text-gray-900">No expenditures yet</h3>
        </div>
      ) : (
        <div className={`${glassCard} overflow-hidden`}>
          <div className="overflow-x-auto">
          <table className="w-full min-w-[840px] text-sm">
            <thead className="bg-white/50">
              <tr className="text-left text-[11px] font-semibold text-gray-500">
                <th className="px-5 py-4">Title</th>
                <th className="px-5 py-4">Category</th>
                <th className="px-5 py-4">Date</th>
                <th className="px-5 py-4">Amount</th>
                <th className="px-5 py-4">Type</th>
                <th className="px-5 py-4"></th>
              </tr>
            </thead>
            <tbody>
              {list.map((e) => (
                <tr key={e.id} className="border-t border-white/60 hover:bg-white/50">
                  <td className="px-5 py-4 font-medium text-gray-900">{e.title}</td>
                  <td className="px-5 py-4 text-gray-500">{e.category ?? "-"}</td>
                  <td className="px-5 py-4 text-gray-500">{new Date(e.spent_on).toLocaleDateString()}</td>
                  <td className="px-5 py-4 font-semibold">
                    <div>{formatMoney(convertFinanceAmount(e.amount, e.currency, displayCurrency, rates), displayCurrency)}</div>
                    {e.currency !== displayCurrency && <div className="mt-0.5 text-[11px] font-normal text-gray-400">Original: {formatMoney(e.amount, e.currency)}</div>}
                  </td>
                  <td className="px-5 py-4">
                    {e.recurring ? <span className="text-[10px] capitalize font-semibold px-2.5 py-1 rounded-full bg-amber-50 text-amber-700">{e.recurrence_cycle}</span> : <span className="text-xs text-gray-400">one-off</span>}
                  </td>
                  <td className="px-5 py-4 text-right">
                    <div className="flex justify-end gap-1">
                      <button onClick={() => openEdit(e)} className="w-8 h-8 rounded-lg hover:bg-blue-50 grid place-items-center text-gray-400 hover:text-blue-600" aria-label="Edit expenditure"><Pencil className="w-4 h-4" /></button>
                      <button onClick={() => remove(e.id)} className="w-8 h-8 rounded-lg hover:bg-red-50 grid place-items-center text-gray-400 hover:text-red-600" aria-label="Delete expenditure"><Trash2 className="w-4 h-4" /></button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      )}
      <ActivityPanel page="finance/expenditures" title="Expenditure activity" />
    </FinanceShell>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><Label className="text-xs text-gray-500">{label}</Label><div className="mt-1.5">{children}</div></div>;
}
