import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Box,
  Check,
  CheckCircle2,
  Clock,
  Flame,
  History,
  Pencil,
  PiggyBank,
  Plus,
  RotateCcw,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
  Target,
  Trash2,
} from "lucide-react";
import {
  api,
  minorUnits,
  today,
  useLoad,
  type Account,
  type FirePlanConfig,
  type FireSummary,
  type GoalsOverviewBundle,
  type GoalView,
  type UserSettings,
  type ValuedAsset,
} from "./data";
import { EntryForm } from "./entry";
import { useI18n, type Notice } from "./i18n";
import type { NavigateOptions } from "./nav";
import { Alert, Form, Modal } from "./ui";

function fmtPct(ratio: number | null, digits = 1): string {
  if (ratio === null || !Number.isFinite(ratio)) return "—";
  return `${(ratio * 100).toFixed(digits)}%`;
}

function fmtMonthsRemaining(
  months: number | null,
  t: (k: string, v?: string | number) => string,
): string {
  if (months === null) return t("Not within 50y");
  if (months === 0) return t("Reached");
  const years = Math.floor(months / 12);
  const rem = months % 12;
  if (years === 0) return t("{value} mo", rem);
  if (rem === 0) return t("{value} yr", years);
  return `${t("{value} yr", years)} ${t("{value} mo", rem)}`;
}

function monthEndFromYm(ym: string): string {
  const d = new Date(`${ym}-01T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1, 0);
  return d.toISOString().slice(0, 10);
}

function estimatedReplacementDate(asset: ValuedAsset): string {
  const [y, m] = asset.purchaseDate.slice(0, 7).split("-").map(Number);
  const total = y * 12 + (m - 1) + Math.max(1, asset.usefulLifeMonths) - 1;
  const ry = Math.floor(total / 12);
  const rm = (total % 12) + 1;
  return monthEndFromYm(`${String(ry).padStart(4, "0")}-${String(rm).padStart(2, "0")}`);
}

/* ============================================================
   FIRE Projection Curve (Pure SVG)
   ============================================================ */
function FireProjectionChart({ fire }: { fire: FireSummary }) {
  const { t, money } = useI18n();
  const points = fire.projection;
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const activeIdx = hoveredIdx ?? selectedIdx ?? Math.max(0, points.length - 1);
  const active = points[activeIdx];

  const fiTarget = fire.metrics.fiTargetMinor;
  const leanTarget = fire.metrics.leanTargetMinor;
  const coastTarget = fire.metrics.coastTargetMinor;

  const w = 640;
  const h = 230;
  const padLeft = 18;
  const padRight = 18;
  const padTop = 24;
  const padBottom = 30;
  const innerW = w - padLeft - padRight;
  const innerH = h - padTop - padBottom;

  const maxVal = Math.max(
    10_000,
    fiTarget * 1.1,
    coastTarget ?? 0,
    ...points.map((p) => p.projectedCapitalMinor),
  );
  const minVal = Math.min(0, ...points.map((p) => p.projectedCapitalMinor));
  const span = Math.max(1, maxVal - minVal);

  const toX = (idx: number) =>
    padLeft + (points.length <= 1 ? 0 : (idx / (points.length - 1)) * innerW);
  const toY = (val: number) => padTop + (1 - (val - minVal) / span) * innerH;

  const linePath = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${toX(i).toFixed(1)},${toY(p.projectedCapitalMinor).toFixed(1)}`)
    .join(" ");
  const baselineY = toY(Math.max(0, minVal));
  const areaPath =
    points.length > 1
      ? `${linePath} L${toX(points.length - 1).toFixed(1)},${baselineY.toFixed(1)} L${toX(0).toFixed(1)},${baselineY.toFixed(1)} Z`
      : "";

  const xLabelStep = Math.max(1, Math.ceil(points.length / 6));

  return (
    <section className="panel fire-chart-panel">
      <div className="panel-head-row">
        <div className="card-caption">
          <span className="small-icon">
            <Flame size={15} />
          </span>
          {t("Projected FI trajectory")}
        </div>
        <span className="sub">
          {t(
            "{value}% real return",
            (fire.metrics.realReturnRatio * 100).toFixed(1),
          )}{" "}
          · {money(fire.metrics.effectiveMonthlySavingsMinor)}/
          {t("mo")}
        </span>
      </div>

      <div className="fire-chart-wrap">
        <svg viewBox={`0 0 ${w} ${h}`} className="fire-chart-svg" role="img" aria-label={t("Projected FI trajectory")}>
          <defs>
            <linearGradient id="fireAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#2a3325" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#2a3325" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {/* Horizontal reference lines */}
          {fiTarget > 0 && (
            <g>
              <line
                x1={padLeft}
                x2={w - padRight}
                y1={toY(fiTarget)}
                y2={toY(fiTarget)}
                stroke="#c99537"
                strokeWidth="1.5"
                strokeDasharray="6 4"
              />
              <text
                x={padLeft + 4}
                y={toY(fiTarget) - 6}
                textAnchor="start"
                className="fire-svg-tag"
                fill="#9c6e18"
              >
                {t("Standard FIRE")} · {money(fiTarget)}
              </text>
            </g>
          )}
          {leanTarget > 0 && leanTarget < fiTarget && (
            <g>
              <line
                x1={padLeft}
                x2={w - padRight}
                y1={toY(leanTarget)}
                y2={toY(leanTarget)}
                stroke="#5f7d65"
                strokeWidth="1.2"
                strokeDasharray="3 4"
              />
              <text
                x={padLeft + 4}
                y={toY(leanTarget) - 5}
                textAnchor="start"
                className="fire-svg-tag"
                fill="#4d6852"
              >
                {t("Lean FIRE")}
              </text>
            </g>
          )}
          {coastTarget !== null && coastTarget > 0 && coastTarget < fiTarget && (
            <line
              x1={padLeft}
              x2={w - padRight}
              y1={toY(coastTarget)}
              y2={toY(coastTarget)}
              stroke="#8b9485"
              strokeWidth="1"
              strokeDasharray="2 4"
            />
          )}

          {areaPath && <path d={areaPath} fill="url(#fireAreaGrad)" />}
          {linePath && (
            <path
              d={linePath}
              fill="none"
              stroke="#2a3325"
              strokeWidth="2.4"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          )}

          {points.map((pt, idx) => {
            const x = toX(idx);
            const y = toY(pt.projectedCapitalMinor);
            const isSelected = idx === activeIdx;
            const showLabel = idx === 0 || idx === points.length - 1 || idx % xLabelStep === 0;
            return (
              <g
                key={pt.yearMonth}
                style={{ cursor: "pointer" }}
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
                onClick={() => setSelectedIdx(idx)}
              >
                <rect
                  x={x - 14}
                  y={padTop - 8}
                  width={28}
                  height={innerH + 16}
                  fill="transparent"
                />
                {isSelected && (
                  <line
                    x1={x}
                    x2={x}
                    y1={padTop}
                    y2={h - padBottom}
                    stroke="#c8cabd"
                    strokeDasharray="3 3"
                  />
                )}
                <circle
                  cx={x}
                  cy={y}
                  r={isSelected ? 5 : 2.6}
                  fill={isSelected ? "#f1b74f" : "#2a3325"}
                  stroke={isSelected ? "#2a3325" : "#fff"}
                  strokeWidth={isSelected ? 2 : 1}
                />
                {showLabel && (
                  <text
                    x={x}
                    y={h - 9}
                    textAnchor={idx === 0 ? "start" : idx === points.length - 1 ? "end" : "middle"}
                    className="fire-svg-axis"
                  >
                    {pt.yearMonth.slice(0, 4)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      {active && (
        <div className="fire-inspector">
          <span>
            <b>{active.yearMonth}</b>{" "}
            <small>
              ({active.monthOffset === 0 ? t("Today") : `+${fmtMonthsRemaining(active.monthOffset, t)}`})
            </small>
          </span>
          <strong>{money(active.projectedCapitalMinor)}</strong>
          {fiTarget > 0 && (
            <span className="sub">
              {t("{value}% of FI target", Math.round((active.projectedCapitalMinor / fiTarget) * 100))}
            </span>
          )}
        </div>
      )}
    </section>
  );
}

/* ============================================================
   Configure FIRE Plan Modal
   ============================================================ */
function FireConfigModal({
  fire,
  close,
  saved,
}: {
  fire: FireSummary;
  close: () => void;
  saved: () => void;
}) {
  const { t, money } = useI18n();
  const plan = fire.plan;
  const [expenseMode, setExpenseMode] = useState<FirePlanConfig["expenseMode"]>(plan.expenseMode);
  const [includeExtraordinary, setIncludeExtraordinary] = useState(plan.includeExtraordinaryInAuto);
  const [manualMonthlyExpense, setManualMonthlyExpense] = useState(() =>
    (plan.manualAnnualExpenseMinor / 1200).toFixed(0),
  );
  const [swrPct, setSwrPct] = useState(() => (plan.swrBps / 100).toFixed(1));
  const [realReturnPct, setRealReturnPct] = useState(() => (plan.expectedRealReturnBps / 100).toFixed(1));
  const [leanPct, setLeanPct] = useState(() => String(Math.round(plan.leanFactorBps / 100)));
  const [savingsMode, setSavingsMode] = useState<FirePlanConfig["savingsMode"]>(plan.savingsMode);
  const [manualMonthlySavings, setManualMonthlySavings] = useState(() =>
    (plan.manualMonthlySavingsMinor / 100).toFixed(0),
  );
  const [currentAge, setCurrentAge] = useState(plan.currentAge !== null ? String(plan.currentAge) : "");
  const [coastTargetAge, setCoastTargetAge] = useState(
    plan.coastTargetAge !== null ? String(plan.coastTargetAge) : "",
  );
  const [deductSinkingFunds, setDeductSinkingFunds] = useState(plan.deductSinkingFunds);
  const [excludedIds, setExcludedIds] = useState<Set<string>>(() => new Set(plan.excludedAccountIds));
  const [customMilestones, setCustomMilestones] = useState(() =>
    plan.customMilestones.map((m) => ({
      id: m.id,
      label: m.label,
      amount: (m.targetMinor / 100).toFixed(0),
    })),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function toggleExcluded(id: string) {
    setExcludedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const swrBps = Math.round(Number(swrPct) * 100);
      if (!Number.isFinite(swrBps) || swrBps < 100 || swrBps > 1500) {
        throw new Error(t("Safe withdrawal rate must be between 1% and 15%."));
      }
      const expectedRealReturnBps = Math.round(Number(realReturnPct) * 100);
      if (!Number.isFinite(expectedRealReturnBps) || expectedRealReturnBps < -500 || expectedRealReturnBps > 1500) {
        throw new Error(t("Expected real return must be between -5% and 15%."));
      }
      const leanFactorBps = Math.round(Number(leanPct) * 100);
      if (!Number.isFinite(leanFactorBps) || leanFactorBps < 3000 || leanFactorBps > 10000) {
        throw new Error(t("Lean FIRE ratio must be between 30% and 100%."));
      }
      const monthlyExpMinor = minorUnits(manualMonthlyExpense.trim() || "0", "CNY");
      if (expenseMode === "MANUAL" && monthlyExpMinor <= 0) {
        throw new Error(t("Enter a positive monthly retirement expense."));
      }
      const manualAnnualExpenseMinor = Math.max(0, monthlyExpMinor * 12);
      const manualMonthlySavingsMinor = minorUnits(manualMonthlySavings.trim() || "0", "CNY");

      const parsedCurAge = currentAge.trim() ? Number(currentAge.trim()) : null;
      const parsedCoastAge = coastTargetAge.trim() ? Number(coastTargetAge.trim()) : null;
      if (parsedCurAge !== null && (!Number.isInteger(parsedCurAge) || parsedCurAge < 16 || parsedCurAge > 90)) {
        throw new Error(t("Current age must be between 16 and 90."));
      }
      if (
        parsedCoastAge !== null &&
        (!Number.isInteger(parsedCoastAge) || parsedCoastAge < 20 || parsedCoastAge > 100)
      ) {
        throw new Error(t("Target retirement age must be between 20 and 100."));
      }
      if (parsedCurAge !== null && parsedCoastAge !== null && parsedCoastAge <= parsedCurAge) {
        throw new Error(t("Target retirement age must be greater than current age."));
      }

      const parsedCustom = [];
      for (const cm of customMilestones) {
        const label = cm.label.trim();
        if (!label && !cm.amount.trim()) continue;
        if (!label) throw new Error(t("Enter a label for every custom milestone."));
        const targetMinor = minorUnits(cm.amount.trim(), "CNY");
        if (targetMinor <= 0) throw new Error(t("Milestone target must be greater than zero."));
        parsedCustom.push({ id: cm.id, label, targetMinor });
      }

      await api("fire/plan", {
        method: "PATCH",
        body: {
          expenseMode,
          includeExtraordinaryInAuto: includeExtraordinary,
          manualAnnualExpenseMinor,
          swrBps,
          expectedRealReturnBps,
          savingsMode,
          manualMonthlySavingsMinor,
          excludedAccountIds: [...excludedIds],
          deductSinkingFunds,
          currentAge: parsedCurAge,
          coastTargetAge: parsedCoastAge,
          leanFactorBps,
          customMilestones: parsedCustom,
        },
      });
      saved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={t("Configure retirement plan")} close={close} size="wide" preventBackdropClose={busy}>
      <Form className="entry-form fire-config-form" onSubmit={submit}>
        <fieldset className="fire-fieldset">
          <legend>{t("Retirement spending basis")}</legend>
          <div className="segmented-row">
            <button
              type="button"
              className={expenseMode === "AUTO_ACCRUAL" ? "seg-btn is-active" : "seg-btn"}
              onClick={() => setExpenseMode("AUTO_ACCRUAL")}
            >
              {t("Auto accrual (12m)")}
            </button>
            <button
              type="button"
              className={expenseMode === "MANUAL" ? "seg-btn is-active" : "seg-btn"}
              onClick={() => setExpenseMode("MANUAL")}
            >
              {t("Manual target")}
            </button>
          </div>
          {expenseMode === "AUTO_ACCRUAL" ? (
            <div className="fire-config-hint-box">
              <p className="field-hint">
                {t(
                  "Uses regular operating expense + fixed-asset depreciation annualized from {value} observed months:",
                  fire.trailing.observedMonths,
                )}{" "}
                <b>{money(fire.trailing.autoAnnualExpenseMinor)}/{t("yr")}</b>
              </p>
              <label className="toggle-row">
                <input
                  type="checkbox"
                  checked={includeExtraordinary}
                  onChange={(e) => setIncludeExtraordinary(e.target.checked)}
                />
                <span>{t("Include one-off / extraordinary expenses in auto burn")}</span>
              </label>
            </div>
          ) : (
            <label>
              {t("Expected monthly expense in retirement (CNY)")}
              <input
                type="number"
                inputMode="decimal"
                min="1"
                step="any"
                value={manualMonthlyExpense}
                onChange={(e) => setManualMonthlyExpense(e.target.value)}
                required
              />
              <small className="field-hint">
                {t("Annualized:")}{" "}
                {money(Math.max(0, Math.round((Number(manualMonthlyExpense) || 0) * 1200)))}/{t("yr")}
              </small>
            </label>
          )}
        </fieldset>

        <div className="form-grid three-col">
          <label>
            {t("Safe withdrawal rate (%)")}
            <input
              type="number"
              inputMode="decimal"
              min="1"
              max="15"
              step="0.1"
              value={swrPct}
              onChange={(e) => setSwrPct(e.target.value)}
              required
            />
            <small className="field-hint">
              {Number(swrPct) > 0 ? `${(100 / Number(swrPct)).toFixed(1)}× ${t("annual spend")}` : ""}
            </small>
          </label>
          <label>
            {t("Expected real return (%)")}
            <input
              type="number"
              inputMode="decimal"
              min="-5"
              max="15"
              step="0.1"
              value={realReturnPct}
              onChange={(e) => setRealReturnPct(e.target.value)}
              required
            />
            <small className="field-hint">{t("After inflation")}</small>
          </label>
          <label>
            {t("Lean FIRE ratio (%)")}
            <input
              type="number"
              inputMode="numeric"
              min="30"
              max="100"
              step="1"
              value={leanPct}
              onChange={(e) => setLeanPct(e.target.value)}
              required
            />
          </label>
        </div>

        <fieldset className="fire-fieldset">
          <legend>{t("Monthly savings pace")}</legend>
          <div className="segmented-row">
            <button
              type="button"
              className={savingsMode === "AUTO_12M" ? "seg-btn is-active" : "seg-btn"}
              onClick={() => setSavingsMode("AUTO_12M")}
            >
              {t("Auto 12m average")} ({money(fire.trailing.autoMonthlySavingsMinor)}/{t("mo")})
            </button>
            <button
              type="button"
              className={savingsMode === "MANUAL" ? "seg-btn is-active" : "seg-btn"}
              onClick={() => setSavingsMode("MANUAL")}
            >
              {t("Manual override")}
            </button>
          </div>
          {savingsMode === "MANUAL" && (
            <label>
              {t("Expected monthly net savings (CNY)")}
              <input
                type="number"
                inputMode="decimal"
                step="any"
                value={manualMonthlySavings}
                onChange={(e) => setManualMonthlySavings(e.target.value)}
                required
              />
            </label>
          )}
        </fieldset>

        <div className="form-grid">
          <label>
            {t("Current age (optional, for Coast FIRE)")}
            <input
              type="number"
              inputMode="numeric"
              min="16"
              max="90"
              placeholder="e.g. 30"
              value={currentAge}
              onChange={(e) => setCurrentAge(e.target.value)}
            />
          </label>
          <label>
            {t("Target retirement age (optional)")}
            <input
              type="number"
              inputMode="numeric"
              min="20"
              max="100"
              placeholder="e.g. 50"
              value={coastTargetAge}
              onChange={(e) => setCoastTargetAge(e.target.value)}
            />
          </label>
        </div>

        <fieldset className="fire-fieldset">
          <legend>{t("FI capital scope")}</legend>
          <label className="toggle-row">
            <input
              type="checkbox"
              checked={deductSinkingFunds}
              onChange={(e) => setDeductSinkingFunds(e.target.checked)}
            />
            <span>
              {t("Deduct active sinking funds from FI capital")} (
              {money(fire.capital.activeSinkingFundsMinor)})
            </span>
          </label>
          {fire.capital.eligibleAccounts.length > 0 && (
            <div className="fire-exclude-list">
              <small className="field-hint">{t("Uncheck any account you want to exclude from retirement capital:")}</small>
              <div className="fire-account-checks">
                {fire.capital.eligibleAccounts.map((acc) => (
                  <label key={acc.accountId} className="toggle-row">
                    <input
                      type="checkbox"
                      checked={!excludedIds.has(acc.accountId)}
                      onChange={() => toggleExcluded(acc.accountId)}
                    />
                    <span className="fire-acc-check-row">
                      <span>{acc.name}</span>
                      <b>{money(acc.balanceMinor)}</b>
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )}
        </fieldset>

        <fieldset className="fire-fieldset">
          <legend>{t("Custom milestones")}</legend>
          <div className="custom-milestones-list">
            {customMilestones.map((cm, idx) => (
              <div key={cm.id} className="custom-milestone-row">
                <input
                  type="text"
                  placeholder={t("Milestone name")}
                  value={cm.label}
                  onChange={(e) =>
                    setCustomMilestones((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, label: e.target.value } : item)),
                    )
                  }
                />
                <input
                  type="number"
                  inputMode="decimal"
                  min="1"
                  step="any"
                  placeholder={t("Amount (CNY)")}
                  value={cm.amount}
                  onChange={(e) =>
                    setCustomMilestones((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, amount: e.target.value } : item)),
                    )
                  }
                />
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={t("Remove milestone")}
                  onClick={() => setCustomMilestones((prev) => prev.filter((_, i) => i !== idx))}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))}
            {customMilestones.length < 10 && (
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  setCustomMilestones((prev) => [
                    ...prev,
                    { id: `m-${Date.now().toString(36)}`, label: "", amount: "" },
                  ])
                }
              >
                <Plus size={14} />
                {t("Add custom milestone")}
              </button>
            )}
          </div>
        </fieldset>

        {error && <Alert>{error}</Alert>}
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={close} disabled={busy}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={busy}>
            {t(busy ? "Saving…" : "Save plan")}
          </button>
        </div>
      </Form>
    </Modal>
  );
}

/* ============================================================
   Create / Edit Sinking Fund Modal
   ============================================================ */
function GoalEditorModal({
  initialGoal,
  initialAsset,
  assets,
  asOf,
  close,
  saved,
}: {
  initialGoal?: GoalView;
  initialAsset?: ValuedAsset;
  assets: ValuedAsset[];
  asOf: string;
  close: () => void;
  saved: (notice: Notice) => void;
}) {
  const { t, money } = useI18n();
  const isEdit = Boolean(initialGoal);

  const [name, setName] = useState(
    initialGoal?.name ?? (initialAsset ? t("Replace {value}", initialAsset.name) : ""),
  );
  const [kind, setKind] = useState<"ASSET_PURCHASE" | "EXPENSE">(
    initialGoal?.kind ?? (initialAsset ? "ASSET_PURCHASE" : "ASSET_PURCHASE"),
  );
  const [targetAmount, setTargetAmount] = useState(() =>
    initialGoal
      ? (initialGoal.targetMinor / 100).toFixed(2)
      : initialAsset
        ? (initialAsset.purchasePriceMinor / 100).toFixed(2)
        : "",
  );
  const [targetDate, setTargetDate] = useState(
    initialGoal?.targetDate ?? (initialAsset ? estimatedReplacementDate(initialAsset) : ""),
  );
  const [sourceAssetId, setSourceAssetId] = useState(
    initialGoal?.sourceAssetId ?? initialAsset?.id ?? "",
  );
  const [notes, setNotes] = useState(initialGoal?.notes ?? "");
  const [initialDeposit, setInitialDeposit] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const activeAssets = useMemo(
    () => assets.filter((a) => a.status !== "DISPOSED" || a.id === sourceAssetId),
    [assets, sourceAssetId],
  );

  function handleAssetChange(nextId: string) {
    setSourceAssetId(nextId);
    if (!isEdit && nextId) {
      const picked = assets.find((a) => a.id === nextId);
      if (picked) {
        if (!name.trim()) setName(t("Replace {value}", picked.name));
        if (!targetAmount.trim()) setTargetAmount((picked.purchasePriceMinor / 100).toFixed(2));
        if (!targetDate) setTargetDate(estimatedReplacementDate(picked));
        setKind("ASSET_PURCHASE");
      }
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const targetMinor = minorUnits(targetAmount.trim(), "CNY");
      if (targetMinor <= 0) throw new Error(t("Target amount must be greater than zero."));
      if (isEdit && initialGoal) {
        await api(`goals/${initialGoal.id}`, {
          method: "PATCH",
          body: {
            name: name.trim(),
            kind,
            targetMinor,
            targetDate: targetDate || null,
            sourceAssetId: kind === "ASSET_PURCHASE" ? sourceAssetId || null : null,
            notes: notes.trim(),
            asOfDate: asOf,
          },
        });
        saved("Savings goal updated.");
      } else {
        const initMinor = initialDeposit.trim() ? minorUnits(initialDeposit.trim(), "CNY") : 0;
        if (initMinor < 0) throw new Error(t("Initial allocation cannot be negative."));
        await api("goals", {
          name: name.trim(),
          kind,
          targetMinor,
          targetDate: targetDate || null,
          sourceAssetId: kind === "ASSET_PURCHASE" ? sourceAssetId || null : null,
          notes: notes.trim(),
          ...(initMinor > 0 && {
            initialAllocationMinor: initMinor,
            initialAllocationDate: today(),
          }),
          asOfDate: asOf,
        });
        saved("Savings goal created.");
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={t(isEdit ? "Edit savings goal" : "New savings goal")}
      close={close}
      preventBackdropClose={busy}
    >
      <Form className="entry-form" onSubmit={submit}>
        <div className="segmented-row">
          <button
            type="button"
            className={kind === "ASSET_PURCHASE" ? "seg-btn is-active" : "seg-btn"}
            onClick={() => setKind("ASSET_PURCHASE")}
          >
            <Box size={14} />
            {t("Asset purchase / replacement")}
          </button>
          <button
            type="button"
            className={kind === "EXPENSE" ? "seg-btn is-active" : "seg-btn"}
            onClick={() => setKind("EXPENSE")}
          >
            <ShoppingBag size={14} />
            {t("Special expense")}
          </button>
        </div>

        <label>
          {t("Goal name")}
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t(kind === "ASSET_PURCHASE" ? "e.g. Next MacBook Pro" : "e.g. Japan Trip")}
          />
        </label>

        <div className="form-grid">
          <label>
            {t("Target amount (CNY)")}
            <input
              required
              type="number"
              inputMode="decimal"
              min="0.01"
              step="0.01"
              value={targetAmount}
              onChange={(e) => setTargetAmount(e.target.value)}
              placeholder="15000.00"
            />
          </label>
          <label>
            {t("Target date")} <span className="muted">{t("(optional)")}</span>
            <input type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} />
          </label>
        </div>

        {kind === "ASSET_PURCHASE" && activeAssets.length > 0 && (
          <label>
            {t("Linked fixed asset to replace")} <span className="muted">{t("(optional)")}</span>
            <select value={sourceAssetId} onChange={(e) => handleAssetChange(e.target.value)}>
              <option value="">{t("None (new purchase)")}</option>
              {activeAssets.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} · {money(a.purchasePriceMinor)}
                </option>
              ))}
            </select>
            <small className="field-hint">
              {t("Shows accumulated depreciation as a reference marker on the savings progress bar.")}
            </small>
          </label>
        )}

        {!isEdit && (
          <label>
            {t("Initial allocation (CNY)")} <span className="muted">{t("(optional)")}</span>
            <input
              type="number"
              inputMode="decimal"
              min="0"
              step="0.01"
              value={initialDeposit}
              onChange={(e) => setInitialDeposit(e.target.value)}
              placeholder="0.00"
            />
          </label>
        )}

        <label>
          {t("Notes")} <span className="muted">{t("(optional)")}</span>
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={t("Optional plan details")}
          />
        </label>

        {error && <Alert>{error}</Alert>}
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={close} disabled={busy}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={busy}>
            {t(busy ? "Saving…" : isEdit ? "Save changes" : "Create goal")}
          </button>
        </div>
      </Form>
    </Modal>
  );
}

/* ============================================================
   Allocate / Withdraw Event Modal
   ============================================================ */
function GoalAdjustModal({
  goal,
  freeLiquidMinor,
  asOf,
  prefillAmountMinor,
  prefillNote,
  close,
  saved,
}: {
  goal: GoalView;
  freeLiquidMinor: number;
  asOf: string;
  prefillAmountMinor?: number;
  prefillNote?: string;
  close: () => void;
  saved: () => void;
}) {
  const { t, money } = useI18n();
  const [direction, setDirection] = useState<"DEPOSIT" | "WITHDRAW">("DEPOSIT");
  const [amount, setAmount] = useState(() =>
    prefillAmountMinor ? (prefillAmountMinor / 100).toFixed(2) : "",
  );
  const [eventDate, setEventDate] = useState(today());
  const [note, setNote] = useState(prefillNote ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const mag = minorUnits(amount.trim(), "CNY");
      if (mag <= 0) throw new Error(t("Amount must be greater than 0"));
      const deltaMinor = direction === "DEPOSIT" ? mag : -mag;
      await api(`goals/${goal.id}/events`, {
        eventDate,
        deltaMinor,
        note: note.trim(),
        asOfDate: asOf,
      });
      saved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={t("Adjust {value}", goal.name)} close={close} preventBackdropClose={busy}>
      <Form className="entry-form" onSubmit={submit}>
        <div className="segmented-row">
          <button
            type="button"
            className={direction === "DEPOSIT" ? "seg-btn is-active" : "seg-btn"}
            onClick={() => setDirection("DEPOSIT")}
          >
            <ArrowDownLeft size={14} />
            {t("Allocate (+)")}
          </button>
          <button
            type="button"
            className={direction === "WITHDRAW" ? "seg-btn is-active" : "seg-btn"}
            onClick={() => setDirection("WITHDRAW")}
            disabled={goal.allocatedMinor <= 0}
          >
            <ArrowUpRight size={14} />
            {t("Release (−)")}
          </button>
        </div>

        <div className="goal-adjust-context">
          <span>
            {t("Saved")}: <b>{money(goal.allocatedMinor)}</b> / {money(goal.targetMinor)}
          </span>
          <span>
            {t("Free liquid")}: <b>{money(freeLiquidMinor)}</b>
          </span>
        </div>

        <div className="form-grid">
          <label>
            {t("Amount (CNY)")}
            <input
              required
              autoFocus
              type="number"
              inputMode="decimal"
              min="0.01"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="1000.00"
            />
          </label>
          <label>
            {t("Date")}
            <input type="date" required value={eventDate} onChange={(e) => setEventDate(e.target.value)} />
          </label>
        </div>

        {direction === "DEPOSIT" && goal.remainingMinor > 0 && (
          <div className="quick-fill-row">
            {goal.suggestedMonthlyMinor && (
              <button
                type="button"
                className="chip-btn"
                onClick={() => setAmount((goal.suggestedMonthlyMinor! / 100).toFixed(2))}
              >
                {t("Monthly pace")} ({money(goal.suggestedMonthlyMinor)})
              </button>
            )}
            <button
              type="button"
              className="chip-btn"
              onClick={() => setAmount((goal.remainingMinor / 100).toFixed(2))}
            >
              {t("Fill remaining")} ({money(goal.remainingMinor)})
            </button>
          </div>
        )}

        <label>
          {t("Note")} <span className="muted">{t("(optional)")}</span>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t(direction === "DEPOSIT" ? "e.g. Monthly set-aside" : "e.g. Reallocated")}
          />
        </label>

        {error && <Alert>{error}</Alert>}
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={close} disabled={busy}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={busy}>
            {t(busy ? "Saving…" : direction === "DEPOSIT" ? "Allocate" : "Release")}
          </button>
        </div>
      </Form>
    </Modal>
  );
}

/* ============================================================
   Goal Allocation History Modal
   ============================================================ */
function GoalHistoryModal({
  goal,
  asOf,
  close,
  changed,
}: {
  goal: GoalView;
  asOf: string;
  close: () => void;
  changed: () => void;
}) {
  const { t, date, money } = useI18n();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");

  async function removeEvent(eventId: string) {
    setBusyId(eventId);
    setError("");
    try {
      await api(`goals/${goal.id}/events/${eventId}?asOfDate=${encodeURIComponent(asOf)}`, {
        method: "DELETE",
      });
      changed();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Modal title={t("{value} · Allocation history", goal.name)} close={close} size="wide">
      <div className="goal-history-summary">
        <div>
          <span>{t("Total allocated")}</span>
          <strong>{money(goal.allocatedMinor)}</strong>
        </div>
        <div>
          <span>{t("Target")}</span>
          <strong>{money(goal.targetMinor)}</strong>
        </div>
        <div>
          <span>{t("Records")}</span>
          <strong>{goal.eventCount}</strong>
        </div>
      </div>

      {error && <Alert>{error}</Alert>}

      {goal.events.length === 0 ? (
        <p className="field-hint">{t("No allocation records yet.")}</p>
      ) : (
        <div className="goal-history-list">
          {goal.events.map((ev) => (
            <div key={ev.id} className="goal-history-row">
              <div className="goal-history-meta">
                <span className="goal-history-date">{date(ev.eventDate)}</span>
                <span className="goal-history-note">{ev.note || t(ev.deltaMinor > 0 ? "Deposit" : "Withdrawal")}</span>
              </div>
              <div className="goal-history-right">
                <strong className={ev.deltaMinor > 0 ? "positive" : "negative"}>
                  {ev.deltaMinor > 0 ? "+" : ""}
                  {money(ev.deltaMinor)}
                </strong>
                {goal.status === "ACTIVE" && (
                  <button
                    type="button"
                    className="icon-btn"
                    disabled={busyId === ev.id}
                    aria-label={t("Delete record")}
                    onClick={() => removeEvent(ev.id)}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

/* ============================================================
   Fulfill & Buy Modal (bridges into native EntryForm)
   ============================================================ */
function FulfillGoalModal({
  goal,
  accounts,
  settings,
  asOf,
  close,
  fulfilled,
}: {
  goal: GoalView;
  accounts: Account[];
  settings?: UserSettings;
  asOf: string;
  close: () => void;
  fulfilled: (notice: Notice) => void;
}) {
  const { t, money } = useI18n();
  const [busyMarkOnly, setBusyMarkOnly] = useState(false);
  const [error, setError] = useState("");
  const action = goal.kind === "ASSET_PURCHASE" ? "ASSET_BUY" : "EXPENSE";

  async function markFulfilledOnly() {
    setBusyMarkOnly(true);
    setError("");
    try {
      await api(`goals/${goal.id}/fulfill`, {
        fulfilledDate: today(),
        asOfDate: asOf,
      });
      fulfilled("Savings goal fulfilled.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyMarkOnly(false);
    }
  }

  return (
    <Modal
      title={t(
        action === "ASSET_BUY" ? "Buy asset & fulfill {value}" : "Record expense & fulfill {value}",
        goal.name,
      )}
      close={close}
      size="wide"
      preventBackdropClose
    >
      <div className="goal-fulfill-banner">
        <div>
          <strong>
            {t("Reserved in pot")}: {money(goal.allocatedMinor)}
          </strong>
          <p className="field-hint">
            {t(
              action === "ASSET_BUY"
                ? "Submitting creates a fixed asset in your ledger and archives this sinking fund."
                : "Pre-marked as one-off (excluded from daily budget) and archives this sinking fund.",
            )}
          </p>
        </div>
        <button
          type="button"
          className="secondary"
          disabled={busyMarkOnly}
          onClick={markFulfilledOnly}
        >
          <Check size={14} />
          {t("Mark fulfilled only")}
        </button>
      </div>
      {error && <Alert>{error}</Alert>}
      <EntryForm
        action={action}
        accounts={accounts}
        settings={settings}
        prefill={{
          amountMinor: goal.allocatedMinor > 0 ? goal.allocatedMinor : goal.targetMinor,
          description: goal.name,
          assetName: goal.name.replace(/^Replace\s+/i, "").replace(/^换新\s*/, ""),
          usefulLifeMonths: goal.sourceAsset?.usefulLifeMonths ?? 36,
          salvageValueMinor: goal.sourceAsset?.salvageValueMinor ?? 0,
          excludeFromBudget: action === "EXPENSE",
          entryDate: today(),
        }}
        done={async (_msg, meta) => {
          try {
            await api(`goals/${goal.id}/fulfill`, {
              fulfilledDate: meta?.entryDate ?? today(),
              entryId: meta?.entryId ?? null,
              assetId: meta?.assetId ?? null,
              asOfDate: asOf,
            });
            fulfilled("Savings goal fulfilled.");
          } catch (err) {
            setError((err as Error).message);
          }
        }}
      />
    </Modal>
  );
}

/* ============================================================
   Main Goals & FIRE Workspace (/goals)
   ============================================================ */
export function GoalsWorkspace({
  accounts,
  assets,
  settings,
  asOf,
  version,
  createForAssetId,
  go,
  done,
}: {
  accounts: Account[];
  assets: ValuedAsset[];
  settings?: UserSettings;
  asOf: string;
  version: number;
  createForAssetId?: string | null;
  go: (url: string, opts?: NavigateOptions) => void;
  done: (message: Notice) => void;
}) {
  const { t, date, money } = useI18n();
  const [localVersion, setLocalVersion] = useState(0);
  const [filter, setFilter] = useState<"ACTIVE" | "FULFILLED" | "ALL">("ACTIVE");
  const [configOpen, setConfigOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createAssetSeed, setCreateAssetSeed] = useState<ValuedAsset | undefined>();
  const [editingGoal, setEditingGoal] = useState<GoalView | undefined>();
  const [adjusting, setAdjusting] = useState<{
    goal: GoalView;
    prefillAmountMinor?: number;
    prefillNote?: string;
  }>();
  const [historyGoalId, setHistoryGoalId] = useState<string | null>(null);
  const [fulfillingGoal, setFulfillingGoal] = useState<GoalView | undefined>();
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const state = useLoad(
    `goals-overview/${asOf}/${version}/${localVersion}`,
    () => api<GoalsOverviewBundle>(`goals/overview?asOfDate=${encodeURIComponent(asOf)}`),
    { keepPrevious: true },
  );

  // Support deep link /goals?createForAsset=<id> from Fixed Assets tab.
  useEffect(() => {
    if (!createForAssetId) return;
    const match = assets.find((a) => a.id === createForAssetId);
    if (match) {
      setCreateAssetSeed(match);
      setCreating(true);
      go("/goals", { replace: true, scroll: "preserve" });
    }
  }, [createForAssetId, assets, go]);

  const bundle = state.data;
  const fire = bundle?.fire;
  const goalsOverview = bundle?.goals;

  const historyGoal = useMemo(
    () => goalsOverview?.goals.find((g) => g.id === historyGoalId),
    [goalsOverview, historyGoalId],
  );

  const visibleGoals = useMemo(() => {
    const list = goalsOverview?.goals ?? [];
    if (filter === "ACTIVE") return list.filter((g) => g.status === "ACTIVE");
    if (filter === "FULFILLED") return list.filter((g) => g.status === "FULFILLED" || g.status === "CANCELLED");
    return list;
  }, [goalsOverview, filter]);

  function refresh(notice?: Notice) {
    setLocalVersion((v) => v + 1);
    if (notice) done(notice);
  }

  async function reopenGoal(goal: GoalView) {
    await api(`goals/${goal.id}`, {
      method: "PATCH",
      body: { status: "ACTIVE", asOfDate: asOf },
    });
    refresh("Savings goal reopened.");
  }

  async function removeGoal(id: string) {
    await api(`goals/${id}`, { method: "DELETE" });
    setConfirmDeleteId(null);
    refresh("Savings goal deleted.");
  }

  if (state.error) return <Alert>{state.error}</Alert>;
  if (!fire || !goalsOverview) return <p role="status">{t("Loading goals…")}</p>;

  const fiProgressPct =
    fire.metrics.progressRatio !== null
      ? Math.max(0, Math.min(100, fire.metrics.progressRatio * 100))
      : 0;
  const fiTarget = fire.metrics.fiTargetMinor;
  const poolLiquid = goalsOverview.summary.liquidNetWorthMinor;
  const poolReserved = goalsOverview.summary.totalReservedMinor;
  const poolFree = goalsOverview.summary.freeLiquidMinor;
  const poolOver = goalsOverview.summary.overAllocatedMinor;
  const poolReservedPct = poolLiquid > 0 ? Math.min(100, (poolReserved / poolLiquid) * 100) : poolReserved > 0 ? 100 : 0;

  return (
    <div className={state.stale ? "goals-stack is-stale" : "goals-stack"}>
      {/* ================= Section 1: Retirement / FIRE Milestones ================= */}
      <section className="fire-hero" aria-label={t("Retirement & financial independence")}>
        <div className="contours" aria-hidden="true">
          {Array.from({ length: 7 }, (_, i) => (
            <i key={i} style={{ inset: i * 16 }} />
          ))}
        </div>

        <div className="fire-hero-top">
          <div>
            <span className="wealth-kicker">
              <Target size={15} />
              {t("Financial independence")} · {t("As of {value}", date(fire.asOfDate))}
            </span>
            <div className="fire-hero-numbers">
              <strong className="wealth-total">{money(fire.capital.fiCapitalMinor)}</strong>
              {fiTarget > 0 && (
                <span className="fire-target-den">
                  / {money(fiTarget)}
                </span>
              )}
              {fire.metrics.progressRatio !== null && (
                <span className="fire-pct-pill">
                  {fmtPct(fire.metrics.progressRatio, 1)}
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            className="hero-report-btn"
            onClick={() => setConfigOpen(true)}
          >
            <SlidersHorizontal size={14} />
            <span>{t("Configure plan")}</span>
          </button>
        </div>

        {/* Multi-rung progress track */}
        {fiTarget > 0 ? (
          <div className="fire-track-wrap">
            <div className="fire-track">
              <div className="fire-track-fill" style={{ width: `${fiProgressPct}%` }} />
              {fire.milestones
                .filter((m) => m.targetMinor > 0 && m.targetMinor < fiTarget)
                .map((m) => {
                  const pos = Math.min(98, Math.max(2, (m.targetMinor / fiTarget) * 100));
                  return (
                    <span
                      key={m.id}
                      className={m.reached ? "fire-tick is-reached" : "fire-tick"}
                      style={{ left: `${pos}%` }}
                      title={`${t(m.label)}: ${money(m.targetMinor)}`}
                    />
                  );
                })}
            </div>
            <div className="fire-track-legend">
              <span>
                {t("FI Capital")} · {money(fire.capital.fiCapitalMinor)}
              </span>
              <span>
                {t("Standard FIRE")} ({(fire.metrics.swrRatio * 100).toFixed(1)}% SWR) · {money(fiTarget)}
              </span>
            </div>
          </div>
        ) : (
          <p className="fire-empty-hint">
            {t("Record expenses or configure a manual retirement expense target to calculate your FI milestone.")}
          </p>
        )}

        <div className="fire-kpi-grid">
          <div className="fire-kpi">
            <span>{t("Passive coverage")}</span>
            <b>{fmtPct(fire.metrics.passiveCoverageRatio, 1)}</b>
            <small>
              {money(fire.metrics.passiveMonthlyIncomeMinor)}/{t("mo")} @{" "}
              {(fire.metrics.swrRatio * 100).toFixed(1)}%
            </small>
          </div>
          <div className="fire-kpi">
            <span>{t("Liquid runway")}</span>
            <b>
              {fire.metrics.liquidRunwayMonths !== null
                ? t("{value} mo", fire.metrics.liquidRunwayMonths.toFixed(1))
                : "—"}
            </b>
            <small>{t("Free liquid cash")}</small>
          </div>
          <div className="fire-kpi">
            <span>{t("Annual burn basis")}</span>
            <b>{money(fire.metrics.effectiveAnnualExpenseMinor)}</b>
            <small>
              {fire.plan.expenseMode === "MANUAL"
                ? t("Manual target")
                : t("Auto accrual · {value}m", fire.trailing.observedMonths)}
            </small>
          </div>
          <div className="fire-kpi">
            <span>{t("Projected FI")}</span>
            <b>
              {fire.metrics.monthsToFi === 0
                ? t("Reached")
                : fire.metrics.projectedFiMonth ?? "—"}
            </b>
            <small>{fmtMonthsRemaining(fire.metrics.monthsToFi, t)}</small>
          </div>
        </div>
      </section>

      <div className="fire-detail-grid">
        <div className="fire-main-stack">
          <FireProjectionChart fire={fire} />

          <section className="panel fire-capital-panel">
            <div className="panel-head-row">
              <div className="card-caption">{t("FI capital composition")}</div>
              <span className="sub">{t("Excludes fixed assets")}</span>
            </div>
            <dl className="fire-bridge-dl">
              <div>
                <dt>{t("Liquid net worth")}</dt>
                <dd>{money(fire.capital.liquidNetWorthMinor)}</dd>
              </div>
              <div>
                <dt>{t("Investment net")}</dt>
                <dd>{money(fire.capital.investmentNetMinor)}</dd>
              </div>
              {fire.capital.excludedAccountsMinor !== 0 && (
                <div>
                  <dt>{t("Excluded accounts")}</dt>
                  <dd>−{money(fire.capital.excludedAccountsMinor)}</dd>
                </div>
              )}
              {fire.capital.deductedSinkingFundsMinor > 0 && (
                <div>
                  <dt>{t("Reserved in sinking funds")}</dt>
                  <dd>−{money(fire.capital.deductedSinkingFundsMinor)}</dd>
                </div>
              )}
              <div className="fire-bridge-total">
                <dt>{t("FI Capital")}</dt>
                <dd>{money(fire.capital.fiCapitalMinor)}</dd>
              </div>
            </dl>
          </section>
        </div>

        <section className="panel fire-milestones-panel">
          <div className="panel-head-row">
            <div className="card-caption">
              <span className="small-icon sand">
                <Sparkles size={15} />
              </span>
              {t("Retirement milestones")}
            </div>
            <span className="sub">
              {fire.milestones.filter((m) => m.reached).length}/{fire.milestones.length} {t("reached")}
            </span>
          </div>
          {fire.milestones.length === 0 ? (
            <p className="field-hint">{t("Configure your target expenses to generate milestones.")}</p>
          ) : (
            <div className="milestone-list">
              {fire.milestones.map((m) => {
                const pct = m.progressRatio !== null ? Math.min(100, Math.max(0, m.progressRatio * 100)) : 0;
                return (
                  <div key={m.id} className={m.reached ? "milestone-row is-reached" : "milestone-row"}>
                    <div className="milestone-head">
                      <span className="milestone-name">
                        {m.reached ? <CheckCircle2 size={15} className="positive" /> : <Clock size={14} className="muted-icon" />}
                        {t(m.label)}
                      </span>
                      <span className="milestone-target">{money(m.targetMinor)}</span>
                    </div>
                    <div className="bar light slim">
                      <span
                        style={{
                          width: `${pct}%`,
                          background: m.reached ? "#2f6b48" : m.kind === "STANDARD_FIRE" ? "#c99537" : "#3d4832",
                        }}
                      />
                    </div>
                    <div className="milestone-foot">
                      <span>{fmtPct(m.progressRatio, 0)}</span>
                      <span className="sub">
                        {m.reached
                          ? t("Reached")
                          : m.projectedDate
                            ? `${m.projectedDate} · ${fmtMonthsRemaining(m.monthsRemaining, t)}`
                            : t("Not within 50y")}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* ================= Section 2: Sinking Funds (Consumption Pots) ================= */}
      <section className="goals-section">
        <div className="section-heading goals-section-head">
          <div>
            <h2>{t("Sinking funds")}</h2>
            <p className="sub">
              {t("Virtual pots earmarked from liquid cash — zero ledger pollution, closes the loop with fixed assets.")}
            </p>
          </div>
          <div className="goals-head-actions">
            <div className="filter-pills" role="tablist" aria-label={t("Filter goals")}>
              {(["ACTIVE", "FULFILLED", "ALL"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={filter === k}
                  className={filter === k ? "pill is-active" : "pill"}
                  onClick={() => setFilter(k)}
                >
                  {t(k === "ACTIVE" ? "Active" : k === "FULFILLED" ? "Fulfilled" : "All")}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="primary"
              onClick={() => {
                setCreateAssetSeed(undefined);
                setCreating(true);
              }}
            >
              <Plus size={15} />
              {t("New goal")}
            </button>
          </div>
        </div>

        {/* Liquid Allocation Pool Bar */}
        <section className="panel pool-bar-panel">
          <div className="pool-stats">
            <div>
              <span>{t("Liquid net worth")}</span>
              <strong>{money(poolLiquid)}</strong>
            </div>
            <div>
              <span>{t("Reserved in active goals")}</span>
              <strong>{money(poolReserved)}</strong>
            </div>
            <div>
              <span>{t(poolOver > 0 ? "Over-allocated" : "Free unallocated liquid")}</span>
              <strong className={poolOver > 0 ? "negative" : "positive"}>
                {money(poolOver > 0 ? -poolOver : poolFree)}
              </strong>
            </div>
          </div>
          <div className="bar light">
            <span
              style={{
                width: `${poolReservedPct}%`,
                background: poolOver > 0 ? "#b54534" : "#2f6b48",
              }}
            />
          </div>
          {poolOver > 0 && (
            <div className="pool-warn" role="status">
              <AlertTriangle size={14} />
              <span>
                {t(
                  "Active sinking funds exceed current liquid net worth by {value}. Consider releasing some allocation.",
                  money(poolOver),
                )}
              </span>
            </div>
          )}
        </section>

        {/* Goal Cards Grid */}
        {visibleGoals.length === 0 ? (
          <div className="panel empty">
            <span className="empty-icon">
              <PiggyBank />
            </span>
            <strong>{t(filter === "FULFILLED" ? "No fulfilled goals yet" : "No sinking funds yet")}</strong>
            <p>
              {t(
                "Create a pot for a planned purchase, trip, or fixed-asset replacement without cluttering your accounts.",
              )}
            </p>
            {filter !== "FULFILLED" && (
              <button
                type="button"
                className="primary"
                onClick={() => {
                  setCreateAssetSeed(undefined);
                  setCreating(true);
                }}
              >
                <Plus size={15} />
                {t("New goal")}
              </button>
            )}
          </div>
        ) : (
          <div className="goals-grid">
            {visibleGoals.map((goal) => {
              const pct = Math.min(100, Math.max(0, goal.progressRatio * 100));
              const deprPct =
                goal.sourceAsset && goal.targetMinor > 0
                  ? Math.min(100, Math.max(0, (goal.sourceAsset.accumulatedDepreciationMinor / goal.targetMinor) * 100))
                  : null;
              const resaleProceeds = goal.sourceAsset?.disposedProceedsMinor ?? 0;
              const showResaleNudge =
                goal.status === "ACTIVE" &&
                goal.sourceAsset?.status === "DISPOSED" &&
                resaleProceeds > 0 &&
                !goal.events.some((e) => e.note.includes("Resale") || e.note.includes("二手回款"));

              return (
                <section
                  key={goal.id}
                  className={
                    goal.status === "FULFILLED"
                      ? "panel goal-card is-fulfilled"
                      : goal.isReady
                        ? "panel goal-card is-ready"
                        : "panel goal-card"
                  }
                >
                  <div className="goal-card-top">
                    <div className="goal-badges">
                      <span className={goal.kind === "ASSET_PURCHASE" ? "goal-badge sand" : "goal-badge sage"}>
                        {goal.kind === "ASSET_PURCHASE" ? <Box size={12} /> : <ShoppingBag size={12} />}
                        {t(goal.kind === "ASSET_PURCHASE" ? "Asset" : "Expense")}
                      </span>
                      {goal.status === "ACTIVE" && goal.isReady && (
                        <span className="goal-badge gold">{t("Ready to buy")}</span>
                      )}
                      {goal.status === "FULFILLED" && (
                        <span className="goal-badge done">{t("Fulfilled")}</span>
                      )}
                      {goal.status === "CANCELLED" && (
                        <span className="goal-badge muted">{t("Cancelled")}</span>
                      )}
                    </div>
                    {goal.status === "ACTIVE" && (
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={t("Edit goal")}
                        onClick={() => setEditingGoal(goal)}
                      >
                        <Pencil size={14} />
                      </button>
                    )}
                  </div>

                  <h3 className="goal-title">{goal.name}</h3>

                  {goal.sourceAsset && (
                    <div className="goal-asset-link">
                      <Box size={13} />
                      <span>
                        {t("Replaces {value}", goal.sourceAsset.name)}
                        {goal.sourceAsset.status === "DISPOSED" ? ` (${t("Sold")})` : ""}
                      </span>
                    </div>
                  )}

                  {goal.fulfilledAsset && (
                    <button
                      type="button"
                      className="goal-asset-link is-clickable"
                      onClick={() => go("/accounts?tab=assets", { scroll: "top" })}
                    >
                      <CheckCircle2 size={13} />
                      <span>{t("Linked asset: {value}", goal.fulfilledAsset.name)}</span>
                    </button>
                  )}

                  <div className="goal-amounts">
                    <strong>{money(goal.allocatedMinor)}</strong>
                    <span className="sub">
                      / {money(goal.targetMinor)} · <b>{Math.round(goal.progressRatio * 100)}%</b>
                    </span>
                  </div>

                  <div className="goal-bar-wrap">
                    <div className="bar light">
                      <span
                        style={{
                          width: `${pct}%`,
                          background: goal.status === "FULFILLED" || goal.isReady ? "#2f6b48" : "#c99537",
                        }}
                      />
                    </div>
                    {deprPct !== null && deprPct > 0 && (
                      <span
                        className="depr-watermark"
                        style={{ left: `${Math.min(98, Math.max(2, deprPct))}%` }}
                        title={t(
                          "Accumulated depreciation: {value}",
                          money(goal.sourceAsset!.accumulatedDepreciationMinor),
                        )}
                      />
                    )}
                  </div>

                  {goal.sourceAsset && (
                    <div className="goal-depr-hint">
                      <span>
                        {t("Wear (depreciated)")}: <b>{money(goal.sourceAsset.accumulatedDepreciationMinor)}</b>
                      </span>
                      <span className={goal.allocatedMinor >= goal.sourceAsset.accumulatedDepreciationMinor ? "positive" : "warn-text"}>
                        {goal.allocatedMinor >= goal.sourceAsset.accumulatedDepreciationMinor
                          ? t("Ahead of wear")
                          : t(
                              "{value} behind wear",
                              money(goal.sourceAsset.accumulatedDepreciationMinor - goal.allocatedMinor),
                            )}
                      </span>
                    </div>
                  )}

                  <div className="goal-meta-row">
                    {goal.status === "FULFILLED" && goal.fulfilledDate ? (
                      <span className="sub">{t("Fulfilled on {value}", date(goal.fulfilledDate))}</span>
                    ) : goal.targetDate ? (
                      <span className="sub">{t("Target {value}", date(goal.targetDate))}</span>
                    ) : (
                      <span className="sub">{t("No deadline")}</span>
                    )}
                    {goal.suggestedMonthlyMinor && (
                      <span className="goal-pace">
                        {t("{value}/mo needed", money(goal.suggestedMonthlyMinor))}
                      </span>
                    )}
                  </div>

                  {showResaleNudge && (
                    <div className="resale-nudge">
                      <span>
                        {t("Old asset sold for {value} — add to pot?", money(resaleProceeds))}
                      </span>
                      <button
                        type="button"
                        className="text-btn"
                        onClick={() =>
                          setAdjusting({
                            goal,
                            prefillAmountMinor: resaleProceeds,
                            prefillNote: t("Resale proceeds: {value}", goal.sourceAsset!.name),
                          })
                        }
                      >
                        {t("Add proceeds")}
                      </button>
                    </div>
                  )}

                  {goal.notes && <p className="goal-notes">{goal.notes}</p>}

                  <div className="goal-card-actions">
                    {goal.status === "ACTIVE" ? (
                      <>
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => setAdjusting({ goal })}
                        >
                          <Plus size={14} />
                          {t("Allocate")}
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => setHistoryGoalId(goal.id)}
                        >
                          <History size={14} />
                          {goal.eventCount}
                        </button>
                        <button
                          type="button"
                          className={goal.isReady ? "primary" : "secondary"}
                          onClick={() => setFulfillingGoal(goal)}
                        >
                          <Check size={14} />
                          {t("Buy & fulfill")}
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => setHistoryGoalId(goal.id)}
                        >
                          <History size={14} />
                          {t("History")} ({goal.eventCount})
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => reopenGoal(goal)}
                        >
                          <RotateCcw size={14} />
                          {t("Reopen")}
                        </button>
                        {confirmDeleteId === goal.id ? (
                          <button
                            type="button"
                            className="danger-btn"
                            onClick={() => removeGoal(goal.id)}
                          >
                            {t("Confirm delete")}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => setConfirmDeleteId(goal.id)}
                          >
                            <Trash2 size={14} />
                            {t("Delete")}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </section>

      {/* ================= Modals ================= */}
      {configOpen && (
        <FireConfigModal
          fire={fire}
          close={() => setConfigOpen(false)}
          saved={() => {
            setConfigOpen(false);
            refresh("Retirement plan saved.");
          }}
        />
      )}

      {(creating || editingGoal) && (
        <GoalEditorModal
          initialGoal={editingGoal}
          initialAsset={createAssetSeed}
          assets={assets}
          asOf={asOf}
          close={() => {
            setCreating(false);
            setEditingGoal(undefined);
            setCreateAssetSeed(undefined);
          }}
          saved={(notice) => {
            setCreating(false);
            setEditingGoal(undefined);
            setCreateAssetSeed(undefined);
            refresh(notice);
          }}
        />
      )}

      {adjusting && (
        <GoalAdjustModal
          goal={adjusting.goal}
          freeLiquidMinor={poolFree}
          asOf={asOf}
          prefillAmountMinor={adjusting.prefillAmountMinor}
          prefillNote={adjusting.prefillNote}
          close={() => setAdjusting(undefined)}
          saved={() => {
            setAdjusting(undefined);
            refresh("Goal allocation recorded.");
          }}
        />
      )}

      {historyGoal && (
        <GoalHistoryModal
          goal={historyGoal}
          asOf={asOf}
          close={() => setHistoryGoalId(null)}
          changed={() => refresh("Goal allocation removed.")}
        />
      )}

      {fulfillingGoal && (
        <FulfillGoalModal
          goal={fulfillingGoal}
          accounts={accounts}
          settings={settings}
          asOf={asOf}
          close={() => setFulfillingGoal(undefined)}
          fulfilled={(notice) => {
            setFulfillingGoal(undefined);
            refresh(notice);
          }}
        />
      )}
    </div>
  );
}
