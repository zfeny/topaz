import { useState } from "react";
import {
  ArrowRight,
  Box,
  ChartNoAxesColumnIncreasing,
  ChevronDown,
  ChevronUp,
  CircleDollarSign,
  FileSpreadsheet,
  Landmark,
  Pencil,
  PiggyBank,
  Target,
  Wallet,
} from "lucide-react";
import { api, currencyStep, decimalAmount, minorUnits, today, useLoad, type Accrual, type Bootstrap, type Cashflow, type GoalsOverviewBundle, type Sheet, type SubscriptionSummary } from "./data";
import { DISPLAY_CURRENCIES, useI18n, type DisplayCurrency, type Notice } from "./i18n";
import { Entries } from "./ledger";
import type { NavigateOptions } from "./nav";
import { Alert, Form, Modal, Select } from "./ui";

export function pendingDepreciation(assets: Bootstrap["assets"], month: string) {
  return assets.reduce((sum, asset) => {
    if (asset.status === "DISPOSED" || (asset.lastDeprMonth !== null && asset.lastDeprMonth >= month)) return sum;
    return sum + asset.valuation.monthToDateCharge;
  }, 0);
}

// Preserved export for compatibility; used in compact form on Overview.
export function NetWorth({ sheet }: { sheet: Sheet }) {
  const { t, money, liquidName } = useI18n();
  const otherAssets = sheet.netWorth - (sheet.liquidNetWorth + sheet.investmentNet + sheet.fixedNet + (sheet.loanNet ?? 0));
  return (
    <>
      <div className="section-heading">
        <h2>{t("Net worth")}</h2>
        <span className="sub">
          {t("Total")} <b>{money(sheet.netWorth)}</b>
        </span>
      </div>
      <div className="worth-grid">
        {(
          [
            {
              label: "Liquid net worth",
              value: sheet.liquidNetWorth,
              Icon: Landmark,
              style: "sage",
              hint: "Cash, bank balances & credit",
            },
            {
              label: "Investment net",
              value: sheet.investmentNet,
              Icon: ChartNoAxesColumnIncreasing,
              style: "lilac",
              hint: "Investments at booked value",
            },
            {
              label: "Fixed assets net",
              value: sheet.fixedNet,
              Icon: Box,
              style: "sand",
              hint: "After posted depreciation",
            },
          ] as const
        ).map(({ label, value, Icon, style, hint }) => (
          <section className="panel worth" key={label}>
            <div className="worth-head">
              <span className={"chip-icon " + style}>
                <Icon size={19} />
              </span>
              <h3>{t(label)}</h3>
            </div>
            <strong className="stat">{money(value)}</strong>
            {label === "Liquid net worth" ? (
              <details className="balances">
                <summary>{t(hint)}</summary>
                <dl>
                  {Object.entries(sheet.liquid).map(([name, val]) => (
                    <div key={name}>
                      <dt>{liquidName(name)}</dt>
                      <dd>{money(val)}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            ) : (
              <small>{t(hint)}</small>
            )}
          </section>
        ))}
        {(sheet.loanNet ?? 0) !== 0 && (
          <section className="panel worth">
            <div className="worth-head">
              <h3>{t("Loans & mortgages")}</h3>
            </div>
            <strong className="stat">{money(sheet.loanNet ?? 0)}</strong>
          </section>
        )}
        {otherAssets !== 0 && (
          <section className="panel worth">
            <div className="worth-head">
              <h3>{t("Other assets")}</h3>
            </div>
            <strong className="stat">{money(otherAssets)}</strong>
          </section>
        )}
      </div>
    </>
  );
}

function WealthHero({
  sheet,
  accounts,
  asOfBalances,
  assets,
  asOf,
  go,
}: {
  sheet: Sheet;
  accounts: Bootstrap["accounts"];
  asOfBalances?: Record<string, number>;
  assets: Bootstrap["assets"];
  asOf: string;
  go: (url: string, opts?: NavigateOptions) => void;
}) {
  const { t, date, money, liquidName, displayCurrency, setDisplayCurrency } = useI18n();
  type Bucket = "liquid" | "invest" | "fixed" | "loan" | "other";
  const [openBucket, setOpenBucket] = useState<Bucket | null>(null);
  const loanNet = sheet.loanNet ?? 0;
  const otherAssets = sheet.netWorth - (sheet.liquidNetWorth + sheet.investmentNet + sheet.fixedNet + loanNet);

  const toggleBucket = (bucket: Bucket) =>
    setOpenBucket((prev) => (prev === bucket ? null : bucket));

  const balOf = (acc: Bootstrap["accounts"][number]) =>
    asOfBalances ? (asOfBalances[acc.id] ?? 0) : acc.baseBalanceMinor;

  const investRows = accounts
    .filter((a) => a.subtype === "INVESTMENT")
    .map((a) => ({ id: a.id, name: a.name, value: balOf(a) }))
    .filter((r) => r.value !== 0)
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));

  const fixedRows = assets
    .filter((a) => a.bookValueMinor !== 0)
    .map((a) => ({ id: a.id, name: a.name, value: a.bookValueMinor }))
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));

  const loanRows = accounts
    .filter((a) => a.subtype === "LOAN")
    .map((a) => ({ id: a.id, name: a.name, value: balOf(a) }))
    .filter((r) => r.value !== 0)
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));

  const otherRows = accounts
    .filter(
      (a) =>
        a.subtype === "RECEIVABLE" ||
        (["CASH", "CHECKING", "SAVING", "CREDIT"].includes(a.subtype) && !a.includeInLiquid),
    )
    .map((a) => ({ id: a.id, name: a.name, value: balOf(a) }))
    .filter((r) => r.value !== 0)
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));

  const activeBucket =
    (openBucket === "other" && otherAssets === 0) || (openBucket === "loan" && loanNet === 0)
      ? null
      : openBucket;

  return (
    <section className="wealth-hero" aria-label={t("Net worth as of {value}", date(asOf))}>
      <div className="contours" aria-hidden="true">
        {Array.from({ length: 8 }, (_, i) => (
          <i key={i} style={{ inset: i * 14 }} />
        ))}
      </div>
      <div className="wealth-hero-top">
        <div>
          <span className="wealth-kicker">
            <Wallet size={15} />
            {t("Net worth")} · {t("As of {value}", date(asOf))}
          </span>
          <strong className="wealth-total">{money(sheet.netWorth)}</strong>
        </div>
        <div className="wealth-hero-controls">
          <button
            type="button"
            className="hero-report-btn"
            onClick={() => go("/report", { scroll: "top" })}
          >
            <FileSpreadsheet size={13} />
            <span>{t("View report")}</span>
          </button>
          <Select
            variant="compact"
            align="right"
            ariaLabel={t("Display currency")}
            value={displayCurrency}
            onChange={(val) => setDisplayCurrency(val as DisplayCurrency)}
            options={DISPLAY_CURRENCIES.map((c) => ({
              value: c.code,
              label: c.code,
              meta: t(c.name),
            }))}
          />
        </div>
      </div>

      <div className="wealth-breakdown">
        {(
          [
            { key: "liquid" as const, label: "Liquid", value: sheet.liquidNetWorth },
            { key: "invest" as const, label: "Invest", value: sheet.investmentNet },
            { key: "fixed" as const, label: "Fixed", value: sheet.fixedNet },
            ...(loanNet !== 0
              ? [{ key: "loan" as const, label: "Loans", value: loanNet }]
              : []),
            ...(otherAssets !== 0
              ? [{ key: "other" as const, label: "Other assets", value: otherAssets }]
              : []),
          ]
        ).map((item) => {
          const isOpen = activeBucket === item.key;
          return (
            <button
              key={item.key}
              type="button"
              className={isOpen ? "wealth-metric wealth-metric-btn is-open" : "wealth-metric wealth-metric-btn"}
              aria-expanded={isOpen}
              onClick={() => toggleBucket(item.key)}
            >
              <span>
                {t(item.label)}
                {isOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </span>
              <b>{money(item.value)}</b>
            </button>
          );
        })}
      </div>

      {activeBucket === "liquid" && (
        <div className="wealth-drawer">
          <div className="wealth-liquid-detail">
            {Object.entries(sheet.liquid).map(([key, val]) => (
              <div key={key} className="wealth-drawer-static">
                <span>{liquidName(key)}</span>
                <b>{money(val)}</b>
              </div>
            ))}
          </div>
          <div className="wealth-drawer-foot">
            <button type="button" className="wealth-drawer-link" onClick={() => go("/accounts", { scroll: "top" })}>
              {t("View accounts")} <ArrowRight size={13} />
            </button>
          </div>
        </div>
      )}

      {activeBucket === "invest" && (
        <div className="wealth-drawer">
          {investRows.length ? (
            <div className="wealth-liquid-detail">
              {investRows.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  className="wealth-drawer-row"
                  onClick={() => go(`/accounts?accountId=${encodeURIComponent(row.id)}`, { scroll: "top" })}
                >
                  <span>{row.name}</span>
                  <b>{money(row.value)}</b>
                </button>
              ))}
            </div>
          ) : (
            <p className="wealth-drawer-empty">{t("No investment balances")}</p>
          )}
          <div className="wealth-drawer-foot">
            <button
              type="button"
              className="wealth-drawer-link"
              onClick={() => go("/accounts?group=Investment", { scroll: "top" })}
            >
              {t("View investments")} <ArrowRight size={13} />
            </button>
          </div>
        </div>
      )}

      {activeBucket === "fixed" && (
        <div className="wealth-drawer">
          {fixedRows.length ? (
            <div className="wealth-liquid-detail">
              {fixedRows.map((row) => (
                <div key={row.id} className="wealth-drawer-static">
                  <span>{row.name}</span>
                  <b>{money(row.value)}</b>
                </div>
              ))}
            </div>
          ) : (
            <p className="wealth-drawer-empty">{t("No active fixed assets")}</p>
          )}
          <div className="wealth-drawer-foot">
            <button
              type="button"
              className="wealth-drawer-link"
              onClick={() => go("/accounts?tab=assets", { scroll: "top" })}
            >
              {t("View fixed assets")} <ArrowRight size={13} />
            </button>
          </div>
        </div>
      )}

      {activeBucket === "loan" && (
        <div className="wealth-drawer">
          {loanRows.length ? (
            <div className="wealth-liquid-detail">
              {loanRows.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  className="wealth-drawer-row"
                  onClick={() => go(`/accounts?accountId=${encodeURIComponent(row.id)}`, { scroll: "top" })}
                >
                  <span>{row.name}</span>
                  <b>{money(row.value)}</b>
                </button>
              ))}
            </div>
          ) : (
            <p className="wealth-drawer-empty">{t("No loan balances")}</p>
          )}
          <div className="wealth-drawer-foot">
            <button
              type="button"
              className="wealth-drawer-link"
              onClick={() => go("/accounts?group=" + encodeURIComponent("Loans & mortgages"), { scroll: "top" })}
            >
              {t("View loans")} <ArrowRight size={13} />
            </button>
          </div>
        </div>
      )}

      {activeBucket === "other" && (
        <div className="wealth-drawer">
          {otherRows.length ? (
            <div className="wealth-liquid-detail">
              {otherRows.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  className="wealth-drawer-row"
                  onClick={() => go(`/accounts?accountId=${encodeURIComponent(row.id)}`, { scroll: "top" })}
                >
                  <span>{row.name}</span>
                  <b>{money(row.value)}</b>
                </button>
              ))}
            </div>
          ) : (
            <p className="wealth-drawer-empty">{t("No other asset balances")}</p>
          )}
          <div className="wealth-drawer-foot">
            <button type="button" className="wealth-drawer-link" onClick={() => go("/accounts", { scroll: "top" })}>
              {t("View accounts")} <ArrowRight size={13} />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function MonthlyPulse({
  cash,
  accrual,
  liveDepr,
  budget,
  subscriptionSummary,
  editBudget,
  go,
}: {
  cash: Cashflow;
  accrual: Accrual;
  liveDepr: boolean;
  budget: number;
  subscriptionSummary?: SubscriptionSummary;
  editBudget: () => void;
  go: (url: string, opts?: NavigateOptions) => void;
}) {
  const { t, money } = useI18n();
  const capex = -cash.capex;
  const regularSpend = cash.regularSpend;
  const amortizedSubs = subscriptionSummary?.amortizedMonthlyBudgetMinor ?? 0;
  const effectiveBudgetSpend = regularSpend + amortizedSubs;
  const extraordinarySpend = cash.extraordinarySpend;
  const used = budget > 0 ? (effectiveBudgetSpend / budget) * 100 : 0;
  const regularCost = accrual.regularExpense + accrual.depreciation - accrual.disposalPnl;
  const totalInflow = cash.operating + cash.operatingSpend + cash.assetDisposeCash;
  const totalOutflow = cash.operatingSpend - cash.capex;
  const fixedBurn = subscriptionSummary?.fixedMonthlyBurnMinor ?? accrual.depreciation;

  return (
    <div className="overview-pulse-grid">
      <section className="panel budget-panel">
        <div className="panel-head-row">
          <div className="card-caption">
            <span className="small-icon sand">
              <Wallet size={15} />
            </span>
            {t("Monthly budget")}
          </div>
          <button type="button" className="text-btn budget-inline-edit" onClick={editBudget}>
            {budget > 0 ? t("of {value} budget", money(budget)) : t("Set monthly budget")} <Pencil size={12} />
          </button>
        </div>
        <strong className="stat">{money(effectiveBudgetSpend)}</strong>
        {budget > 0 ? (
          <>
            <div
              className="bar light"
              role="meter"
              aria-label={t("Budget used")}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.min(100, used)}
            >
              <span
                style={{
                  width: Math.min(100, used) + "%",
                  background: effectiveBudgetSpend > budget ? "#c96a3a" : "#d89d34",
                }}
              />
            </div>
            <div className="bar-labels">
              <strong className="budget-pct">{t("{value}% used", Math.round(used))}</strong>
              <span className={effectiveBudgetSpend > budget ? "over-budget" : undefined}>
                {t(
                  effectiveBudgetSpend > budget ? "{value} over budget" : "{value} remaining",
                  money(Math.abs(budget - effectiveBudgetSpend)),
                )}
              </span>
            </div>
          </>
        ) : (
          <p className="field-hint">{t("No monthly budget set yet.")}</p>
        )}
        <div className="pulse-foot">
          <span>
            <i className="dot gold" />
            {t("Regular spend")} <b>{money(regularSpend)}</b>
          </span>
          {amortizedSubs > 0 && (
            <button
              type="button"
              className="pulse-foot-link"
              onClick={() => go("/subscriptions", { scroll: "top" })}
            >
              <i className="dot sage" />
              {t("Budget amortization")} <b>{money(amortizedSubs)}</b>
            </button>
          )}
          {extraordinarySpend > 0 && (
            <span>
              <i className="dot slate" />
              {t("One-off / extraordinary")} <b>{money(extraordinarySpend)}</b>
            </span>
          )}
          {capex > 0 && (
            <span>
              <i className="dot orange" />
              {t("CapEx")} <b>{money(capex)}</b>
            </span>
          )}
        </div>
      </section>

      <section className="panel cost-card">
        <div className="panel-head-row">
          <div className="card-caption">
            <span className="small-icon">
              <CircleDollarSign size={15} />
            </span>
            {t("Recurring monthly cost")}
          </div>
          <span className="sub">{t("Accrual basis")}</span>
        </div>
        <strong className="stat">{money(regularCost)}</strong>
        <dl>
          <div>
            <dt>{t("Regular spend")}</dt>
            <dd>{money(accrual.regularExpense)}</dd>
          </div>
          <div>
            <dt>{t(liveDepr ? "Depreciation (MTD)" : "Depreciation")}</dt>
            <dd>{money(accrual.depreciation)}</dd>
          </div>
          {accrual.disposalPnl !== 0 && (
            <div>
              <dt>{t("Sale gain / loss")}</dt>
              <dd>{money(accrual.disposalPnl)}</dd>
            </div>
          )}
          <div className="fixed-burn-inline-row">
            <dt>
              <button
                type="button"
                className="text-btn fixed-burn-link"
                onClick={() => go("/subscriptions", { scroll: "top" })}
              >
                {t("Fixed monthly burn")}
                {subscriptionSummary && subscriptionSummary.dueCount > 0 && (
                  <span className="subs-due-pill">{subscriptionSummary.dueCount}</span>
                )}
                <ArrowRight size={13} />
              </button>
            </dt>
            <dd>{money(fixedBurn)}/{t("mo")}</dd>
          </div>
          {accrual.extraordinaryExpense > 0 && (
            <div className="cost-extraordinary-row">
              <dt>{t("One-off expenses")}</dt>
              <dd>{money(accrual.extraordinaryExpense)}</dd>
            </div>
          )}
        </dl>
        <div className="cashflow-mini">
          <div>
            <span>{t("Cash inflow")}</span>
            <b className="positive">{money(totalInflow)}</b>
          </div>
          <div>
            <span>{t("Cash outflow")}</span>
            <b>{money(totalOutflow > 0 ? -totalOutflow : 0)}</b>
          </div>
          <div>
            <span>{t("Net cashflow")}</span>
            <b>{money(cash.netCashflow)}</b>
          </div>
        </div>
      </section>
    </div>
  );
}

const pieColors = ["#303a29", "#cb9e52", "#de9050", "#5f7d65", "#8a7968", "#4a6b82", "#9a6b78"];

function ExpenseBreakdown({ accounts, entries }: Pick<Bootstrap, "accounts" | "entries">) {
  const { t, accountName, money } = useI18n();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [includeOneOff, setIncludeOneOff] = useState(false);
  const [groupByParent, setGroupByParent] = useState(true);
  const activeId = hoveredId ?? selectedId;

  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const hasHierarchy = accounts.some(
    (a) => a.subtype === "OPERATING_EXPENSE" && a.parentId && accountById.has(a.parentId),
  );
  const hasOneOff = entries.some(
    (e) => (e.intentType === "EXPENSE" || e.intentType === "EXPENSE_REFUND") && e.excludeFromBudget,
  );

  const totals = new Map<string, number>();
  for (const entry of entries) {
    if (entry.intentType !== "EXPENSE" && entry.intentType !== "EXPENSE_REFUND") continue;
    if (!includeOneOff && entry.excludeFromBudget) continue;
    for (const p of entry.postings) {
      const acc = accountById.get(p.accountId);
      if (!acc || acc.subtype !== "OPERATING_EXPENSE") continue;
      const bucketId =
        hasHierarchy && groupByParent && acc.parentId && accountById.has(acc.parentId)
          ? acc.parentId
          : acc.id;
      totals.set(bucketId, (totals.get(bucketId) ?? 0) + p.baseAmount);
    }
  }
  const rows = [...totals.entries()]
    .filter(([, value]) => value > 0)
    .map(([id, value], index) => ({
      account: accountById.get(id)!,
      value,
      color: pieColors[index % pieColors.length],
    }))
    .sort((a, b) => b.value - a.value);
  const total = rows.reduce((sum, r) => sum + r.value, 0);
  const r = 64;
  const circumference = 2 * Math.PI * r;
  let offset = 0;
  const slices = rows.map((row) => {
    const share = total > 0 ? row.value / total : 0;
    const length = share * circumference;
    const slice = { ...row, share, length, offset };
    offset += length;
    return slice;
  });
  const active = slices.find((s) => s.account.id === activeId);

  const toggle = (id: string) => {
    setSelectedId((prev) => (prev === id ? null : id));
    setHoveredId(null);
  };

  return (
    <section className="panel breakdown">
      <div className="section-heading">
        <h2>{t("Expenses by category")}</h2>
        <div className="donut-controls">
          {hasHierarchy && (
            <button
              type="button"
              className="mini-toggle-pill"
              aria-pressed={groupByParent}
              onClick={() => {
                setGroupByParent((v) => !v);
                setSelectedId(null);
              }}
            >
              {t(groupByParent ? "By parent" : "By subcategory")}
            </button>
          )}
          {hasOneOff && (
            <button
              type="button"
              className={includeOneOff ? "mini-toggle-pill is-on" : "mini-toggle-pill"}
              aria-pressed={includeOneOff}
              onClick={() => {
                setIncludeOneOff((v) => !v);
                setSelectedId(null);
              }}
            >
              {t("Include one-off")}
            </button>
          )}
          {total > 0 && <span className="sub">{money(total)}</span>}
        </div>
      </div>
      {!rows.length ? (
        <p className="sub">{t(hasOneOff && !includeOneOff ? "No daily expenses this month" : "No expenses this month")}</p>
      ) : (
        <>
          <div className="breakdown-body">
            <div className="pie-wrap">
              <svg viewBox="0 0 180 180" className="pie-svg" role="img" aria-label={t("Expenses by category")}>
                <circle cx="90" cy="90" r={r} fill="none" stroke="#efefe7" strokeWidth="26" />
                {slices.map((slice) => (
                  <circle
                    key={slice.account.id}
                    cx="90"
                    cy="90"
                    r={r}
                    fill="none"
                    stroke={slice.color}
                    strokeWidth={activeId && activeId !== slice.account.id ? 22 : 26}
                    strokeDasharray={`${slice.length} ${circumference}`}
                    strokeDashoffset={-slice.offset}
                    transform="rotate(-90 90 90)"
                    style={{
                      opacity: activeId && activeId !== slice.account.id ? 0.35 : 1,
                      transition: "all .15s ease",
                      cursor: "pointer",
                    }}
                    onClick={() => toggle(slice.account.id)}
                    onMouseEnter={() => setHoveredId(slice.account.id)}
                    onMouseLeave={() => setHoveredId(null)}
                  />
                ))}
              </svg>
              <div className="pie-center">
                <small>{active ? accountName(active.account) : t("Total")}</small>
                <strong>{money(active ? active.value : total)}</strong>
                {active && <span>{Math.round(active.share * 100)}%</span>}
              </div>
            </div>
            <ul className="breakdown-legend">
              {slices.map((slice) => (
                <li key={slice.account.id} className={activeId === slice.account.id ? "active" : undefined}>
                  <button
                    type="button"
                    className="legend-btn"
                    aria-pressed={selectedId === slice.account.id}
                    onClick={() => toggle(slice.account.id)}
                    onMouseEnter={() => setHoveredId(slice.account.id)}
                    onMouseLeave={() => setHoveredId(null)}
                  >
                    <span className="breakdown-label">
                      <i className="breakdown-swatch" style={{ background: slice.color }} />
                      {accountName(slice.account)}
                    </span>
                    <span className="breakdown-meta">
                      <small>{Math.round(slice.share * 100)}%</small>
                      <b>{money(slice.value)}</b>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <p className="sub breakdown-hint">{t("Tap a category to inspect")}</p>
        </>
      )}
    </section>
  );
}

export function Overview({
  data,
  stale,
  version,
  month,
  asOf,
  budget,
  saveBudget,
  go,
  done,
}: {
  data: Bootstrap;
  stale?: boolean;
  version: number;
  month: string;
  asOf: string;
  budget: number;
  saveBudget: (amount: number) => Promise<void> | void;
  go: (url: string, opts?: NavigateOptions) => void;
  done: (msg: Notice) => void;
}) {
  const { t, money, baseCurrency } = useI18n();
  const [editingBudget, setEditingBudget] = useState(false);
  const [budgetBusy, setBudgetBusy] = useState(false);
  const [amount, setAmount] = useState(() => (budget > 0 ? decimalAmount(budget, baseCurrency) : ""));
  const [error, setError] = useState("");
  const step = currencyStep(baseCurrency);

  const recentState = useLoad(
    "recent/" + version,
    () => api<Bootstrap["entries"]>("entries?limit=5"),
    { keepPrevious: true },
  );
  const goalsState = useLoad(
    `overview-goals/${asOf}/${version}`,
    () => api<GoalsOverviewBundle>(`goals/overview?asOfDate=${encodeURIComponent(asOf)}`),
    { keepPrevious: true },
  );

  function openBudgetModal() {
    setAmount(budget > 0 ? decimalAmount(budget, baseCurrency) : "");
    setError("");
    setEditingBudget(true);
  }

  const pendingDepr = month === today().slice(0, 7) ? pendingDepreciation(data.assets, month) : 0;
  const liveDepr = pendingDepr > 0;
  const effectiveAccrual = liveDepr
    ? {
        ...data.accrual,
        depreciation: data.accrual.depreciation + pendingDepr,
        netIncome: data.accrual.netIncome - pendingDepr,
      }
    : data.accrual;

  const recentEntries = recentState.data ?? data.entries.slice(0, 5);

  return (
    <div className={stale ? "overview-stack is-stale" : "overview-stack"}>
      <WealthHero
        sheet={data.balanceSheet}
        accounts={data.accounts}
        asOfBalances={data.asOfBalances}
        assets={data.assets}
        asOf={asOf}
        go={go}
      />

      <MonthlyPulse
        cash={data.cashflow}
        accrual={effectiveAccrual}
        liveDepr={liveDepr}
        budget={budget}
        subscriptionSummary={data.subscriptionSummary}
        editBudget={openBudgetModal}
        go={go}
      />

      {goalsState.data && (
        <section
          className="panel overview-goals-card"
          aria-label={t("Goals & retirement")}
        >
          <div className="overview-goals-main">
            <div className="overview-goals-fire">
              <div className="panel-head-row">
                <div className="card-caption">
                  <span className="small-icon">
                    <Target size={15} />
                  </span>
                  {t("Retirement & FI")}
                </div>
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => go("/goals", { scroll: "top" })}
                >
                  {t("Open goals")}
                  <ArrowRight size={14} />
                </button>
              </div>
              <div className="overview-goals-figures">
                <strong>
                  {goalsState.data.fire.metrics.progressRatio !== null
                    ? `${(goalsState.data.fire.metrics.progressRatio * 100).toFixed(1)}%`
                    : "—"}
                </strong>
                <span className="sub">
                  {goalsState.data.fire.metrics.fiTargetMinor > 0
                    ? `${money(goalsState.data.fire.capital.fiCapitalMinor)} / ${money(goalsState.data.fire.metrics.fiTargetMinor)}`
                    : t("Set retirement target")}
                </span>
              </div>
              {goalsState.data.fire.metrics.fiTargetMinor > 0 && (
                <div className="bar light slim">
                  <span
                    style={{
                      width: `${Math.min(100, Math.max(0, (goalsState.data.fire.metrics.progressRatio ?? 0) * 100))}%`,
                      background: "#2a3325",
                    }}
                  />
                </div>
              )}
              <div className="overview-goals-meta">
                {goalsState.data.fire.metrics.liquidRunwayMonths !== null && (
                  <span>
                    {t("Liquid runway")}:{" "}
                    <b>
                      {t("{value} mo", goalsState.data.fire.metrics.liquidRunwayMonths.toFixed(1))}
                    </b>
                  </span>
                )}
                <span>
                  {t("Passive coverage")}:{" "}
                  <b>
                    {goalsState.data.fire.metrics.passiveCoverageRatio !== null
                      ? `${(goalsState.data.fire.metrics.passiveCoverageRatio * 100).toFixed(1)}%`
                      : "—"}
                  </b>
                </span>
                {goalsState.data.fire.metrics.projectedFiMonth && (
                  <span>
                    {t("Projected FI")}: <b>{goalsState.data.fire.metrics.projectedFiMonth}</b>
                  </span>
                )}
              </div>
            </div>

            <div className="overview-goals-pots">
              <div className="card-caption">
                <span className="small-icon sand">
                  <PiggyBank size={15} />
                </span>
                {t("Sinking funds")}
              </div>
              <div className="overview-pots-stats">
                <div>
                  <span>{t("Active pots")}</span>
                  <b>{goalsState.data.goals.summary.activeCount}</b>
                </div>
                <div>
                  <span>{t("Reserved")}</span>
                  <b>{money(goalsState.data.goals.summary.totalReservedMinor)}</b>
                </div>
                <div>
                  <span>{t("Free liquid")}</span>
                  <b className={goalsState.data.goals.summary.overAllocatedMinor > 0 ? "negative" : "positive"}>
                    {money(goalsState.data.goals.summary.freeLiquidMinor)}
                  </b>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      <div className="overview-lower-grid">
        <ExpenseBreakdown accounts={data.accounts} entries={data.entries} />

        <section className="panel activity recent-activity-panel">
          <div className="section-heading">
            <h2>{t("Recent activity")}</h2>
            <button
              type="button"
              className="text-btn"
              onClick={() => go("/ledger", { scroll: "top" })}
            >
              {t("View all")}
              <ArrowRight size={14} />
            </button>
          </div>
          <Entries entries={recentEntries} accounts={data.accounts} done={done} compact />
        </section>
      </div>

      {editingBudget && (
        <Modal
          title={t("Spending budget ({value})", baseCurrency)}
          close={() => !budgetBusy && setEditingBudget(false)}
          preventBackdropClose={budgetBusy}
        >
          <Form
            className="entry-form"
            onSubmit={async (e) => {
              e.preventDefault();
              setBudgetBusy(true);
              setError("");
              try {
                const minor = minorUnits(amount, baseCurrency);
                if (minor <= 0) throw new Error("Budget must be greater than zero.");
                await saveBudget(minor);
                setEditingBudget(false);
              } catch (err) {
                setError((err as Error).message);
              } finally {
                setBudgetBusy(false);
              }
            }}
          >
            <label>
              {t("Spending budget ({value})", baseCurrency)}
              <input
                required
                type="number"
                inputMode="decimal"
                min={step}
                step={step}
                placeholder="2000"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </label>
            {error && <Alert>{error}</Alert>}
            <button className="primary full-mobile-btn" disabled={budgetBusy}>
              {t(budgetBusy ? "Saving…" : "Save budget")}
            </button>
          </Form>
        </Modal>
      )}
    </div>
  );
}

// Keep Statistics alias exported for backwards compatibility.
export { Overview as Statistics };
