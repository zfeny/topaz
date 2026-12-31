import { useMemo, useState } from "react";
import {
  ArrowDownLeft,
  ArrowRightLeft,
  ArrowUpRight,
  BookOpen,
  Calendar,
  ChevronDown,
  ChevronRight,
  Clock,
  Layers3,
  RotateCcw,
  Search,
  Upload,
  X,
} from "lucide-react";
import {
  api,
  currencyStep,
  decimalAmount,
  entryTotalMinor,
  fraction,
  funds,
  minorUnits,
  names,
  today,
  type Account,
  type Bootstrap,
  type Cashflow,
  type Entry,
  type Posting,
} from "./data";
import { useI18n, type Notice } from "./i18n";
import { CsvImportModal } from "./csv-import";
import { EntryForm } from "./entry";
import { Alert, Form, Modal, Select } from "./ui";

const DEFAULT_DESCRIPTIONS = new Set([
  "expense",
  "income",
  "transfer",
  "buy asset",
  "asset purchase",
  "asset sale",
  "revalue invest",
  "investment update",
  "opening",
  "opening balance",
  "支出",
  "收入",
  "转账",
  "购入资产",
  "处置资产",
  "投资估值",
  "期初建账",
]);

export function formatOrig(minor: number, ccy: string) {
  const digits = fraction(ccy);
  return (
    (minor / 10 ** digits).toLocaleString("en", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }) +
    " " +
    ccy
  );
}

export function PostingTable({ lines, accounts }: { lines: Posting[]; accounts: Account[] }) {
  const { t, baseCurrency, baseMoney, accountName } = useI18n();
  const accountNames = new Map(accounts.map((account) => [account.id, accountName(account)]));
  return (
    <div className="details">
      <div className="details-table-wrap">
        <table>
          <caption>{t("Journal postings · {value}", baseCurrency)}</caption>
          <thead>
            <tr>
              <th>{t("Account")}</th>
              <th>{t("Debit")}</th>
              <th>{t("Credit")}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((p) => (
              <tr key={p.id}>
                <td>
                  {accountNames.get(p.accountId) ?? p.accountId}
                  {p.origCurrency !== baseCurrency && (
                    <small>
                      {p.origCurrency} · {t("locked rate")} {p.fxRate}
                    </small>
                  )}
                </td>
                <td>{p.baseAmount > 0 ? baseMoney(p.baseAmount) : "—"}</td>
                <td>{p.baseAmount < 0 ? baseMoney(-p.baseAmount) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function entryDescriptionText(entry: Entry, t: (k: string, v?: string | number) => string) {
  return entry.intentType === "DEPRECIATION" && entry.description.endsWith(" depreciation")
    ? t("{value} depreciation", entry.description.slice(0, -" depreciation".length))
    : entry.description;
}

export function EntryDescription({ entry }: { entry: Entry }) {
  const { t } = useI18n();
  return <>{entryDescriptionText(entry, t)}</>;
}

function isCustomDescription(text: string, category: string) {
  const normalized = text.trim().toLowerCase();
  if (!normalized) return false;
  if (normalized === category.trim().toLowerCase()) return false;
  return !DEFAULT_DESCRIPTIONS.has(normalized);
}

export function SettlementRow({ entry, done }: { entry: Entry; done: (msg: Notice) => void }) {
  const { t, baseCurrency } = useI18n();
  const [settle, setSettle] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const step = currencyStep(baseCurrency);
  if (!entry.spentCurrency || entry.spentAmountMinor === null || entry.settlementStatus !== "ESTIMATED") return null;
  return (
    <>
      <div className="settlement-row">
        <span className="estimated-badge">
          <Clock size={12} />
          {t("Estimated")}
        </span>
        <span>{formatOrig(entry.spentAmountMinor, entry.spentCurrency)}</span>
        <button
          type="button"
          className="secondary settlement-btn"
          onClick={() => {
            setError("");
            setSettle(true);
          }}
        >
          {t("Settle {value}", baseCurrency)}
        </button>
      </div>
      {settle && (
        <Modal
          title={t("Settle {value}", baseCurrency)}
          close={() => setSettle(false)}
          preventBackdropClose={busy}
          preventBackClose={busy}
        >
          <Form
            className="entry-form"
            onSubmit={async (e) => {
              e.preventDefault();
              const value = new FormData(e.currentTarget).get("actual");
              setBusy(true);
              setError("");
              try {
                await api("entries/" + entry.id + "/settle", {
                  actualBaseAmountMinor: minorUnits(String(value), baseCurrency),
                });
                setSettle(false);
                done("Entry settled.");
              } catch (err) {
                setError((err as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <label>
              {t("Bank statement amount ({value})", baseCurrency)}
              <input autoFocus required type="number" inputMode="decimal" step={step} min={step} name="actual" />
            </label>
            {error && <Alert>{error}</Alert>}
            <button className="primary full-mobile-btn" disabled={busy}>
              {t("Confirm settlement")}
            </button>
          </Form>
        </Modal>
      )}
    </>
  );
}

function RefundExpenseModal({
  entry,
  accounts,
  close,
  done,
}: {
  entry: Entry & { postings?: Posting[] };
  accounts: Account[];
  close: () => void;
  done: (msg: Notice) => void;
}) {
  const { t, accountName, baseCurrency } = useI18n();
  const parsedIntent = useMemo(() => {
    try {
      return JSON.parse(entry.sourceIntentJson) as {
        paymentAccountId?: string;
        expenseAccountId?: string;
        amountMinor?: number;
        spentAmountMinor?: number;
        spentCurrency?: string;
        actualBaseAmountMinor?: number;
      };
    } catch {
      return {};
    }
  }, [entry.sourceIntentJson]);

  const fundList = useMemo(() => accounts.filter((a) => funds(a) && !a.isArchived), [accounts]);
  const defaultReceiptId =
    (parsedIntent.paymentAccountId && fundList.some((a) => a.id === parsedIntent.paymentAccountId)
      ? parsedIntent.paymentAccountId
      : fundList[0]?.id) ?? "";
  const [receiptAccountId, setReceiptAccountId] = useState(defaultReceiptId);
  const receiptAccount = fundList.find((a) => a.id === receiptAccountId);
  const refundCurrency = receiptAccount?.currency ?? baseCurrency;

  const initialMinor = useMemo(() => {
    if (entry.postings && receiptAccount) {
      const leg = entry.postings.find((p) => p.accountId === receiptAccount.id && p.origAmount < 0);
      if (leg) return Math.abs(leg.origAmount);
    }
    if (parsedIntent.actualBaseAmountMinor && refundCurrency === baseCurrency) {
      return parsedIntent.actualBaseAmountMinor;
    }
    if (parsedIntent.amountMinor) return parsedIntent.amountMinor;
    if (entry.postings) {
      const exp = entry.postings.find((p) => p.baseAmount > 0);
      if (exp) return exp.baseAmount;
    }
    return 0;
  }, [entry.postings, receiptAccount, parsedIntent, refundCurrency, baseCurrency]);

  const [amount, setAmount] = useState(() => (initialMinor > 0 ? decimalAmount(initialMinor, refundCurrency) : ""));
  const [refundDate, setRefundDate] = useState(() => today());
  const [description, setDescription] = useState(() =>
    t("Refund: {value}", entryDescriptionText(entry, t)),
  );
  const [excludeFromBudget, setExcludeFromBudget] = useState(Boolean(entry.excludeFromBudget));
  const [fxRate, setFxRate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const expenseAccount = accounts.find((a) => a.id === parsedIntent.expenseAccountId);
  const step = currencyStep(refundCurrency);

  return (
    <Modal title={t("Record expense refund")} close={close} preventBackdropClose={busy} preventBackClose={busy}>
      <Form
        className="entry-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!receiptAccountId || !parsedIntent.expenseAccountId) {
            setError(t("Missing account or expense category."));
            return;
          }
          setBusy(true);
          setError("");
          try {
            const minor = minorUnits(amount.trim(), refundCurrency);
            if (minor <= 0) throw new Error(t("Amount must be greater than 0"));
            const parsedRate = fxRate.trim() ? Number(fxRate.trim()) : undefined;
            if (parsedRate !== undefined && (!Number.isFinite(parsedRate) || parsedRate <= 0)) {
              throw new Error(t("Enter a valid positive exchange rate."));
            }
            await api("intents", {
              type: "EXPENSE_REFUND",
              entryDate: refundDate,
              description: description.trim() || t("Expense refund"),
              receiptAccountId,
              expenseAccountId: parsedIntent.expenseAccountId,
              amountMinor: minor,
              ...(parsedRate !== undefined && { fxRate: parsedRate }),
              ...(excludeFromBudget && { excludeFromBudget: true }),
            });
            done("Refund recorded.");
            close();
          } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <p className="sub">
          {t(
            "Offsets the original expense category and budget directly without inflating income.",
          )}
        </p>
        {expenseAccount && (
          <div className="refund-category-pill">
            <span>{t("Offset category")}</span>
            <strong>{accountName(expenseAccount)}</strong>
          </div>
        )}
        <div className="form-grid">
          <label>
            {t("Refund amount ({value})", refundCurrency)}
            <input
              autoFocus
              required
              type="number"
              inputMode="decimal"
              step={step}
              min={step}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <label>
            {t("Refund date")}
            <input
              required
              type="date"
              value={refundDate}
              onChange={(e) => setRefundDate(e.target.value)}
            />
          </label>
        </div>
        <label>
          {t("Refunded to")}
          <Select
            value={receiptAccountId}
            onChange={setReceiptAccountId}
            options={fundList.map((a) => ({
              value: a.id,
              label: accountName(a),
              meta: a.currency,
            }))}
          />
        </label>
        {refundCurrency !== baseCurrency && (
          <label>
            {t("Exchange rate ({value})", `${refundCurrency} → ${baseCurrency}`)}
            <input
              type="number"
              inputMode="decimal"
              step="any"
              min="0"
              placeholder={t("Automatic")}
              value={fxRate}
              onChange={(e) => setFxRate(e.target.value)}
            />
          </label>
        )}
        <label>
          {t("Description")}
          <input
            required
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <label className="toggle-row">
          <input
            type="checkbox"
            checked={excludeFromBudget}
            onChange={(e) => setExcludeFromBudget(e.target.checked)}
          />
          <span>{t("Exclude from daily budget (one-off / extraordinary)")}</span>
        </label>
        {error && <Alert>{error}</Alert>}
        <div className="form-actions">
          <button type="button" className="secondary" disabled={busy} onClick={close}>
            {t("Cancel")}
          </button>
          <button type="submit" className="primary" disabled={busy}>
            {busy ? t("Saving…") : t("Save refund")}
          </button>
        </div>
      </Form>
    </Modal>
  );
}

export function EntryActions({
  entry,
  accounts,
  done,
}: {
  entry: Entry & { postings?: Posting[] };
  accounts: Account[];
  done: (msg: Notice) => void;
}) {
  const { t } = useI18n();
  const [mode, setMode] = useState<"edit" | "delete" | "refund" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (entry.intentType === "DEPRECIATION") return null;
  async function remove() {
    setBusy(true);
    setError("");
    try {
      const query = entry.intentType === "ASSET_DISPOSE" ? "?reverseDisposal=true" : "";
      await api("entries/" + entry.id + query, { method: "DELETE" });
      done("Entry deleted.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function toggleBudgetExclusion() {
    setBusy(true);
    setError("");
    try {
      await api("entries/" + entry.id + "/budget", {
        method: "PATCH",
        body: { excludeFromBudget: !entry.excludeFromBudget },
      });
      done("Budget flag updated.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="entry-actions">
      {error && <Alert>{error}</Alert>}
      {mode === "delete" ? (
        <>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => {
              setMode(null);
              setError("");
            }}
          >
            {t("Cancel")}
          </button>
          <button type="button" className="secondary delete" disabled={busy} onClick={remove}>
            {t("Confirm delete")}
          </button>
        </>
      ) : (
        <>
          {entry.intentType === "EXPENSE" && entry.sourceIntentJson && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => setMode("refund")}
            >
              <RotateCcw size={13} />
              {t("Refund")}
            </button>
          )}
          {(entry.intentType === "EXPENSE" || entry.intentType === "EXPENSE_REFUND") && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={toggleBudgetExclusion}
            >
              {t(entry.excludeFromBudget ? "Include in daily budget" : "Remove from daily budget")}
            </button>
          )}
          {entry.sourceIntentJson &&
            entry.intentType !== "ASSET_DISPOSE" &&
            entry.intentType !== "ASSET_REVALUE" &&
            entry.intentType !== "EXPENSE_REFUND" && (
            <button type="button" className="secondary" onClick={() => setMode("edit")}>
              {t("Edit")}
            </button>
          )}
          <button type="button" className="secondary delete" onClick={() => setMode("delete")}>
            {t("Delete")}
          </button>
        </>
      )}
      {mode === "refund" && entry.intentType === "EXPENSE" && (
        <RefundExpenseModal
          entry={entry}
          accounts={accounts}
          close={() => setMode(null)}
          done={done}
        />
      )}
      {mode === "edit" &&
        entry.intentType !== "ASSET_REVALUE" &&
        entry.intentType !== "EXPENSE_REFUND" && (
        <Modal title={t("Edit entry")} close={() => setMode(null)} preventBackdropClose>
          <EntryForm
            action={entry.intentType}
            initialEntry={entry}
            accounts={accounts}
            done={(msg) => {
              setMode(null);
              done(msg);
            }}
          />
        </Modal>
      )}
    </div>
  );
}

export function summarizeEntry(
  entry: Bootstrap["entries"][number],
  accountById: Map<string, Account>,
  accountName: (a: Account) => string,
  t: (k: string, v?: string | number) => string,
) {
  const legs = entry.postings.map((p) => ({ posting: p, acct: accountById.get(p.accountId) }));
  const labelOf = (acct?: Account, fallback = "") => (acct ? accountName(acct) : fallback);

  if (entry.intentType === "EXPENSE") {
    const cat = legs.find((l) => l.acct?.subtype === "OPERATING_EXPENSE");
    const pay = legs.find(
      (l) => l.posting.accountId !== "fx-pnl" && l.acct?.subtype !== "OPERATING_EXPENSE" && l.posting.baseAmount < 0,
    );
    return {
      category: labelOf(cat?.acct, t(names.EXPENSE)),
      account: labelOf(pay?.acct),
      tone: "expense" as const,
      sign: "" as const,
    };
  }
  if (entry.intentType === "EXPENSE_REFUND") {
    const cat = legs.find((l) => l.acct?.subtype === "OPERATING_EXPENSE");
    const rec = legs.find(
      (l) => l.posting.accountId !== "fx-pnl" && l.acct?.subtype !== "OPERATING_EXPENSE" && l.posting.baseAmount > 0,
    );
    return {
      category: cat?.acct ? `${labelOf(cat.acct)} · ${t("Refund")}` : t(names.EXPENSE_REFUND),
      account: labelOf(rec?.acct),
      tone: "income" as const,
      sign: "+" as const,
    };
  }
  if (entry.intentType === "INCOME") {
    const cat = legs.find((l) => l.acct?.subtype === "OPERATING_INCOME");
    const rec = legs.find(
      (l) => l.posting.accountId !== "fx-pnl" && l.acct?.subtype !== "OPERATING_INCOME" && l.posting.baseAmount > 0,
    );
    return {
      category: labelOf(cat?.acct, t(names.INCOME)),
      account: labelOf(rec?.acct),
      tone: "income" as const,
      sign: "+" as const,
    };
  }
  if (entry.intentType === "TRANSFER") {
    const nonFx = legs.filter((l) => l.posting.accountId !== "fx-pnl");
    const from = nonFx.find((l) => l.posting.baseAmount < 0);
    const to = nonFx.find((l) => l.posting.baseAmount > 0);
    return {
      category: t(names.TRANSFER),
      account: from && to ? `${labelOf(from.acct)} → ${labelOf(to.acct)}` : labelOf(from?.acct ?? to?.acct),
      tone: "neutral" as const,
      sign: "" as const,
    };
  }
  if (entry.intentType === "INVEST_REVALUE") {
    const inv = legs.find((l) => l.posting.accountId !== "unrealized-pnl");
    const delta = inv?.posting.baseAmount ?? 0;
    return {
      category: t(names.INVEST_REVALUE),
      account: labelOf(inv?.acct),
      tone: delta > 0 ? ("income" as const) : delta < 0 ? ("expense" as const) : ("neutral" as const),
      sign: delta > 0 ? ("+" as const) : delta < 0 ? ("-" as const) : ("" as const),
    };
  }
  if (entry.intentType === "ASSET_REVALUE") {
    const deprLeg = legs.find((l) => l.posting.accountId !== "unrealized-pnl");
    const delta = deprLeg?.posting.baseAmount ?? 0;
    const rawName = labelOf(deprLeg?.acct);
    return {
      category: t(names.ASSET_REVALUE),
      account: rawName.replace(/ accumulated depreciation$/, ""),
      tone: delta > 0 ? ("income" as const) : delta < 0 ? ("expense" as const) : ("neutral" as const),
      sign: delta > 0 ? ("+" as const) : delta < 0 ? ("-" as const) : ("" as const),
    };
  }
  if (entry.intentType === "ASSET_DISPOSE") {
    let receiptId: string | undefined;
    try {
      receiptId = JSON.parse(entry.sourceIntentJson).receiptAccountId;
    } catch {
      // Fall back to first liquid leg if legacy entry lacks sourceIntentJson.
    }
    const receipt =
      (receiptId ? legs.find((l) => l.posting.accountId === receiptId) : undefined) ??
      legs.find((l) => l.acct && ["CASH", "CHECKING", "SAVING", "CREDIT"].includes(l.acct.subtype));
    return {
      category: t(names.ASSET_DISPOSE),
      account: labelOf(receipt?.acct),
      tone: "neutral" as const,
      sign: "" as const,
    };
  }
  if (entry.intentType === "OPENING") {
    const target = legs.find((l) => l.acct?.subtype !== "OPENING_EQUITY");
    const openEq = legs.find((l) => l.posting.accountId === "opening-equity");
    const netImpact = openEq ? -openEq.posting.baseAmount : 0;
    return {
      category: t(names.OPENING),
      account: labelOf(target?.acct),
      tone: "neutral" as const,
      sign: netImpact < 0 ? ("-" as const) : ("" as const),
    };
  }
  if (entry.intentType === "DEPRECIATION") {
    const assetAcct = legs.find((l) => l.acct?.subtype === "FIXED_DEPR");
    const rawName = labelOf(assetAcct?.acct);
    return {
      category: t(names.DEPRECIATION),
      account: rawName.replace(/ accumulated depreciation$/, ""),
      tone: "expense" as const,
      sign: "" as const,
    };
  }
  const primary = legs.find((l) => l.posting.accountId !== "fx-pnl" && l.posting.baseAmount !== 0);
  return {
    category: t(names[entry.intentType]),
    account: labelOf(primary?.acct),
    tone: "neutral" as const,
    sign: "" as const,
  };
}

export function Entries({
  entries,
  accounts,
  done,
  emptyMode = "month",
  compact = false,
}: {
  entries: Bootstrap["entries"];
  accounts: Account[];
  done: (msg: Notice) => void;
  emptyMode?: "month" | "filter";
  compact?: boolean;
}) {
  const { t, locale, money, accountName, baseCurrency } = useI18n();
  const [open, setOpen] = useState("");
  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  if (!entries.length) {
    return (
      <div className="empty">
        <div className="empty-icon">
          <BookOpen size={22} />
        </div>
        <strong>{t(emptyMode === "filter" ? "No matching transactions" : "No entries this month")}</strong>
        <p>
          {t(
            emptyMode === "filter"
              ? "Try adjusting your search or filters."
              : "Your recorded transactions will appear here.",
          )}
        </p>
      </div>
    );
  }

  const dateFmt = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", day: "numeric" });
  const weekdayFmt = new Intl.DateTimeFormat(locale, { weekday: "short" });

  const groups: { date: string; items: Bootstrap["entries"] }[] = [];
  for (const entry of entries) {
    const last = groups[groups.length - 1];
    if (last && last.date === entry.entryDate) last.items.push(entry);
    else groups.push({ date: entry.entryDate, items: [entry] });
  }

  return (
    <div className={compact ? "tx-list tx-list-compact" : "tx-list"}>
      {!compact && (
        <div className="tx-columns" aria-hidden="true">
          <span>{t("Category")}</span>
          <span className="tx-col-amount">{t("Amount")}</span>
          <span>{t("Account")}</span>
          <span>{t("Description")}</span>
          <span />
        </div>
      )}
      {groups.map((group) => {
        const parsed = new Date(`${group.date}T12:00:00Z`);
        return (
          <div className="tx-group" key={group.date}>
            <div className="tx-date-header">
              <strong>{dateFmt.format(parsed)}</strong>
              <span className="tx-weekday">{weekdayFmt.format(parsed)}</span>
            </div>
            {group.items.map((entry) => {
              const cnyTotal = entryTotalMinor(entry);
              const foreignPosting = entry.postings.find((p) => p.origCurrency !== baseCurrency);
              const origLabel =
                entry.spentCurrency && entry.spentAmountMinor !== null
                  ? formatOrig(entry.spentAmountMinor, entry.spentCurrency)
                  : foreignPosting
                    ? formatOrig(Math.abs(foreignPosting.origAmount), foreignPosting.origCurrency)
                    : "";
              const summary = summarizeEntry(entry, accountById, accountName, t);
              const desc = entryDescriptionText(entry, t);
              const hasCustomDesc = isCustomDescription(desc, summary.category);
              const primaryTitle = hasCustomDesc ? desc : summary.category;
              const secondaryMeta = hasCustomDesc
                ? [summary.category, summary.account].filter(Boolean).join(" · ")
                : summary.account || "—";
              const isEstimated = entry.settlementStatus === "ESTIMATED";
              const Icon =
                entry.intentType === "INCOME"
                  ? ArrowDownLeft
                  : entry.intentType === "EXPENSE_REFUND"
                    ? RotateCcw
                    : entry.intentType === "EXPENSE"
                      ? ArrowUpRight
                      : entry.intentType === "TRANSFER"
                        ? ArrowRightLeft
                        : Layers3;
              const isOpen = open === entry.id;

              return (
                <div className="entry-row tx-row" key={entry.id}>
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpen(isOpen ? "" : entry.id)}
                  >
                    <span className={`tx-icon tone-${summary.tone}`}>
                      <Icon size={16} />
                    </span>
                    <span className="tx-main">
                      <b className="tx-primary-title">{primaryTitle}</b>
                      <small className="tx-secondary-meta">{secondaryMeta}</small>
                    </span>
                    <span className="tx-desktop-cat">{summary.category}</span>
                    <span className={`entry-amount tx-amount-${summary.tone}`}>
                      <span className="tx-amount-line">
                        {entry.excludeFromBudget && (
                          <span className="oneoff-pill" title={t("One-off / extraordinary")}>
                            {t("One-off")}
                          </span>
                        )}
                        {isEstimated && (
                          <span className="estimated-pill" title={t("Pending settlement")}>
                            {t("Estimated")}
                          </span>
                        )}
                        <strong>
                          {summary.sign}
                          {money(cnyTotal)}
                        </strong>
                      </span>
                      {origLabel && <small>{origLabel}</small>}
                    </span>
                    <span className="tx-desktop-account">{summary.account || "—"}</span>
                    <span className="tx-desktop-desc">{hasCustomDesc ? desc : "—"}</span>
                    <span className="tx-chevron">
                      {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                    </span>
                  </button>
                  {isEstimated && <SettlementRow entry={entry} done={done} />}
                  {isOpen && (
                    <div className="entry-expanded">
                      <PostingTable lines={entry.postings} accounts={accounts} />
                      <EntryActions entry={entry} accounts={accounts} done={done} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

type LedgerFilter = "ALL" | "EXPENSE" | "INCOME" | "TRANSFER" | "OTHER" | "ESTIMATED" | "ONEOFF";

function monthOptions(selected: string) {
  const anchor = selected > today().slice(0, 7) ? selected : today().slice(0, 7);
  const [year, mon] = anchor.split("-").map(Number);
  const list: string[] = [];
  for (let i = 0; i < 12; i++) {
    const total = year * 12 + (mon - 1) - i;
    const y = Math.floor(total / 12);
    const m = ((total % 12) + 12) % 12 + 1;
    list.push(`${y}-${String(m).padStart(2, "0")}`);
  }
  return list;
}

export function LedgerView({
  data,
  stale,
  budget,
  month,
  setMonth,
  done,
}: {
  data: Bootstrap;
  stale?: boolean;
  budget: number;
  month: string;
  setMonth: (m: string) => void;
  done: (msg: Notice) => void;
}) {
  const { t, locale, money, accountName, baseCurrency } = useI18n();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<LedgerFilter>("ALL");
  const [historyEntries, setHistoryEntries] = useState<Bootstrap["entries"] | null>(null);
  const [historyQuery, setHistoryQuery] = useState("");
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [importOpen, setImportOpen] = useState(false);

  const { entries, accounts, cashflow } = data;
  const spend = cashflow.regularSpend;
  const months = monthOptions(month);
  const monthFmt = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", timeZone: "UTC" });
  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  const sourceEntries = historyEntries ?? entries;
  const pendingCount = useMemo(
    () => sourceEntries.filter((e) => e.settlementStatus === "ESTIMATED").length,
    [sourceEntries],
  );
  const oneOffCount = useMemo(
    () => sourceEntries.filter((e) => e.excludeFromBudget).length,
    [sourceEntries],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sourceEntries.filter((entry) => {
      if (filter === "EXPENSE" && entry.intentType !== "EXPENSE" && entry.intentType !== "EXPENSE_REFUND") return false;
      if (filter === "INCOME" && entry.intentType !== "INCOME") return false;
      if (filter === "TRANSFER" && entry.intentType !== "TRANSFER") return false;
      if (filter === "ESTIMATED" && entry.settlementStatus !== "ESTIMATED") return false;
      if (filter === "ONEOFF" && !entry.excludeFromBudget) return false;
      if (
        filter === "OTHER" &&
        ["EXPENSE", "EXPENSE_REFUND", "INCOME", "TRANSFER"].includes(entry.intentType)
      )
        return false;
      if (!q) return true;
      const summary = summarizeEntry(entry, accountById, accountName, t);
      const hay = [
        entry.description,
        summary.category,
        summary.account,
        entry.spentCurrency ?? "",
        entry.entryDate,
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [sourceEntries, filter, query, accountById, accountName, t]);

  async function searchHistory(loadMore = false) {
    const q = query.trim();
    if (!q) return;
    setHistoryBusy(true);
    setHistoryError("");
    try {
      const offset = loadMore && historyEntries ? historyEntries.length : 0;
      const params = new URLSearchParams({ q, limit: "200", offset: String(offset) });
      const rows = await api<Bootstrap["entries"]>("entries?" + params.toString());
      setHistoryQuery(q);
      setHistoryHasMore(rows.length === 200);
      setHistoryEntries((prev) => (loadMore && prev ? [...prev, ...rows] : rows));
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : String(err));
    } finally {
      setHistoryBusy(false);
    }
  }

  function clearHistory() {
    setHistoryEntries(null);
    setHistoryQuery("");
    setHistoryHasMore(false);
    setHistoryError("");
  }

  return (
    <div className={stale ? "tx-layout is-stale" : "tx-layout"}>
      <aside className="account-directory tx-month-rail" aria-label={t("Months")}>
        <dl className="rail-totals">
          <div>
            <dt>{t("Regular spend")}</dt>
            <dd>{money(spend)}</dd>
          </div>
          {budget > 0 && (
            <div>
              <dt className={spend > budget ? "over-budget" : undefined}>
                {t(spend > budget ? "{value} over budget" : "{value} remaining", money(Math.abs(budget - spend)))}
              </dt>
              <dd />
            </div>
          )}
          {cashflow.extraordinarySpend > 0 && (
            <div>
              <dt>{t("One-off / extraordinary")}</dt>
              <dd>{money(cashflow.extraordinarySpend)}</dd>
            </div>
          )}
        </dl>
        <nav className="category-nav">
          {months.map((m) => (
            <button
              key={m}
              type="button"
              className="category-link"
              aria-current={m === month && !historyEntries ? "page" : undefined}
              onClick={() => {
                clearHistory();
                setMonth(m);
              }}
            >
              <Calendar size={15} />
              <span>{monthFmt.format(new Date(`${m}-01T12:00:00Z`))}</span>
              {m === month && !historyEntries && <strong>{entries.length}</strong>}
            </button>
          ))}
        </nav>
      </aside>
      <div className="tx-main-column">
        <div className="month-summary tx-mobile-summary">
          <span>
            {t("Regular spend")} <strong>{money(spend)}</strong>
            {cashflow.extraordinarySpend > 0 && (
              <small className="summary-extra">
                {" "}· {t("One-off")} {money(cashflow.extraordinarySpend)}
              </small>
            )}
          </span>
          {budget > 0 && (
            <span className={spend > budget ? "over-budget" : ""}>
              {t(spend > budget ? "{value} over budget" : "{value} remaining", money(Math.abs(budget - spend)))}
            </span>
          )}
        </div>

        <div className="ledger-toolbar">
          <div className="search-field">
            <Search size={15} />
            <input
              type="search"
              value={query}
              onChange={(e) => {
                const next = e.target.value;
                setQuery(next);
                if (historyEntries && next.trim() !== historyQuery) {
                  clearHistory();
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && query.trim()) {
                  e.preventDefault();
                  void searchHistory(false);
                }
              }}
              placeholder={t("Search this month…")}
              aria-label={t("Search this month…")}
            />
            {query && (
              <button
                type="button"
                className="search-clear"
                aria-label={t("Cancel")}
                onClick={() => {
                  setQuery("");
                  clearHistory();
                }}
              >
                <X size={14} />
              </button>
            )}
          </div>
          <div className="filter-pills" role="group" aria-label={t("Filter options")}>
            {(
              [
                ["ALL", "All"],
                ["EXPENSE", "Expense"],
                ["INCOME", "Income"],
                ["TRANSFER", "Transfer"],
                ["OTHER", "Assets & other"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className="filter-pill"
                aria-pressed={filter === key}
                onClick={() => setFilter(key)}
              >
                {t(label)}
              </button>
            ))}
            {(pendingCount > 0 || filter === "ESTIMATED") && (
              <button
                type="button"
                className="filter-pill filter-pill-warn"
                aria-pressed={filter === "ESTIMATED"}
                onClick={() => setFilter(filter === "ESTIMATED" ? "ALL" : "ESTIMATED")}
              >
                {t("Pending ({value})", pendingCount)}
              </button>
            )}
            {(oneOffCount > 0 || filter === "ONEOFF") && (
              <button
                type="button"
                className="filter-pill filter-pill-slate"
                aria-pressed={filter === "ONEOFF"}
                onClick={() => setFilter(filter === "ONEOFF" ? "ALL" : "ONEOFF")}
              >
                {t("One-off ({value})", oneOffCount)}
              </button>
            )}
          </div>
        </div>

        {historyEntries && (
          <div className="history-banner">
            <span>{t("Showing history matches")}</span>
            <button type="button" className="text-btn" onClick={clearHistory}>
              {t("Back to monthly view")}
            </button>
          </div>
        )}
        {historyError && <Alert>{historyError}</Alert>}

        <section className="panel activity">
          <div className="section-heading">
            <h2>{t("Journal entries")}</h2>
            <div className="ledger-head-actions">
              <button type="button" className="secondary compact-import-btn" onClick={() => setImportOpen(true)}>
                <Upload size={14} />
                {t("Import CSV")}
              </button>
              <span className="sub">
                {filtered.length === 1 ? t("1 entry") : t("{value} entries", filtered.length)}
              </span>
            </div>
          </div>
          <Entries
            entries={filtered}
            accounts={accounts}
            done={done}
            emptyMode={query.trim() || filter !== "ALL" ? "filter" : "month"}
          />
          {((!historyEntries && query.trim()) || (historyEntries && historyHasMore)) && (
            <div className="history-search-foot">
              <button
                type="button"
                className="secondary"
                disabled={historyBusy}
                onClick={() => searchHistory(Boolean(historyEntries))}
              >
                <Search size={14} />
                {t(
                  historyBusy
                    ? "Loading transactions…"
                    : historyEntries
                      ? "Load more"
                      : "Search all history",
                )}
              </button>
            </div>
          )}
        </section>
      </div>
      {importOpen && (
        <CsvImportModal
          accounts={accounts}
          close={() => setImportOpen(false)}
          done={(msg) => {
            setImportOpen(false);
            done(msg);
          }}
        />
      )}
    </div>
  );
}

export function Comparison({ cash }: { cash: Cashflow }) {
  const { t, money } = useI18n();
  const operatingInflow = cash.operating + cash.operatingSpend;
  const totalInflow = operatingInflow + cash.assetDisposeCash;
  const totalOutflow = cash.operatingSpend - cash.capex;

  return (
    <section className="panel cost-card cashflow-card">
      <div className="card-caption">
        <ArrowUpRight size={17} />
        {t("Cashflow")}
      </div>
      <strong className="stat">{money(cash.netCashflow)}</strong>
      <dl>
        <div>
          <dt>{t("Cash inflow")}</dt>
          <dd>{money(totalInflow)}</dd>
        </div>
        <div>
          <dt>{t("Cash outflow")}</dt>
          <dd>{money(-totalOutflow)}</dd>
        </div>
        <div>
          <dt>{t("Operating net")}</dt>
          <dd>{money(cash.operating)}</dd>
        </div>
        <div>
          <dt>{t("Asset purchases")}</dt>
          <dd>{money(cash.capex)}</dd>
        </div>
        {cash.assetDisposeCash !== 0 && (
          <div>
            <dt>{t("Asset sales")}</dt>
            <dd>{money(cash.assetDisposeCash)}</dd>
          </div>
        )}
      </dl>
    </section>
  );
}
