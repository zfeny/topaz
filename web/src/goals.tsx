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
  Pin,
  Plus,
  RotateCcw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
  Target,
  Trash2,
} from "lucide-react";
import {
  api,
  currencyStep,
  decimalAmount,
  fraction,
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
import { Alert, Form, Modal, Select } from "./ui";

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

function shiftYm(ym: string, offsetMonths: number): string {
  const [y, m] = ym.split("-").map(Number);
  const total = y * 12 + (m - 1) + Math.max(0, Math.min(600, Math.floor(offsetMonths)));
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${String(ny).padStart(4, "0")}-${String(nm).padStart(2, "0")}`;
}

function parseOptionalBaseMinor(raw: string, baseCurrency: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num * 10 ** fraction(baseCurrency));
}

type SandboxState = {
  expensePct: number;
  marketHaircutPct: number;
  extraMonthlyText: string;
  severanceText: string;
  sideIncomeText: string;
  cutDiscretionarySubs: boolean;
  primaryMilestoneId: string | null;
};

type LiveFireResult = {
  fire: FireSummary;
  primaryMilestone: FireSummary["milestones"][number] | null;
  isModified: boolean;
  canApplyToPlan: boolean;
  spendingChanged: boolean;
  hasShock: boolean;
  hasSideIncome: boolean;
  primaryChanged: boolean;
  survivalBurnMinor: number;
  netBurnMinor: number;
  layer1Minor: number;
  layer2Minor: number;
  totalUsableMinor: number;
  extraMonthlyMinor: number;
  severanceMinor: number;
  sideIncomeMinor: number;
};

function simulateFireClient(
  initialMinor: number,
  monthlySavingsMinor: number,
  realAnnualReturn: number,
  targets: Map<string, number>,
): { monthsByKey: Map<string, number | null>; balances: number[] } {
  const MAX_M = 600;
  const monthsByKey = new Map<string, number | null>();
  for (const [key, target] of targets.entries()) {
    if (target <= 0) monthsByKey.set(key, null);
    else if (initialMinor >= target) monthsByKey.set(key, 0);
    else monthsByKey.set(key, null);
  }
  const rMonthly = Math.pow(1 + realAnnualReturn, 1 / 12) - 1;
  const balances: number[] = [Math.round(initialMinor)];
  let bal = initialMinor;
  const remaining = new Set<string>(
    [...monthsByKey.entries()].filter(([, m]) => m === null).map(([k]) => k),
  );
  for (let m = 1; m <= MAX_M; m++) {
    bal = bal * (1 + rMonthly) + monthlySavingsMinor;
    if (!Number.isFinite(bal) || bal > Number.MAX_SAFE_INTEGER / 2) {
      bal = Number.MAX_SAFE_INTEGER / 2;
    }
    balances.push(Math.round(bal));
    for (const key of remaining) {
      const target = targets.get(key)!;
      if (target > 0 && bal >= target) {
        monthsByKey.set(key, m);
        remaining.delete(key);
      }
    }
  }
  return { monthsByKey, balances };
}

function resolvePrimaryMilestone(
  milestones: FireSummary["milestones"],
  preferredId: string | null,
): FireSummary["milestones"][number] | null {
  if (milestones.length === 0) return null;
  if (preferredId) {
    const matched = milestones.find((m) => m.id === preferredId);
    if (matched) return matched;
  }
  return milestones.find((m) => m.id === "standard_fire") ?? milestones[milestones.length - 1] ?? null;
}

function computeLiveFire(fire: FireSummary, sandbox: SandboxState, baseCurrency: string): LiveFireResult {
  const baseMonthlyMinor = fire.metrics.effectiveMonthlyExpenseMinor;
  const extraMonthlyMinor = parseOptionalBaseMinor(sandbox.extraMonthlyText, baseCurrency);
  const severanceMinor = parseOptionalBaseMinor(sandbox.severanceText, baseCurrency);
  const sideIncomeMinor = parseOptionalBaseMinor(sandbox.sideIncomeText, baseCurrency);
  const cutSubsMinor = sandbox.cutDiscretionarySubs
    ? Math.max(0, fire.subscriptions?.discretionaryMonthlyMinor ?? 0)
    : 0;

  const spendingChanged = sandbox.expensePct !== 100 || extraMonthlyMinor > 0 || cutSubsMinor > 0;
  const hasShock = sandbox.marketHaircutPct > 0 || severanceMinor > 0;
  const hasSideIncome = sideIncomeMinor > 0;
  const savedPrimaryId = fire.plan.primaryMilestoneId ?? null;
  const defaultPrimaryId = resolvePrimaryMilestone(fire.milestones, savedPrimaryId)?.id ?? null;
  const effectiveSelectedId = sandbox.primaryMilestoneId ?? defaultPrimaryId;
  const primaryChanged = effectiveSelectedId !== defaultPrimaryId;
  const isModified = spendingChanged || hasShock || hasSideIncome || primaryChanged;
  const canApplyToPlan = spendingChanged || hasSideIncome || primaryChanged;

  const survivalBurnMinor = spendingChanged
    ? Math.max(0, Math.round((baseMonthlyMinor * sandbox.expensePct) / 100) + extraMonthlyMinor - cutSubsMinor)
    : baseMonthlyMinor;
  const netBurnMinor = survivalBurnMinor - sideIncomeMinor;

  const usableLiquidMinor = Math.max(0, fire.capital.usableLiquidMinor);
  const layer1Minor = usableLiquidMinor + severanceMinor;
  const usableInvestMinor = Math.max(0, fire.capital.usableInvestmentMinor);
  const layer2Minor = Math.round((usableInvestMinor * (100 - sandbox.marketHaircutPct)) / 100);
  const totalUsableMinor = layer1Minor + layer2Minor;

  if (!spendingChanged && !hasShock && !hasSideIncome) {
    const primaryMilestone = resolvePrimaryMilestone(fire.milestones, sandbox.primaryMilestoneId);
    return {
      fire,
      primaryMilestone,
      isModified,
      canApplyToPlan,
      spendingChanged,
      hasShock,
      hasSideIncome,
      primaryChanged,
      survivalBurnMinor,
      netBurnMinor,
      layer1Minor,
      layer2Minor,
      totalUsableMinor,
      extraMonthlyMinor,
      severanceMinor,
      sideIncomeMinor,
    };
  }

  const liveAnnualExpenseMinor = spendingChanged
    ? survivalBurnMinor * 12
    : fire.metrics.effectiveAnnualExpenseMinor;
  const liveMonthlySavingsMinor =
    fire.metrics.effectiveMonthlySavingsMinor + (baseMonthlyMinor - survivalBurnMinor) + sideIncomeMinor;
  const liveFiCapitalMinor = hasShock
    ? (fire.capital.usableLiquidMinor + severanceMinor) +
      (sandbox.marketHaircutPct > 0 ? layer2Minor : fire.capital.usableInvestmentMinor)
    : fire.capital.fiCapitalMinor;

  const swrRatio = fire.metrics.swrRatio;
  const realReturnRatio = fire.metrics.realReturnRatio;
  const liveFiTargetMinor = liveAnnualExpenseMinor > 0 ? Math.round(liveAnnualExpenseMinor / swrRatio) : 0;
  const liveLeanTargetMinor = Math.round(liveFiTargetMinor * (fire.plan.leanFactorBps / 10_000));
  const liveEmergency6mMinor = Math.round(liveAnnualExpenseMinor / 2);
  const liveEmergency12mMinor = liveAnnualExpenseMinor;

  let liveCoastTargetMinor: number | null = null;
  if (
    fire.plan.currentAge !== null &&
    fire.plan.coastTargetAge !== null &&
    fire.plan.coastTargetAge > fire.plan.currentAge &&
    liveFiTargetMinor > 0
  ) {
    const years = fire.plan.coastTargetAge - fire.plan.currentAge;
    const factor = Math.pow(1 + realReturnRatio, years);
    if (Number.isFinite(factor) && factor > 0) {
      liveCoastTargetMinor = Math.round(liveFiTargetMinor / factor);
    }
  }

  const simTargets = new Map<string, number>();
  if (liveEmergency6mMinor > 0) simTargets.set("emergency_6m", liveEmergency6mMinor);
  if (liveEmergency12mMinor > 0) simTargets.set("emergency_12m", liveEmergency12mMinor);
  if (liveCoastTargetMinor !== null && liveCoastTargetMinor > 0) {
    simTargets.set("coast_fire", liveCoastTargetMinor);
  }
  if (liveLeanTargetMinor > 0) simTargets.set("lean_fire", liveLeanTargetMinor);
  if (liveFiTargetMinor > 0) simTargets.set("standard_fire", liveFiTargetMinor);
  for (const cm of fire.plan.customMilestones) {
    simTargets.set(`custom:${cm.id}`, cm.targetMinor);
  }

  const { monthsByKey, balances } = simulateFireClient(
    liveFiCapitalMinor,
    liveMonthlySavingsMinor,
    realReturnRatio,
    simTargets,
  );
  const asOfYm = fire.asOfDate.slice(0, 7);

  const makeMilestone = (
    id: string,
    label: string,
    kind: FireSummary["milestones"][number]["kind"],
    targetMinor: number,
  ): FireSummary["milestones"][number] => {
    const months = monthsByKey.get(id) ?? null;
    const reached = targetMinor > 0 && liveFiCapitalMinor >= targetMinor;
    return {
      id,
      label,
      kind,
      targetMinor,
      currentMinor: liveFiCapitalMinor,
      progressRatio: targetMinor > 0 ? liveFiCapitalMinor / targetMinor : null,
      reached,
      monthsRemaining: reached ? 0 : months,
      projectedDate: reached ? asOfYm : months !== null ? shiftYm(asOfYm, months) : null,
    };
  };

  const hiddenSet = new Set(fire.plan.hiddenBuiltInMilestones ?? []);
  const liveMilestones: FireSummary["milestones"] = [];
  if (liveEmergency6mMinor > 0 && !hiddenSet.has("EMERGENCY_6M")) {
    liveMilestones.push(makeMilestone("emergency_6m", "Emergency buffer (6m)", "EMERGENCY_6M", liveEmergency6mMinor));
  }
  if (liveEmergency12mMinor > 0 && !hiddenSet.has("EMERGENCY_12M")) {
    liveMilestones.push(makeMilestone("emergency_12m", "Safety runway (12m)", "EMERGENCY_12M", liveEmergency12mMinor));
  }
  if (liveCoastTargetMinor !== null && liveCoastTargetMinor > 0 && !hiddenSet.has("COAST_FIRE")) {
    liveMilestones.push(makeMilestone("coast_fire", "Coast FIRE", "COAST_FIRE", liveCoastTargetMinor));
  }
  if (liveLeanTargetMinor > 0 && liveLeanTargetMinor !== liveFiTargetMinor && !hiddenSet.has("LEAN_FIRE")) {
    liveMilestones.push(makeMilestone("lean_fire", "Lean FIRE", "LEAN_FIRE", liveLeanTargetMinor));
  }
  if (liveFiTargetMinor > 0 && !hiddenSet.has("STANDARD_FIRE")) {
    liveMilestones.push(makeMilestone("standard_fire", "Standard FIRE", "STANDARD_FIRE", liveFiTargetMinor));
  }
  for (const cm of fire.plan.customMilestones) {
    liveMilestones.push(makeMilestone(`custom:${cm.id}`, cm.label, "CUSTOM", cm.targetMinor));
  }
  liveMilestones.sort((a, b) => a.targetMinor - b.targetMinor);

  const primaryMilestone = resolvePrimaryMilestone(liveMilestones, sandbox.primaryMilestoneId);
  const monthsToFi = liveFiTargetMinor > 0 ? (monthsByKey.get("standard_fire") ?? null) : null;
  const projectedFiMonth = monthsToFi !== null ? shiftYm(asOfYm, monthsToFi) : null;

  const horizonBasis = primaryMilestone?.monthsRemaining ?? monthsToFi;
  const horizonMonths =
    horizonBasis !== null
      ? Math.min(600, Math.max(60, Math.ceil(horizonBasis * 1.15)))
      : 180;
  const step = horizonMonths <= 36 ? 3 : horizonMonths <= 120 ? 6 : 12;
  const liveProjection: FireSummary["projection"] = [];
  for (let m = 0; m <= horizonMonths; m += step) {
    liveProjection.push({
      monthOffset: m,
      yearMonth: shiftYm(asOfYm, m),
      projectedCapitalMinor: balances[m] ?? balances[balances.length - 1]!,
    });
  }
  if (liveProjection[liveProjection.length - 1]?.monthOffset !== horizonMonths) {
    liveProjection.push({
      monthOffset: horizonMonths,
      yearMonth: shiftYm(asOfYm, horizonMonths),
      projectedCapitalMinor: balances[horizonMonths] ?? balances[balances.length - 1]!,
    });
  }

  const passiveAnnualIncomeMinor = Math.round(Math.max(0, liveFiCapitalMinor) * swrRatio);
  const passiveMonthlyIncomeMinor = Math.round(passiveAnnualIncomeMinor / 12);
  const progressRatio = liveFiTargetMinor > 0 ? liveFiCapitalMinor / liveFiTargetMinor : null;
  const passiveCoverageRatio =
    liveAnnualExpenseMinor > 0 ? passiveAnnualIncomeMinor / liveAnnualExpenseMinor : null;
  const liquidRunwayMonths =
    survivalBurnMinor <= 0
      ? null
      : netBurnMinor <= 0
        ? Number.POSITIVE_INFINITY
        : layer1Minor / netBurnMinor;
  const fiRunwayYears =
    liveAnnualExpenseMinor > 0 ? Math.max(0, liveFiCapitalMinor) / liveAnnualExpenseMinor : null;

  const liveFire: FireSummary = {
    ...fire,
    capital: {
      ...fire.capital,
      usableLiquidMinor: fire.capital.usableLiquidMinor + severanceMinor,
      usableInvestmentMinor:
        sandbox.marketHaircutPct > 0 ? layer2Minor : fire.capital.usableInvestmentMinor,
      fiCapitalMinor: liveFiCapitalMinor,
    },
    metrics: {
      ...fire.metrics,
      effectiveAnnualExpenseMinor: liveAnnualExpenseMinor,
      effectiveMonthlyExpenseMinor: survivalBurnMinor,
      effectiveMonthlySavingsMinor: liveMonthlySavingsMinor,
      fiTargetMinor: liveFiTargetMinor,
      leanTargetMinor: liveLeanTargetMinor,
      coastTargetMinor: liveCoastTargetMinor,
      progressRatio,
      passiveAnnualIncomeMinor,
      passiveMonthlyIncomeMinor,
      passiveCoverageRatio,
      liquidRunwayMonths,
      fiRunwayYears,
      monthsToFi,
      projectedFiMonth,
    },
    milestones: liveMilestones,
    projection: liveProjection,
  };

  return {
    fire: liveFire,
    primaryMilestone,
    isModified,
    canApplyToPlan,
    spendingChanged,
    hasShock,
    hasSideIncome,
    primaryChanged,
    survivalBurnMinor,
    netBurnMinor,
    layer1Minor,
    layer2Minor,
    totalUsableMinor,
    extraMonthlyMinor,
    severanceMinor,
    sideIncomeMinor,
  };
}

/* ============================================================
   Survival Runway & Stress Test Sandbox
   ============================================================ */
function SurvivalRunwayPanel({
  baseFire,
  live,
  sandbox,
  setExpensePct,
  setMarketHaircutPct,
  setExtraMonthlyText,
  setSeveranceText,
  setSideIncomeText,
  setCutDiscretionarySubs,
  onReset,
  onApply,
  applying,
}: {
  baseFire: FireSummary;
  live: LiveFireResult;
  sandbox: SandboxState;
  setExpensePct: (v: number) => void;
  setMarketHaircutPct: (v: number) => void;
  setExtraMonthlyText: (v: string) => void;
  setSeveranceText: (v: string) => void;
  setSideIncomeText: (v: string) => void;
  setCutDiscretionarySubs: (v: boolean) => void;
  onReset: () => void;
  onApply: () => void;
  applying: boolean;
}) {
  const { t, money, baseCurrency } = useI18n();
  const {
    expensePct,
    marketHaircutPct,
    extraMonthlyText,
    severanceText,
    sideIncomeText,
    cutDiscretionarySubs,
  } = sandbox;
  const discretionarySubsMinor = baseFire.subscriptions?.discretionaryMonthlyMinor ?? 0;
  const baseMonthlyMinor = baseFire.metrics.effectiveMonthlyExpenseMinor;
  const {
    survivalBurnMinor,
    netBurnMinor,
    layer1Minor,
    layer2Minor,
    totalUsableMinor,
    isModified,
    canApplyToPlan,
  } = live;

  const hasBurnBasis = survivalBurnMinor > 0;
  const isSelfSustaining = hasBurnBasis && netBurnMinor <= 0;
  const liquidMonths = hasBurnBasis && netBurnMinor > 0 ? layer1Minor / netBurnMinor : null;
  const totalMonths = hasBurnBasis && netBurnMinor > 0 ? totalUsableMinor / netBurnMinor : null;
  const investMonths =
    liquidMonths !== null && totalMonths !== null ? Math.max(0, totalMonths - liquidMonths) : null;

  const asOfYm = baseFire.asOfDate.slice(0, 7);
  const liquidUntil = liquidMonths !== null ? shiftYm(asOfYm, liquidMonths) : null;
  const totalUntil = totalMonths !== null ? shiftYm(asOfYm, totalMonths) : null;

  const tier: "self" | "strong" | "good" | "warn" | "danger" | "empty" = !hasBurnBasis
    ? "empty"
    : isSelfSustaining
      ? "self"
      : totalMonths! >= 24
        ? "strong"
        : totalMonths! >= 12
          ? "good"
          : totalMonths! >= 6
            ? "warn"
            : "danger";

  const tierLabel =
    tier === "self"
      ? t("Self-sustaining")
      : tier === "strong"
        ? t("Fortress (24m+)")
        : tier === "good"
          ? t("Solid (12–24m)")
          : tier === "warn"
            ? t("Baseline (6–12m)")
            : tier === "danger"
              ? t("Fragile (< 6m)")
              : t("No burn basis");

  const activePreset =
    expensePct === 100 && marketHaircutPct === 0
      ? "normal"
      : expensePct === 70 && marketHaircutPct === 20
        ? "layoff"
        : expensePct === 50 && marketHaircutPct === 40
          ? "extreme"
          : "custom";

  const gaugeScaleMonths = Math.max(24, Math.ceil((totalMonths ?? 24) / 6) * 6);
  const layer1BarPct = isSelfSustaining
    ? 100
    : liquidMonths !== null
      ? Math.min(100, (liquidMonths / gaugeScaleMonths) * 100)
      : 0;
  const layer2BarPct = isSelfSustaining
    ? 0
    : investMonths !== null
      ? Math.min(100 - layer1BarPct, (investMonths / gaugeScaleMonths) * 100)
      : 0;

  const frozenItems = [
    { label: t("Fixed assets"), amount: baseFire.capital.fixedNetMinor },
    { label: t("Locked non-liquid"), amount: baseFire.capital.lockedNonLiquidMinor },
    { label: t("Excluded accounts"), amount: baseFire.capital.excludedAccountsMinor },
    { label: t("Reserved in sinking funds"), amount: baseFire.capital.deductedSinkingFundsMinor },
  ].filter((item) => item.amount > 0);
  const frozenTotalMinor = frozenItems.reduce((acc, item) => acc + item.amount, 0);

  return (
    <section className="panel runway-panel" aria-label={t("Survival runway & stress test")}>
      <div className="runway-head">
        <div>
          <div className="card-caption">
            <span className="small-icon">
              {tier === "danger" || tier === "warn" ? (
                <ShieldAlert size={15} />
              ) : tier === "self" || tier === "strong" || tier === "good" ? (
                <ShieldCheck size={15} />
              ) : (
                <Shield size={15} />
              )}
            </span>
            {t("Survival runway & stress test")}
          </div>
          <p className="sub runway-sub">
            {t("If income stopped tomorrow, how long can your real liquid & investable cushion last?")}
          </p>
        </div>

        <div className="runway-head-right">
          <span className={`runway-tier-pill is-${tier}`}>{tierLabel}</span>
          {isModified && (
            <button type="button" className="text-btn" disabled={applying} onClick={onReset}>
              <RotateCcw size={13} />
              {t("Reset")}
            </button>
          )}
          {canApplyToPlan && (
            <button
              type="button"
              className="secondary runway-apply-btn"
              disabled={applying}
              onClick={onApply}
            >
              <Check size={13} />
              {applying ? t("Saving…") : t("Apply to plan")}
            </button>
          )}
        </div>
      </div>

      {/* Scenario presets */}
      <div className="runway-presets" role="group" aria-label={t("Stress test presets")}>
        <button
          type="button"
          className={activePreset === "normal" ? "pill is-active" : "pill"}
          onClick={() => {
            setExpensePct(100);
            setMarketHaircutPct(0);
          }}
        >
          {t("Normal (100%)")}
        </button>
        <button
          type="button"
          className={activePreset === "layoff" ? "pill is-active" : "pill"}
          onClick={() => {
            setExpensePct(70);
            setMarketHaircutPct(20);
          }}
        >
          {t("Layoff tight (-30% / -20% mkt)")}
        </button>
        <button
          type="button"
          className={activePreset === "extreme" ? "pill is-active" : "pill"}
          onClick={() => {
            setExpensePct(50);
            setMarketHaircutPct(40);
          }}
        >
          {t("Extreme crash (-50% / -40% mkt)")}
        </button>
        {discretionarySubsMinor > 0 && (
          <button
            type="button"
            className={cutDiscretionarySubs ? "pill is-active" : "pill"}
            onClick={() => setCutDiscretionarySubs(!cutDiscretionarySubs)}
          >
            {t("Cut discretionary subs (−{value}/mo)", money(discretionarySubsMinor))}
          </button>
        )}
      </div>

      {/* Main layered runway readout */}
      <div className="runway-summary-grid">
        <div className="runway-metric-card">
          <span className="runway-metric-kicker">{t("Layer 1 · Cash & liquid")}</span>
          <strong>
            {isSelfSustaining
              ? "∞"
              : liquidMonths !== null
                ? t("{value} mo", liquidMonths.toFixed(1))
                : "—"}
          </strong>
          <small>
            {money(layer1Minor)}
            {liquidUntil ? ` · ${t("Until {value}", liquidUntil)}` : ""}
          </small>
        </div>

        <div className="runway-metric-card is-accent">
          <span className="runway-metric-kicker">
            {marketHaircutPct > 0
              ? t("Total usable (investments -{value}%)", marketHaircutPct)
              : t("Layer 1 + 2 · Total usable cushion")}
          </span>
          <strong>
            {isSelfSustaining
              ? t("∞ Self-sustaining")
              : totalMonths !== null
                ? `${t("{value} mo", totalMonths.toFixed(1))} (${(totalMonths / 12).toFixed(1)} ${t("yr")})`
                : "—"}
          </strong>
          <small>
            {money(totalUsableMinor)}
            {totalUntil ? ` · ${t("Until {value}", totalUntil)}` : ""}
          </small>
        </div>

        <div className="runway-metric-card">
          <span className="runway-metric-kicker">{t("Break-even side income")}</span>
          <strong>
            {hasBurnBasis
              ? isSelfSustaining
                ? `+${money(Math.abs(netBurnMinor))}/${t("mo")}`
                : `${money(netBurnMinor)}/${t("mo")}`
              : "—"}
          </strong>
          <small>
            {isSelfSustaining
              ? t("Side income covers 100% of burn")
              : t("Survival burn {value}/mo", money(survivalBurnMinor))}
          </small>
        </div>
      </div>

      {/* Layered visual runway bar */}
      {hasBurnBasis && (
        <div className="runway-gauge-wrap">
          <div className="runway-gauge-track" aria-hidden="true">
            <div className="runway-seg-liquid" style={{ width: `${layer1BarPct}%` }} />
            <div className="runway-seg-invest" style={{ width: `${layer2BarPct}%` }} />
            {[6, 12, 24]
              .filter((m) => m < gaugeScaleMonths)
              .map((m) => (
                <span
                  key={m}
                  className="runway-gauge-tick"
                  style={{ left: `${(m / gaugeScaleMonths) * 100}%` }}
                  title={t("{value} mo", m)}
                />
              ))}
          </div>
          <div className="runway-gauge-legend">
            <span>
              <i className="legend-dot is-liquid" />
              {t("Cash & liquid")}: {money(layer1Minor)}
            </span>
            <span>
              <i className="legend-dot is-invest" />
              {t("Investments")}
              {marketHaircutPct > 0 ? ` (−${marketHaircutPct}%)` : ""}: {money(layer2Minor)}
            </span>
            <span className="sub">
              {t("Scale: {value} mo", gaugeScaleMonths)}
            </span>
          </div>
        </div>
      )}

      {/* Interactive sliders & inputs */}
      <div className="runway-controls-grid">
        <label className="runway-slider-field">
          <span className="runway-slider-head">
            <span>{t("Spending level")}</span>
            <b>
              {expensePct}% ({money(Math.round((baseMonthlyMinor * expensePct) / 100))}/{t("mo")})
            </b>
          </span>
          <input
            type="range"
            min={40}
            max={120}
            step={5}
            value={expensePct}
            onChange={(e) => setExpensePct(Number(e.target.value))}
          />
        </label>

        <label className="runway-slider-field">
          <span className="runway-slider-head">
            <span>{t("Investment crash haircut")}</span>
            <b>
              −{marketHaircutPct}% ({money(layer2Minor)})
            </b>
          </span>
          <input
            type="range"
            min={0}
            max={60}
            step={5}
            value={marketHaircutPct}
            onChange={(e) => setMarketHaircutPct(Number(e.target.value))}
          />
        </label>

        <label className="runway-input-field">
          <span>{t("Extra monthly cost ({value})", baseCurrency)}</span>
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="100"
            placeholder="0"
            value={extraMonthlyText}
            onChange={(e) => setExtraMonthlyText(e.target.value)}
          />
        </label>

        <label className="runway-input-field">
          <span>{t("Severance / one-off buffer ({value})", baseCurrency)}</span>
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="1000"
            placeholder="0"
            value={severanceText}
            onChange={(e) => setSeveranceText(e.target.value)}
          />
        </label>

        <label className="runway-input-field">
          <span>{t("Side / part-time income ({value}/mo)", baseCurrency)}</span>
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="100"
            placeholder="0"
            value={sideIncomeText}
            onChange={(e) => setSideIncomeText(e.target.value)}
          />
        </label>
      </div>

      {/* Honest frozen / excluded disclosure strip */}
      {frozenTotalMinor > 0 && (
        <div className="runway-frozen-strip">
          <span className="runway-frozen-title">
            {t("Not counted in runway ({value}):", money(frozenTotalMinor))}
          </span>
          <div className="runway-frozen-tags">
            {frozenItems.map((item) => (
              <span key={item.label} className="runway-frozen-tag">
                {item.label} · {money(item.amount)}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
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
              {(() => {
                const closeToStd = fiTarget > 0 && Math.abs(toY(leanTarget) - toY(fiTarget)) < 16;
                return (
                  <text
                    x={closeToStd ? w - padRight - 4 : padLeft + 4}
                    y={toY(leanTarget) - 5}
                    textAnchor={closeToStd ? "end" : "start"}
                    className="fire-svg-tag"
                    fill="#4d6852"
                  >
                    {t("Lean FIRE")}
                  </text>
                );
              })()}
            </g>
          )}
          {coastTarget !== null && coastTarget > 0 && coastTarget < fiTarget && (
            <g>
              <line
                x1={padLeft}
                x2={w - padRight}
                y1={toY(coastTarget)}
                y2={toY(coastTarget)}
                stroke="#8b9485"
                strokeWidth="1.1"
                strokeDasharray="2 4"
              />
              {Math.abs(toY(coastTarget) - toY(leanTarget)) > 16 &&
                Math.abs(toY(coastTarget) - toY(fiTarget)) > 16 && (
                  <text
                    x={padLeft + 4}
                    y={toY(coastTarget) - 5}
                    textAnchor="start"
                    className="fire-svg-tag"
                    fill="#6c7566"
                  >
                    {t("Coast FIRE")}
                  </text>
                )}
            </g>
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

const BUILTIN_MILESTONE_OPTIONS: { kind: FirePlanConfig["hiddenBuiltInMilestones"][number]; label: string }[] = [
  { kind: "EMERGENCY_6M", label: "Emergency buffer (6m)" },
  { kind: "EMERGENCY_12M", label: "Safety runway (12m)" },
  { kind: "COAST_FIRE", label: "Coast FIRE" },
  { kind: "LEAN_FIRE", label: "Lean FIRE" },
  { kind: "STANDARD_FIRE", label: "Standard FIRE" },
];

const DEFAULT_MILESTONE_TEMPLATES: { id: string; label: string; amount: string }[] = [
  { id: "tpl-500k", label: "500k Freedom Buffer", amount: "500000" },
  { id: "tpl-1m", label: "1M Milestone", amount: "1000000" },
  { id: "tpl-2m", label: "2M Barista FIRE", amount: "2000000" },
  { id: "tpl-5m", label: "5M Fat FIRE", amount: "5000000" },
];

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
  const { t, money, baseCurrency } = useI18n();
  const baseDivisor = 10 ** fraction(baseCurrency);
  const plan = fire.plan;
  const [expenseMode, setExpenseMode] = useState<FirePlanConfig["expenseMode"]>(plan.expenseMode);
  const [includeExtraordinary, setIncludeExtraordinary] = useState(plan.includeExtraordinaryInAuto);
  const [manualMonthlyExpense, setManualMonthlyExpense] = useState(() =>
    (plan.manualAnnualExpenseMinor / (12 * baseDivisor)).toFixed(0),
  );
  const [swrPct, setSwrPct] = useState(() => (plan.swrBps / 100).toFixed(1));
  const [realReturnPct, setRealReturnPct] = useState(() => (plan.expectedRealReturnBps / 100).toFixed(1));
  const [leanPct, setLeanPct] = useState(() => String(Math.round(plan.leanFactorBps / 100)));
  const [savingsMode, setSavingsMode] = useState<FirePlanConfig["savingsMode"]>(plan.savingsMode);
  const [manualMonthlySavings, setManualMonthlySavings] = useState(() =>
    (plan.manualMonthlySavingsMinor / baseDivisor).toFixed(0),
  );
  const [currentAge, setCurrentAge] = useState(plan.currentAge !== null ? String(plan.currentAge) : "");
  const [coastTargetAge, setCoastTargetAge] = useState(
    plan.coastTargetAge !== null ? String(plan.coastTargetAge) : "",
  );
  const [deductSinkingFunds, setDeductSinkingFunds] = useState(plan.deductSinkingFunds);
  const [excludedIds, setExcludedIds] = useState<Set<string>>(() => new Set(plan.excludedAccountIds));
  const [hiddenBuiltIns, setHiddenBuiltIns] = useState<Set<FirePlanConfig["hiddenBuiltInMilestones"][number]>>(
    () => new Set(plan.hiddenBuiltInMilestones ?? []),
  );
  const [customMilestones, setCustomMilestones] = useState(() =>
    plan.customMilestones.map((m) => ({
      id: m.id,
      label: m.label,
      amount: (m.targetMinor / baseDivisor).toFixed(0),
    })),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function toggleBuiltIn(kind: FirePlanConfig["hiddenBuiltInMilestones"][number]) {
    setHiddenBuiltIns((prev) => {
      const next = new Set(prev);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });
  }

  function addTemplateMilestone(tpl: { id: string; label: string; amount: string }) {
    setCustomMilestones((prev) => {
      if (prev.length >= 12) return prev;
      if (prev.some((m) => m.label.trim().toLowerCase() === tpl.label.toLowerCase())) return prev;
      return [...prev, { id: `${tpl.id}-${Date.now().toString(36)}`, label: tpl.label, amount: tpl.amount }];
    });
  }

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
      const monthlyExpMinor = minorUnits(manualMonthlyExpense.trim() || "0", baseCurrency);
      if (expenseMode === "MANUAL" && monthlyExpMinor <= 0) {
        throw new Error(t("Enter a positive monthly retirement expense."));
      }
      const manualAnnualExpenseMinor = Math.max(0, monthlyExpMinor * 12);
      const manualMonthlySavingsMinor = minorUnits(manualMonthlySavings.trim() || "0", baseCurrency);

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
        const targetMinor = minorUnits(cm.amount.trim(), baseCurrency);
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
          hiddenBuiltInMilestones: [...hiddenBuiltIns],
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
              {t("Expected monthly expense in retirement ({value})", baseCurrency)}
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
                {money(Math.max(0, Math.round((Number(manualMonthlyExpense) || 0) * 12 * baseDivisor)))}/{t("yr")}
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
              {t("Expected monthly net savings ({value})", baseCurrency)}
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
          <legend>{t("Milestones")}</legend>
          <small className="field-hint">{t("Toggle built-in milestones or customize your own targets:")}</small>
          <div className="milestone-builtin-checks">
            {BUILTIN_MILESTONE_OPTIONS.map((opt) => (
              <label key={opt.kind} className="toggle-row">
                <input
                  type="checkbox"
                  checked={!hiddenBuiltIns.has(opt.kind)}
                  onChange={() => toggleBuiltIn(opt.kind)}
                />
                <span>{t(opt.label)}</span>
              </label>
            ))}
          </div>
          <div className="quick-fill-row">
            {DEFAULT_MILESTONE_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className="chip-btn"
                onClick={() => addTemplateMilestone(tpl)}
              >
                + {tpl.label}
              </button>
            ))}
          </div>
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
                  placeholder={t("Amount ({value})", baseCurrency)}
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
            {customMilestones.length < 12 && (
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
  const { t, money, baseCurrency } = useI18n();
  const baseStep = currencyStep(baseCurrency);
  const isEdit = Boolean(initialGoal);

  const [name, setName] = useState(
    initialGoal?.name ?? (initialAsset ? t("Replace {value}", initialAsset.name) : ""),
  );
  const [kind, setKind] = useState<"ASSET_PURCHASE" | "EXPENSE">(
    initialGoal?.kind ?? (initialAsset ? "ASSET_PURCHASE" : "ASSET_PURCHASE"),
  );
  const [targetAmount, setTargetAmount] = useState(() =>
    initialGoal
      ? decimalAmount(initialGoal.targetMinor, baseCurrency)
      : initialAsset
        ? decimalAmount(initialAsset.purchasePriceMinor, baseCurrency)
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
        if (!targetAmount.trim()) setTargetAmount(decimalAmount(picked.purchasePriceMinor, baseCurrency));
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
      const targetMinor = minorUnits(targetAmount.trim(), baseCurrency);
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
        const initMinor = initialDeposit.trim() ? minorUnits(initialDeposit.trim(), baseCurrency) : 0;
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
            {t("Target amount ({value})", baseCurrency)}
            <input
              required
              type="number"
              inputMode="decimal"
              min={baseStep}
              step={baseStep}
              value={targetAmount}
              onChange={(e) => setTargetAmount(e.target.value)}
              placeholder="15000"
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
            <Select
              value={sourceAssetId}
              onChange={handleAssetChange}
              ariaLabel={t("Linked fixed asset to replace")}
              options={[
                { value: "", label: t("None (new purchase)") },
                ...activeAssets.map((a) => ({
                  value: a.id,
                  label: a.name,
                  meta: money(a.purchasePriceMinor),
                })),
              ]}
            />
            <small className="field-hint">
              {t("Shows accumulated depreciation as a reference marker on the savings progress bar.")}
            </small>
          </label>
        )}

        {!isEdit && (
          <label>
            {t("Initial allocation ({value})", baseCurrency)} <span className="muted">{t("(optional)")}</span>
            <input
              type="number"
              inputMode="decimal"
              min="0"
              step={baseStep}
              value={initialDeposit}
              onChange={(e) => setInitialDeposit(e.target.value)}
              placeholder="0"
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
  const { t, money, baseCurrency } = useI18n();
  const baseStep = currencyStep(baseCurrency);
  const [direction, setDirection] = useState<"DEPOSIT" | "WITHDRAW">("DEPOSIT");
  const [amount, setAmount] = useState(() =>
    prefillAmountMinor ? decimalAmount(prefillAmountMinor, baseCurrency) : "",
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
      const mag = minorUnits(amount.trim(), baseCurrency);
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
            {t("Amount ({value})", baseCurrency)}
            <input
              required
              autoFocus
              type="number"
              inputMode="decimal"
              min={baseStep}
              step={baseStep}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="1000"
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
                onClick={() => setAmount(decimalAmount(goal.suggestedMonthlyMinor!, baseCurrency))}
              >
                {t("Monthly pace")} ({money(goal.suggestedMonthlyMinor)})
              </button>
            )}
            <button
              type="button"
              className="chip-btn"
              onClick={() => setAmount(decimalAmount(goal.remainingMinor, baseCurrency))}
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
  const { t, date, money, baseCurrency } = useI18n();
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
  const { t, date, money, baseCurrency } = useI18n();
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

  const [expensePct, setExpensePct] = useState(100);
  const [marketHaircutPct, setMarketHaircutPct] = useState(0);
  const [extraMonthlyText, setExtraMonthlyText] = useState("");
  const [severanceText, setSeveranceText] = useState("");
  const [sideIncomeText, setSideIncomeText] = useState("");
  const [cutDiscretionarySubs, setCutDiscretionarySubs] = useState(false);
  const [selectedMilestoneId, setSelectedMilestoneId] = useState<string | null>(null);
  const [applyingSandbox, setApplyingSandbox] = useState(false);
  const [applyError, setApplyError] = useState("");

  const savedPrimaryId = fire?.plan.primaryMilestoneId ?? null;
  useEffect(() => {
    setSelectedMilestoneId(savedPrimaryId);
  }, [savedPrimaryId]);

  const sandbox = useMemo<SandboxState>(
    () => ({
      expensePct,
      marketHaircutPct,
      extraMonthlyText,
      severanceText,
      sideIncomeText,
      cutDiscretionarySubs,
      primaryMilestoneId: selectedMilestoneId,
    }),
    [
      expensePct,
      marketHaircutPct,
      extraMonthlyText,
      severanceText,
      sideIncomeText,
      cutDiscretionarySubs,
      selectedMilestoneId,
    ],
  );

  const live = useMemo(
    () => (fire ? computeLiveFire(fire, sandbox, baseCurrency) : null),
    [fire, sandbox, baseCurrency],
  );

  function resetSandbox() {
    setExpensePct(100);
    setMarketHaircutPct(0);
    setExtraMonthlyText("");
    setSeveranceText("");
    setSideIncomeText("");
    setCutDiscretionarySubs(false);
    setSelectedMilestoneId(savedPrimaryId);
    setApplyError("");
  }

  async function applySandboxToPlan() {
    if (!fire || !live || !live.canApplyToPlan) return;
    setApplyingSandbox(true);
    setApplyError("");
    try {
      const patch: Record<string, unknown> = {};
      if (live.primaryChanged) {
        patch.primaryMilestoneId = sandbox.primaryMilestoneId;
      }
      if (live.spendingChanged) {
        patch.expenseMode = "MANUAL";
        patch.manualAnnualExpenseMinor = live.fire.metrics.effectiveAnnualExpenseMinor;
      }
      if (live.hasSideIncome || (live.spendingChanged && fire.plan.savingsMode === "MANUAL")) {
        patch.savingsMode = "MANUAL";
        patch.manualMonthlySavingsMinor = live.fire.metrics.effectiveMonthlySavingsMinor;
      }
      await api("fire/plan", { method: "PATCH", body: patch });
      setExpensePct(100);
      setMarketHaircutPct(0);
      setExtraMonthlyText("");
      setSeveranceText("");
      setSideIncomeText("");
      setCutDiscretionarySubs(false);
      refresh("Plan updated from preview.");
    } catch (err) {
      setApplyError((err as Error).message);
    } finally {
      setApplyingSandbox(false);
    }
  }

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
  if (!fire || !live || !goalsOverview) return <p role="status">{t("Loading goals…")}</p>;

  const liveFire = live.fire;
  const primaryMilestone = live.primaryMilestone;
  const heroTargetMinor = primaryMilestone ? primaryMilestone.targetMinor : liveFire.metrics.fiTargetMinor;
  const heroProgressRatio =
    heroTargetMinor > 0 ? liveFire.capital.fiCapitalMinor / heroTargetMinor : null;
  const fiProgressPct =
    heroProgressRatio !== null ? Math.max(0, Math.min(100, heroProgressRatio * 100)) : 0;
  const heroTargetLabel = primaryMilestone
    ? primaryMilestone.id === "standard_fire"
      ? `${t(primaryMilestone.label)} (${(liveFire.metrics.swrRatio * 100).toFixed(1)}% SWR)`
      : t(primaryMilestone.label)
    : `${t("Standard FIRE")} (${(liveFire.metrics.swrRatio * 100).toFixed(1)}% SWR)`;
  const heroMonthsToTarget = primaryMilestone
    ? primaryMilestone.monthsRemaining
    : liveFire.metrics.monthsToFi;
  const heroProjectedMonth = primaryMilestone
    ? primaryMilestone.projectedDate
    : liveFire.metrics.projectedFiMonth;
  const isSelfSustainingLiquid = liveFire.metrics.liquidRunwayMonths === Number.POSITIVE_INFINITY;

  const poolLiquid = goalsOverview.summary.liquidNetWorthMinor;
  const poolReserved = goalsOverview.summary.totalReservedMinor;
  const poolFree = goalsOverview.summary.freeLiquidMinor;
  const poolOver = goalsOverview.summary.overAllocatedMinor;
  const poolReservedPct = poolLiquid > 0 ? Math.min(100, (poolReserved / poolLiquid) * 100) : poolReserved > 0 ? 100 : 0;

  return (
    <div className={state.stale ? "goals-stack is-stale" : "goals-stack"}>
      {/* ================= Section 1: Retirement / FIRE Milestones ================= */}
      <section className={live.isModified ? "fire-hero is-previewing" : "fire-hero"} aria-label={t("Retirement & financial independence")}>
        <div className="contours" aria-hidden="true">
          {Array.from({ length: 7 }, (_, i) => (
            <i key={i} style={{ inset: i * 16 }} />
          ))}
        </div>

        <div className="fire-hero-top">
          <div>
            <span className="wealth-kicker">
              <Target size={15} />
              {t("Financial independence")} · {t("As of {value}", date(liveFire.asOfDate))}
              {live.isModified && (
                <span className="fire-preview-badge">{t("Previewing")}</span>
              )}
            </span>
            <div className="fire-hero-numbers">
              <strong className="wealth-total">{money(liveFire.capital.fiCapitalMinor)}</strong>
              {heroTargetMinor > 0 && (
                <span className="fire-target-den">
                  / {money(heroTargetMinor)}
                </span>
              )}
              {heroProgressRatio !== null && (
                <span className="fire-pct-pill">
                  {fmtPct(heroProgressRatio, 1)}
                </span>
              )}
            </div>
          </div>

          <div className="fire-hero-actions">
            {liveFire.milestones.length > 1 && (
              <Select
                variant="hero"
                align="right"
                ariaLabel={t("Primary target")}
                value={primaryMilestone?.id ?? ""}
                onChange={(val) => setSelectedMilestoneId(val || null)}
                options={liveFire.milestones.map((m) => ({
                  value: m.id,
                  label: t(m.label),
                  meta: money(m.targetMinor),
                }))}
              />
            )}
            <button
              type="button"
              className="hero-report-btn"
              onClick={() => setConfigOpen(true)}
            >
              <SlidersHorizontal size={14} />
              <span>{t("Configure plan")}</span>
            </button>
          </div>
        </div>

        {live.isModified && (
          <div className="fire-preview-bar" role="status">
            <span className="fire-preview-note">
              {live.canApplyToPlan
                ? live.hasShock
                  ? t("Live preview active — Apply saves spending/target to plan and clears crash shocks.")
                  : t("Live preview active — Reset to discard or Apply to save into your plan.")
                : t("Stress shock preview active (balance shocks are temporary and not saved to ledger).")}
            </span>
            <div className="fire-preview-actions">
              <button
                type="button"
                className="fire-hero-ghost-btn"
                disabled={applyingSandbox}
                onClick={resetSandbox}
              >
                <RotateCcw size={13} />
                {t("Reset")}
              </button>
              {live.canApplyToPlan && (
                <button
                  type="button"
                  className="fire-hero-apply-btn"
                  disabled={applyingSandbox}
                  onClick={applySandboxToPlan}
                >
                  <Check size={13} />
                  {applyingSandbox ? t("Saving…") : t("Apply to plan")}
                </button>
              )}
            </div>
          </div>
        )}
        {applyError && <Alert>{applyError}</Alert>}

        {/* Multi-rung progress track */}
        {heroTargetMinor > 0 ? (
          <div className="fire-track-wrap">
            <div className="fire-track">
              <div className="fire-track-fill" style={{ width: `${fiProgressPct}%` }} />
              {liveFire.milestones
                .filter((m) => m.targetMinor > 0 && m.targetMinor < heroTargetMinor)
                .map((m) => {
                  const pos = Math.min(98, Math.max(2, (m.targetMinor / heroTargetMinor) * 100));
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
                {t("FI Capital")} · {money(liveFire.capital.fiCapitalMinor)}
              </span>
              <span>
                {heroTargetLabel} · {money(heroTargetMinor)}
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
            <b>{fmtPct(liveFire.metrics.passiveCoverageRatio, 1)}</b>
            <small>
              {money(liveFire.metrics.passiveMonthlyIncomeMinor)}/{t("mo")} @{" "}
              {(liveFire.metrics.swrRatio * 100).toFixed(1)}%
            </small>
          </div>
          <div className="fire-kpi">
            <span>{t("Liquid runway")}</span>
            <b>
              {isSelfSustainingLiquid
                ? "∞"
                : liveFire.metrics.liquidRunwayMonths !== null
                  ? t("{value} mo", liveFire.metrics.liquidRunwayMonths.toFixed(1))
                  : "—"}
            </b>
            <small>
              {isSelfSustainingLiquid
                ? t("Side income covers 100% of burn")
                : live.isModified
                  ? t("Under current scenario")
                  : t("Free liquid cash")}
            </small>
          </div>
          <div className="fire-kpi">
            <span>{t("Annual burn basis")}</span>
            <b>{money(liveFire.metrics.effectiveAnnualExpenseMinor)}</b>
            <small>
              {live.spendingChanged
                ? t("Preview ({value}%)", expensePct)
                : liveFire.plan.expenseMode === "MANUAL"
                  ? t("Manual target")
                  : t("Auto accrual · {value}m", liveFire.trailing.observedMonths)}
            </small>
          </div>
          <div className="fire-kpi">
            <span>{t("Projected FI")}</span>
            <b>
              {heroMonthsToTarget === 0
                ? t("Reached")
                : heroProjectedMonth ?? "—"}
            </b>
            <small>{fmtMonthsRemaining(heroMonthsToTarget, t)}</small>
          </div>
        </div>
      </section>

      <SurvivalRunwayPanel
        baseFire={fire}
        live={live}
        sandbox={sandbox}
        setExpensePct={setExpensePct}
        setMarketHaircutPct={setMarketHaircutPct}
        setExtraMonthlyText={setExtraMonthlyText}
        setSeveranceText={setSeveranceText}
        setSideIncomeText={setSideIncomeText}
        setCutDiscretionarySubs={setCutDiscretionarySubs}
        onReset={resetSandbox}
        onApply={applySandboxToPlan}
        applying={applyingSandbox}
      />

      <div className="fire-detail-grid">
        <div className="fire-main-stack">
          <FireProjectionChart fire={liveFire} />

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
              {sandbox.marketHaircutPct > 0 && fire.capital.usableInvestmentMinor > live.layer2Minor && (
                <div>
                  <dt>
                    {t("Investment crash haircut")} (−{sandbox.marketHaircutPct}%)
                  </dt>
                  <dd>−{money(fire.capital.usableInvestmentMinor - live.layer2Minor)}</dd>
                </div>
              )}
              {live.severanceMinor > 0 && (
                <div>
                  <dt>{t("Severance / one-off buffer")}</dt>
                  <dd>+{money(live.severanceMinor)}</dd>
                </div>
              )}
              <div className="fire-bridge-total">
                <dt>{t("FI Capital")}</dt>
                <dd>{money(liveFire.capital.fiCapitalMinor)}</dd>
              </div>
              {(fire.capital.lockedNonLiquidMinor !== 0 || fire.capital.fixedNetMinor !== 0) && (
                <div className="fire-bridge-muted">
                  <dt>{t("Excluded by design (locked + fixed)")}</dt>
                  <dd>
                    {money(fire.capital.lockedNonLiquidMinor + fire.capital.fixedNetMinor)}
                  </dd>
                </div>
              )}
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
            <div className="milestone-head-right">
              <span className="sub">
                {liveFire.milestones.filter((m) => m.reached).length}/{liveFire.milestones.length} {t("reached")}
              </span>
              <button
                type="button"
                className="text-btn"
                onClick={() => setConfigOpen(true)}
              >
                <Pencil size={13} />
                {t("Customize")}
              </button>
            </div>
          </div>
          {liveFire.milestones.length === 0 ? (
            <p className="field-hint">{t("Configure your target expenses to generate milestones.")}</p>
          ) : (
            <div className="milestone-list">
              {liveFire.milestones.map((m) => {
                const pct = m.progressRatio !== null ? Math.min(100, Math.max(0, m.progressRatio * 100)) : 0;
                const isPrimary = primaryMilestone?.id === m.id;
                return (
                  <div
                    key={m.id}
                    className={`milestone-row${m.reached ? " is-reached" : ""}${isPrimary ? " is-primary" : ""}`}
                  >
                    <div className="milestone-head">
                      <span className="milestone-name">
                        {m.reached ? <CheckCircle2 size={15} className="positive" /> : <Clock size={14} className="muted-icon" />}
                        {t(m.label)}
                        {isPrimary && <span className="milestone-primary-tag">{t("Main")}</span>}
                      </span>
                      <div className="milestone-head-actions">
                        <span className="milestone-target">{money(m.targetMinor)}</span>
                        {!isPrimary && (
                          <button
                            type="button"
                            className="icon-btn milestone-pin-btn"
                            title={t("Set as main target")}
                            aria-label={t("Set as main target")}
                            onClick={() => setSelectedMilestoneId(m.id)}
                          >
                            <Pin size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="bar light slim">
                      <span
                        style={{
                          width: `${pct}%`,
                          background: m.reached ? "#2f6b48" : isPrimary ? "#c99537" : "#3d4832",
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
