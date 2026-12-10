import { useState } from "react";
import {
  ArrowDownLeft,
  ArrowRightLeft,
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Layers3,
} from "lucide-react";
import {
  api,
  names,
  minorUnits,
  fraction,
  type Bootstrap,
  type Account,
  type Accrual,
  type Cashflow,
  type Entry,
  type Posting,
} from "./data";
import { useI18n, type Notice } from "./i18n";
import { EntryForm } from "./entry";
import { Alert, Form, Modal } from "./ui";

export function PostingTable({ lines, accounts }: { lines: Posting[]; accounts: Account[] }) {
  const { t, money, accountName } = useI18n();
  const accountNames = new Map(accounts.map((account) => [account.id, accountName(account)]));
  return (
    <div className="details">
      <table>
        <caption>{t("Journal postings · CNY")}</caption>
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
                {p.origCurrency !== "CNY" && (
                  <small>
                    {p.origCurrency} · {t("locked rate")} {p.fxRate}
                  </small>
                )}
              </td>
              <td>{p.baseAmount > 0 ? money(p.baseAmount) : "—"}</td>
              <td>{p.baseAmount < 0 ? money(-p.baseAmount) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function EntryDescription({ entry }: { entry: Entry }) {
  const { t } = useI18n();
  return entry.intentType === "DEPRECIATION" && entry.description.endsWith(" depreciation")
    ? t("{value} depreciation", entry.description.slice(0, -" depreciation".length))
    : entry.description;
}

export function SettlementRow({ entry, done }: { entry: Entry; done: (msg: Notice) => void }) {
  const { t } = useI18n();
  const [settle, setSettle] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!entry.spentCurrency || entry.spentAmountMinor === null || entry.settlementStatus !== "ESTIMATED") return null;
  return (
    <>
      <div className="settlement-row">
        <span>
          {(entry.spentAmountMinor / 10 ** fraction(entry.spentCurrency)).toLocaleString("en", {
            minimumFractionDigits: fraction(entry.spentCurrency),
            maximumFractionDigits: fraction(entry.spentCurrency),
          })}{" "}
          {entry.spentCurrency}
        </span>
        {entry.settlementStatus === "ESTIMATED" && (
          <>
            <span className="estimated-badge">{t("Estimated")}</span>
            <button
              className="secondary"
              onClick={() => {
                setError("");
                setSettle(true);
              }}
            >
              {t("Settle CNY")}
            </button>
          </>
        )}
      </div>
      {settle && (
        <Modal title={t("Settle CNY")} close={() => setSettle(false)}>
          <Form
            className="entry-form"
            onSubmit={async (e) => {
              e.preventDefault();
              const value = new FormData(e.currentTarget).get("actual");
              setBusy(true);
              setError("");
              try {
                await api("entries/" + entry.id + "/settle", {
                  actualBaseAmountMinor: minorUnits(String(value), "CNY"),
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
              {t("Bank statement amount (CNY)")}
              <input autoFocus required type="number" step=".01" min=".01" name="actual" />
            </label>
            {error && <Alert>{error}</Alert>}
            <button className="primary" disabled={busy}>
              {t("Confirm settlement")}
            </button>
          </Form>
        </Modal>
      )}
    </>
  );
}

function EntryActions({ entry, accounts, done }: { entry: Entry; accounts: Account[]; done: (msg: Notice) => void }) {
  const { t } = useI18n();
  const [mode, setMode] = useState<"edit" | "delete" | null>(null);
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
  return (
    <div className="entry-actions">
      {error && <Alert>{error}</Alert>}
      {mode === "delete" ? (
        <>
          <button className="secondary" disabled={busy} onClick={() => { setMode(null); setError(""); }}>
            {t("Cancel")}
          </button>
          <button className="secondary delete" disabled={busy} onClick={remove}>{t("Confirm delete")}</button>
        </>
      ) : (
        <>
          {entry.sourceIntentJson && entry.intentType !== "ASSET_DISPOSE" && (
            <button className="secondary" onClick={() => setMode("edit")}>{t("Edit")}</button>
          )}
          <button className="secondary delete" onClick={() => setMode("delete")}>{t("Delete")}</button>
        </>
      )}
      {mode === "edit" && (
        <Modal title={t("Edit entry")} close={() => setMode(null)}>
          <EntryForm action={entry.intentType} initialEntry={entry} accounts={accounts}
            done={msg => { setMode(null); done(msg); }} />
        </Modal>
      )}
    </div>
  );
}

export function Entries({
  entries,
  accounts,
  done,
}: {
  entries: Bootstrap["entries"];
  accounts: Account[];
  done: (msg: Notice) => void;
}) {
  const { t, locale, money, accountName } = useI18n();
  const [open, setOpen] = useState("");
  if (!entries.length)
    return (
      <div className="empty">
        <div className="empty-icon">
          <BookOpen size={24} />
        </div>
        <strong>{t("No entries this month")}</strong>
        <p>{t("Your recorded transactions will appear here.")}</p>
      </div>
    );

  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const dateFmt = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", day: "numeric" });
  const weekdayFmt = new Intl.DateTimeFormat(locale, { weekday: "long" });

  function formatOrig(minor: number, ccy: string) {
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

  function summarizeEntry(entry: Bootstrap["entries"][number]) {
    const legs = entry.postings.map((p) => ({ posting: p, acct: accountById.get(p.accountId) }));
    const labelOf = (acct?: Account, fallback = "") => (acct ? accountName(acct) : fallback);

    if (entry.intentType === "EXPENSE") {
      const cat = legs.find((l) => l.acct?.subtype === "OPERATING_EXPENSE");
      const pay = legs.find((l) => l.acct?.subtype !== "OPERATING_EXPENSE" && l.posting.baseAmount < 0);
      return {
        category: labelOf(cat?.acct, t(names.EXPENSE)),
        account: labelOf(pay?.acct),
        tone: "expense" as const,
      };
    }
    if (entry.intentType === "INCOME") {
      const cat = legs.find((l) => l.acct?.subtype === "OPERATING_INCOME");
      const rec = legs.find((l) => l.acct?.subtype !== "OPERATING_INCOME" && l.posting.baseAmount > 0);
      return {
        category: labelOf(cat?.acct, t(names.INCOME)),
        account: labelOf(rec?.acct),
        tone: "income" as const,
      };
    }
    if (entry.intentType === "TRANSFER") {
      const from = legs.find((l) => l.posting.baseAmount < 0);
      const to = legs.find((l) => l.posting.baseAmount > 0);
      return {
        category: t(names.TRANSFER),
        account: from && to ? `${labelOf(from.acct)} → ${labelOf(to.acct)}` : labelOf(from?.acct ?? to?.acct),
        tone: "neutral" as const,
      };
    }
    if (entry.intentType === "OPENING") {
      const target = legs.find((l) => l.acct?.subtype !== "OPENING_EQUITY");
      return {
        category: t(names.OPENING),
        account: labelOf(target?.acct),
        tone: "neutral" as const,
      };
    }
    if (entry.intentType === "DEPRECIATION") {
      const assetAcct = legs.find((l) => l.acct?.subtype === "FIXED_DEPR");
      const rawName = labelOf(assetAcct?.acct);
      return {
        category: t(names.DEPRECIATION),
        account: rawName.replace(/ accumulated depreciation$/, ""),
        tone: "expense" as const,
      };
    }
    const primary = legs.find((l) => l.posting.baseAmount !== 0);
    return {
      category: t(names[entry.intentType]),
      account: labelOf(primary?.acct),
      tone: "neutral" as const,
    };
  }

  const groups: { date: string; items: Bootstrap["entries"] }[] = [];
  for (const entry of entries) {
    const last = groups[groups.length - 1];
    if (last && last.date === entry.entryDate) last.items.push(entry);
    else groups.push({ date: entry.entryDate, items: [entry] });
  }

  return (
    <div className="tx-list">
      <div className="tx-columns" aria-hidden="true">
        <span>{t("Category")}</span>
        <span className="tx-col-amount">{t("Amount")}</span>
        <span>{t("Account")}</span>
        <span>{t("Description")}</span>
        <span />
      </div>
      {groups.map((group) => {
        const parsed = new Date(`${group.date}T00:00:00`);
        return (
          <div className="tx-group" key={group.date}>
            <div className="tx-date-header">
              <strong>{dateFmt.format(parsed)}</strong>
              <span className="tx-weekday">{weekdayFmt.format(parsed)}</span>
            </div>
            {group.items.map((entry) => {
              const cnyTotal = entry.postings
                .filter((p) => p.baseAmount > 0)
                .reduce((sum, p) => sum + p.baseAmount, 0);
              const foreignPosting = entry.postings.find((p) => p.origCurrency !== "CNY");
              const origLabel =
                entry.spentCurrency && entry.spentAmountMinor !== null
                  ? formatOrig(entry.spentAmountMinor, entry.spentCurrency)
                  : foreignPosting
                    ? formatOrig(Math.abs(foreignPosting.origAmount), foreignPosting.origCurrency)
                    : "";
              const summary = summarizeEntry(entry);
              const Icon =
                entry.intentType === "INCOME"
                  ? ArrowDownLeft
                  : entry.intentType === "EXPENSE"
                    ? ArrowUpRight
                    : entry.intentType === "TRANSFER"
                      ? ArrowRightLeft
                      : Layers3;
              return (
                <div className="entry-row tx-row" key={entry.id}>
                  <button
                    aria-expanded={open === entry.id}
                    onClick={() => setOpen(open === entry.id ? "" : entry.id)}
                  >
                    <span className="tx-cat">
                      <span className="chip-icon">
                        <Icon size={16} />
                      </span>
                      <b>{summary.category}</b>
                    </span>
                    <span className={`entry-amount tx-amount-${summary.tone}`}>
                      <strong>
                        {summary.tone === "income" ? "+" : ""}
                        {money(cnyTotal)}
                      </strong>
                      {origLabel && <small>{origLabel}</small>}
                    </span>
                    <span className="tx-account">{summary.account || "—"}</span>
                    <span className="tx-desc">
                      <EntryDescription entry={entry} />
                    </span>
                    {open === entry.id ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  </button>
                  <SettlementRow entry={entry} done={done} />
                  {open === entry.id && (
                    <>
                      <PostingTable lines={entry.postings} accounts={accounts} />
                      <EntryActions entry={entry} accounts={accounts} done={done} />
                    </>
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
