import { useState } from "react";
import { Box, ChartNoAxesColumnIncreasing, CircleDollarSign, Landmark, Pencil, Wallet } from "lucide-react";
import { minorUnits, today, type Accrual, type Bootstrap, type Cashflow, type Sheet } from "./data";
import { useI18n } from "./i18n";
import { Comparison } from "./ledger";
import { Alert, Form, Modal } from "./ui";

export function NetWorth({ sheet }: { sheet: Sheet }) {
  const { t, money, liquidName } = useI18n();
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
                  {Object.entries(sheet.liquid).map(([name, value]) => (
                    <div key={name}>
                      <dt className="capitalize">{liquidName(name as keyof typeof sheet.liquid)}</dt>
                      <dd>{money(value)}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            ) : (
              <small>{t(hint)}</small>
            )}
          </section>
        ))}
      </div>
    </>
  );
}

function MonthlyCosts({
  cash,
  accrual,
  liveDepr,
  budget,
  editBudget,
}: {
  cash: Cashflow;
  accrual: Accrual;
  liveDepr: boolean;
  budget: number;
  editBudget: () => void;
}) {
  const { t, money } = useI18n();
  const capex = -cash.capex,
    spend = cash.operatingSpend + capex,
    used = (spend / budget) * 100;
  const cost = accrual.operatingExpense + accrual.depreciation - accrual.disposalPnl;
  return (
    <>
      <div className="hero-grid">
        <section className="budget-card">
          <div className="contours" aria-hidden="true">
            {Array.from({ length: 10 }, (_, i) => (
              <i key={i} style={{ inset: i * 12 }} />
            ))}
          </div>
          <div className="hero-content">
            <div className="card-caption">
              <Wallet size={17} />
              {t("Monthly cashflow spend")}
            </div>
            <div className="big-money">{money(spend)}</div>
            <button className="budget-edit" onClick={editBudget}>
              {t("of {value} budget", money(budget))} <Pencil size={12} />
            </button>
            <div
              className="bar"
              role="meter"
              aria-label={t("Budget used")}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.min(100, used)}
            >
              <span
                style={{
                  width: Math.min(100, used) + "%",
                  background: `linear-gradient(90deg,#f5d087 ${spend ? (cash.operatingSpend / spend) * 100 : 0}%,#de9050 0)`,
                }}
              />
            </div>
            <div className="bar-labels">
              <strong>{t("{value}% used", Math.round(used))}</strong>
              <span>
                {t(
                  spend > budget ? "{value} over budget" : "{value} remaining",
                  money(Math.abs(budget - spend)),
                )}
              </span>
            </div>
            <div className="hero-foot">
              <span>
                <i className="dot gold" />
                {t("Operating spend")} <b>{money(cash.operatingSpend)}</b>
              </span>
              <span>
                <i className="dot orange" />
                {t("CapEx")} <b>{money(capex)}</b>
              </span>
            </div>
          </div>
        </section>
        <section className="panel cost-card">
          <div className="card-caption">
            <span className="small-icon">
              <CircleDollarSign size={17} />
            </span>
            {t("Monthly real cost")}
          </div>
          <strong className="stat">{money(cost)}</strong>
          <span className="sub">{t("Accrual basis")}</span>
          <dl>
            <div>
              <dt>{t("Operating expenses")}</dt>
              <dd>{money(accrual.operatingExpense)}</dd>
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
          </dl>
        </section>
      </div>
    </>
  );
}

const pieColors = ["#303a29", "#cb9e52", "#de9050", "#5f7d65", "#8a7968", "#4a6b82", "#9a6b78"];

function ExpenseBreakdown({ accounts, entries }: Pick<Bootstrap, "accounts" | "entries">) {
  const { t, accountName, money } = useI18n();
  const [activeId, setActiveId] = useState<string | null>(null);
  const totals = new Map<string, number>();
  for (const entry of entries) {
    if (entry.intentType !== "EXPENSE") continue;
    for (const p of entry.postings) totals.set(p.accountId, (totals.get(p.accountId) ?? 0) + p.baseAmount);
  }
  const rows = accounts
    .filter((a) => a.subtype === "OPERATING_EXPENSE" && (totals.get(a.id) ?? 0) > 0)
    .map((account, index) => ({
      account,
      value: totals.get(account.id)!,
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

  return (
    <section className="panel breakdown">
      <div className="section-heading">
        <h2>{t("Expenses by category")}</h2>
        {total > 0 && <span className="sub">{money(total)}</span>}
      </div>
      {!rows.length ? (
        <p className="sub">{t("No expenses this month")}</p>
      ) : (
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
                  style={{ opacity: activeId && activeId !== slice.account.id ? 0.35 : 1, transition: "all .15s ease", cursor: "pointer" }}
                  onMouseEnter={() => setActiveId(slice.account.id)}
                  onMouseLeave={() => setActiveId(null)}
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
              <li
                key={slice.account.id}
                className={activeId === slice.account.id ? "active" : undefined}
                onMouseEnter={() => setActiveId(slice.account.id)}
                onMouseLeave={() => setActiveId(null)}
              >
                <span className="breakdown-label">
                  <i className="breakdown-swatch" style={{ background: slice.color }} />
                  {accountName(slice.account)}
                </span>
                <span className="breakdown-meta">
                  <small>{Math.round(slice.share * 100)}%</small>
                  <b>{money(slice.value)}</b>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

export function Statistics({
  data,
  month,
  budget,
  saveBudget,
}: {
  data: Bootstrap;
  month: string;
  budget: number;
  saveBudget: (amount: number) => void;
}) {
  const { t } = useI18n();
  const [editingBudget, setEditingBudget] = useState(false);
  const [amount, setAmount] = useState((budget / 100).toFixed(2));
  const [error, setError] = useState("");

  function openBudgetModal() {
    setAmount((budget / 100).toFixed(2));
    setError("");
    setEditingBudget(true);
  }

  const pendingDepr = month !== today().slice(0, 7) ? 0 : data.assets.reduce((sum, a) => {
    if (a.status !== "ACTIVE" || (a.lastDeprMonth !== null && a.lastDeprMonth >= month)) return sum;
    return sum + a.valuation.monthToDateCharge;
  }, 0);
  const liveDepr = pendingDepr > 0;
  const effectiveAccrual = liveDepr
    ? { ...data.accrual, depreciation: data.accrual.depreciation + pendingDepr, netIncome: data.accrual.netIncome - pendingDepr }
    : data.accrual;

  return (
    <div className="stats-sections">
      <MonthlyCosts cash={data.cashflow} accrual={effectiveAccrual} liveDepr={liveDepr} budget={budget} editBudget={openBudgetModal} />
      <div className="stats-mid-grid">
        <Comparison cash={data.cashflow} />
        <ExpenseBreakdown accounts={data.accounts} entries={data.entries} />
      </div>
      <div className="net-worth">
        <NetWorth sheet={data.balanceSheet} />
      </div>
      {editingBudget && (
        <Modal title={t("Spending budget (CNY)")} close={() => setEditingBudget(false)}>
          <Form
            className="entry-form"
            onSubmit={(e) => {
              e.preventDefault();
              try {
                const minor = minorUnits(amount, "CNY");
                if (minor <= 0) throw new Error("Budget must be greater than zero.");
                saveBudget(minor);
                setEditingBudget(false);
              } catch (err) {
                setError((err as Error).message);
              }
            }}
          >
            <label>
              {t("Spending budget (CNY)")}
              <input
                required
                type="number"
                min="0.01"
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </label>
            {error && <Alert>{error}</Alert>}
            <button className="primary">{t("Save budget")}</button>
          </Form>
        </Modal>
      )}
    </div>
  );
}
