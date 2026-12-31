import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  Box,
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FileSpreadsheet,
  Printer,
  ShieldCheck,
  Target,
  TrendingUp,
} from "lucide-react";
import { formatPeriodReportMarkdown } from "../../src/shared/report-markdown";
import type { BalanceSheetGroupKey } from "../../src/engine/period-report";
import { api, shiftMonth, today, useLoad, type PeriodReportData } from "./data";
import { DISPLAY_CURRENCIES, useI18n, type DisplayCurrency, type Notice } from "./i18n";
import type { NavigateOptions } from "./nav";
import { Alert, Select } from "./ui";

type PresetKey = "thisMonth" | "thisQuarter" | "thisYear" | "lastYear" | "last12m" | "custom";

function monthBounds() {
  const curMonth = today().slice(0, 7);
  const end = new Date(curMonth + "-01T12:00:00Z");
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return { fromDate: `${curMonth}-01`, toDate: end.toISOString().slice(0, 10) };
}

function yearBounds(year: number) {
  return { fromDate: `${year}-01-01`, toDate: `${year}-12-31` };
}

function last12mBounds() {
  const curMonth = today().slice(0, 7);
  const startMonth = shiftMonth(curMonth, -11);
  const end = new Date(curMonth + "-01T12:00:00Z");
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return { fromDate: `${startMonth}-01`, toDate: end.toISOString().slice(0, 10) };
}

function quarterBounds() {
  const now = today();
  const year = Number(now.slice(0, 4));
  const m = Number(now.slice(5, 7));
  const qStart = Math.floor((m - 1) / 3) * 3 + 1;
  const qEnd = qStart + 2;
  const end = new Date(`${year}-${String(qEnd).padStart(2, "0")}-01T12:00:00Z`);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return {
    fromDate: `${year}-${String(qStart).padStart(2, "0")}-01`,
    toDate: end.toISOString().slice(0, 10),
  };
}

function detectPreset(fromDate: string, toDate: string): PresetKey {
  const tm = monthBounds();
  if (fromDate === tm.fromDate && toDate === tm.toDate) return "thisMonth";
  const curYear = Number(today().slice(0, 4));
  const ty = yearBounds(curYear);
  if (fromDate === ty.fromDate && toDate === ty.toDate) return "thisYear";
  const ly = yearBounds(curYear - 1);
  if (fromDate === ly.fromDate && toDate === ly.toDate) return "lastYear";
  const l12 = last12mBounds();
  if (fromDate === l12.fromDate && toDate === l12.toDate) return "last12m";
  const q = quarterBounds();
  if (fromDate === q.fromDate && toDate === q.toDate) return "thisQuarter";
  return "custom";
}

function fullYearOf(fromDate: string, toDate: string): number | null {
  const m = /^(\d{4})-01-01$/.exec(fromDate);
  if (m && toDate === `${m[1]}-12-31`) return Number(m[1]);
  return null;
}

function fmtPct(ratio: number | null, digits = 1): string {
  if (ratio === null || !Number.isFinite(ratio)) return "—";
  return `${(ratio * 100).toFixed(digits)}%`;
}

function fmtSigned(minor: number, money: (m: number) => string): string {
  return minor > 0 ? `+${money(minor)}` : money(minor);
}

function shortMonthLabel(ym: string, locale: string, showYear: boolean): string {
  const monthNum = Number(ym.slice(5, 7));
  if (locale === "zh-CN") {
    return showYear ? `${ym.slice(2, 4)}/${monthNum}月` : `${monthNum}月`;
  }
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const label = names[monthNum - 1] ?? ym;
  return showYear ? `${label} '${ym.slice(2, 4)}` : label;
}

function niceAxisMax(rawMax: number): number {
  if (rawMax <= 0) return 10_000;
  const target = rawMax * 1.12;
  const pow = 10 ** Math.floor(Math.log10(target));
  const scaled = target / pow;
  const nice = scaled <= 1 ? 1 : scaled <= 1.2 ? 1.2 : scaled <= 1.6 ? 1.6 : scaled <= 2 ? 2 : scaled <= 2.4 ? 2.4 : scaled <= 3 ? 3 : scaled <= 4 ? 4 : scaled <= 5 ? 5 : scaled <= 6 ? 6 : scaled <= 8 ? 8 : 10;
  return Math.round(nice * pow);
}

const GROUP_META: Record<BalanceSheetGroupKey, { label: string; color: string }> = {
  LIQUID_ASSETS: { label: "Liquid cash & banks", color: "#2f6b48" },
  INVESTMENT: { label: "Investments", color: "#d89d34" },
  RESTRICTED_SAVINGS: { label: "Non-liquid savings", color: "#5f7d65" },
  RECEIVABLE: { label: "Receivables", color: "#78828a" },
  FIXED: { label: "Fixed assets (net)", color: "#4e7076" },
  CREDIT_LIABILITIES: { label: "Credit & liabilities", color: "#b54534" },
  LONG_TERM_LIABILITIES: { label: "Loans & mortgages", color: "#8f3f3a" },
};

/* ============================================================
   Block 2: Net Worth Bridge Waterfall (Pure SVG)
   ============================================================ */

type BridgeBar = {
  key: string;
  label: string;
  value: number;
  start: number;
  end: number;
  kind: "opening" | "closing" | "positive" | "regular" | "oneoff" | "depr" | "negative";
};

function NetWorthBridge({ report }: { report: PeriodReportData }) {
  const { t, money, compactMoney } = useI18n();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const activeKey = hoveredKey ?? selectedKey;
  const { bridge, summary } = report;

  const bars = useMemo<BridgeBar[]>(() => {
    const steps: BridgeBar[] = [];
    let running = bridge.openingNetWorth;
    steps.push({
      key: "opening",
      label: t("Opening balance"),
      value: bridge.openingNetWorth,
      start: 0,
      end: bridge.openingNetWorth,
      kind: "opening",
    });

    const pushDelta = (
      key: string,
      label: string,
      delta: number,
      kind: BridgeBar["kind"],
      always = false,
    ) => {
      if (!always && delta === 0) return;
      const start = running;
      running += delta;
      steps.push({ key, label, value: delta, start, end: running, kind });
    };

    pushDelta("income", t("Operating income"), bridge.operatingIncome, "positive", true);
    pushDelta("regular", t("Daily spend"), bridge.regularExpense, "regular", true);
    pushDelta("oneoff", t("One-off"), bridge.extraordinaryExpense, "oneoff");
    pushDelta(
      "reval",
      t("Revaluation"),
      bridge.investmentRevaluation,
      bridge.investmentRevaluation >= 0 ? "positive" : "negative",
    );
    pushDelta(
      "realizedFx",
      t("Realized FX"),
      bridge.realizedFx,
      bridge.realizedFx >= 0 ? "positive" : "negative",
    );
    pushDelta("depr", t("Depreciation"), bridge.depreciation, "depr");
    pushDelta(
      "disposal",
      t("Disposal PnL"),
      bridge.disposalPnl,
      bridge.disposalPnl >= 0 ? "positive" : "negative",
    );
    pushDelta(
      "openingAdj",
      t("Opening adj."),
      bridge.openingAdjustments,
      bridge.openingAdjustments >= 0 ? "positive" : "negative",
    );

    steps.push({
      key: "closing",
      label: t("Closing balance"),
      value: bridge.closingNetWorth,
      start: 0,
      end: bridge.closingNetWorth,
      kind: "closing",
    });
    return steps;
  }, [bridge, t]);

  const width = Math.max(640, bars.length * 108);
  const height = 274;
  const padTop = 34;
  const padBottom = 46;
  const padX = 24;
  const plotH = height - padTop - padBottom;
  const plotW = width - padX * 2;

  const allVals = [0, ...bars.flatMap((b) => [b.start, b.end])];
  let minVal = Math.min(...allVals);
  let maxVal = Math.max(...allVals);
  if (minVal === maxVal) {
    maxVal = 10000;
  }
  const span = maxVal - minVal;
  const paddedMax = maxVal + span * 0.14;
  const paddedMin = minVal < 0 ? minVal - span * 0.12 : 0;
  const totalSpan = Math.max(1, paddedMax - paddedMin);

  const yOf = (val: number) => padTop + ((paddedMax - val) / totalSpan) * plotH;
  const zeroY = yOf(0);
  const slotW = plotW / bars.length;
  const barW = Math.min(54, Math.max(30, slotW * 0.56));

  const colorFor = (kind: BridgeBar["kind"]) => {
    switch (kind) {
      case "opening":
        return "#5a6652";
      case "closing":
        return "#2a3325";
      case "positive":
        return "#2f6b48";
      case "regular":
        return "#d89d34";
      case "oneoff":
        return "#78828a";
      case "depr":
        return "#c96a3a";
      case "negative":
        return "#b54534";
    }
  };

  const active = bars.find((b) => b.key === activeKey);

  return (
    <section className="panel report-card report-bridge-card">
      <div className="report-card-head">
        <div>
          <div className="report-title-row">
            <h2>{t("Net worth bridge")}</h2>
            <span className="report-reconcile-badge">
              <ShieldCheck size={13} />
              {t("Double-entry reconciled")}
            </span>
          </div>
          <p className="sub">
            {t("Opening balance")} → {t("Closing balance")} ({fmtSigned(summary.netWorthChange, money)})
          </p>
        </div>
        <div className="report-legend">
          <span>
            <i style={{ background: "#2a3325" }} />
            {t("Net worth")}
          </span>
          <span>
            <i style={{ background: "#2f6b48" }} />
            {t("Positive driver")}
          </span>
          <span>
            <i style={{ background: "#d89d34" }} />
            {t("Daily spend")}
          </span>
          <span>
            <i style={{ background: "#c96a3a" }} />
            {t("Outflow & drag")}
          </span>
        </div>
      </div>

      <div className="mobile-scroll-hint">{t("Swipe horizontally to see more")}</div>
      <div className="report-svg-scroll">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="report-svg"
          role="img"
          aria-label={t("Net worth bridge")}
        >
          {/* Horizontal gridlines */}
          {[0.25, 0.5, 0.75, 1].map((frac) => {
            const val = paddedMin + totalSpan * frac;
            const y = yOf(val);
            return (
              <line
                key={frac}
                x1={padX}
                x2={width - padX}
                y1={y}
                y2={y}
                stroke="#e8e9df"
                strokeDasharray="3 4"
              />
            );
          })}
          {/* Zero baseline */}
          <line x1={padX} x2={width - padX} y1={zeroY} y2={zeroY} stroke="#c8cabd" strokeWidth="1.2" />

          {/* Connectors between consecutive bars */}
          {bars.map((bar, idx) => {
            if (idx === bars.length - 1) return null;
            const x1 = padX + idx * slotW + slotW / 2 + barW / 2;
            const x2 = padX + (idx + 1) * slotW + slotW / 2 - barW / 2;
            const y = yOf(bar.end);
            return (
              <line
                key={`conn-${bar.key}`}
                x1={x1}
                x2={x2}
                y1={y}
                y2={y}
                stroke="#b7baa9"
                strokeDasharray="3 3"
                strokeWidth="1.1"
              />
            );
          })}

          {/* Bars */}
          {bars.map((bar, idx) => {
            const cx = padX + idx * slotW + slotW / 2;
            const x = cx - barW / 2;
            const yTop = yOf(Math.max(bar.start, bar.end));
            const yBot = yOf(Math.min(bar.start, bar.end));
            const h = Math.max(4, yBot - yTop);
            const isDim = activeKey !== null && activeKey !== bar.key;
            const isAnchor = bar.kind === "opening" || bar.kind === "closing";
            const labelText =
              isAnchor || bar.value === 0
                ? compactMoney(bar.value)
                : (bar.value > 0 ? "+" : "") + compactMoney(bar.value);
            const labelY = bar.value < 0 && !isAnchor ? yBot + 15 : yTop - 8;

            return (
              <g
                key={bar.key}
                className="bridge-bar-group"
                style={{ opacity: isDim ? 0.42 : 1, cursor: "pointer" }}
                onPointerEnter={(e) => {
                  if (e.pointerType === "mouse") setHoveredKey(bar.key);
                }}
                onPointerLeave={(e) => {
                  if (e.pointerType === "mouse") setHoveredKey(null);
                }}
                onClick={() => setSelectedKey((prev) => (prev === bar.key ? null : bar.key))}
              >
                <rect
                  x={cx - slotW / 2 + 4}
                  y={padTop - 16}
                  width={slotW - 8}
                  height={plotH + 26}
                  rx="8"
                  fill={activeKey === bar.key ? "rgba(42, 51, 37, 0.04)" : "transparent"}
                />
                <rect
                  x={x}
                  y={yTop}
                  width={barW}
                  height={h}
                  rx="6"
                  fill={colorFor(bar.kind)}
                />
                {bar.kind === "closing" && (
                  <rect x={x} y={yTop} width={barW} height="4" rx="2" fill="#f1b74f" />
                )}
                <text
                  x={cx}
                  y={Math.min(height - padBottom - 2, Math.max(15, labelY))}
                  textAnchor="middle"
                  className="svg-val-label"
                  fill={
                    bar.kind === "negative" || bar.kind === "depr"
                      ? "#9f412e"
                      : bar.kind === "positive"
                        ? "#245539"
                        : "#262b22"
                  }
                >
                  {labelText}
                </text>
                <text
                  x={cx}
                  y={height - 14}
                  textAnchor="middle"
                  className="svg-axis-label"
                  fontWeight={isAnchor ? 650 : 500}
                  fill={isAnchor ? "#262b22" : "#676d60"}
                >
                  {bar.label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <div className={active ? "report-inspector-bar" : "report-inspector-bar is-idle"}>
        {active ? (
          <>
            <span className="inspector-pill">
              <i style={{ background: colorFor(active.kind) }} />
              <strong>{active.label}</strong>
            </span>
            <span className="inspector-metric">
              <b>
                {active.kind === "opening" || active.kind === "closing"
                  ? money(active.value)
                  : fmtSigned(active.value, money)}
              </b>
              {active.kind !== "opening" && active.kind !== "closing" && summary.netWorthChange !== 0 && (
                <small>
                  {t("Share of change")}{" "}
                  {((active.value / Math.abs(summary.netWorthChange)) * 100).toFixed(1)}%
                </small>
              )}
            </span>
          </>
        ) : (
          <span className="sub">{t("Tap or hover any bar to inspect exact figures")}</span>
        )}
      </div>
    </section>
  );
}

/* ============================================================
   Block 3: Monthly Cashflow & Net Worth Trend (Pure SVG)
   ============================================================ */

function MonthlyPulseChart({
  report,
  onJumpMonth,
}: {
  report: PeriodReportData;
  onJumpMonth: (ym: string) => void;
}) {
  const { t, locale, money, compactMoney } = useI18n();
  const [mode, setMode] = useState<"cashflow" | "networth">("cashflow");
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const months = report.monthly;
  useEffect(() => {
    const el = scrollRef.current;
    if (el && el.scrollWidth > el.clientWidth) {
      el.scrollLeft = el.scrollWidth;
    }
  }, [months.length, mode]);
  const showYear = months.length > 0 && months[0].month.slice(0, 4) !== months[months.length - 1].month.slice(0, 4);
  const activeIdx = hoveredIdx ?? selectedIdx ?? (months.length > 0 ? months.length - 1 : null);
  const activeMonth = activeIdx !== null ? months[activeIdx] : undefined;
  const prevMonth = activeIdx !== null && activeIdx > 0 ? months[activeIdx - 1] : undefined;

  const width = Math.max(660, months.length * 64);
  const height = 264;
  const padLeft = 64;
  const padRight = 22;
  const padTop = 24;
  const padBottom = 38;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const slotW = plotW / Math.max(1, months.length);

  // Cashflow scale (clean human-friendly ticks)
  const maxCash = Math.max(
    10000,
    ...months.map((m) =>
      Math.max(m.income, m.regularExpense + m.extraordinaryExpense + m.capex),
    ),
  );
  const cashMax = niceAxisMax(maxCash);
  const yCash = (v: number) => padTop + ((cashMax - v) / cashMax) * plotH;

  // Net worth scale
  const nwVals = months.flatMap((m) => [
    m.closingNetWorth,
    m.closingLiquidNetWorth + m.closingInvestmentNet,
  ]);
  const rawMinNw = Math.min(...nwVals, report.summary.openingNetWorth);
  const rawMaxNw = Math.max(...nwVals, report.summary.openingNetWorth);
  const nwSpan = Math.max(10000, rawMaxNw - rawMinNw);
  const nwMax = rawMaxNw > 0 ? niceAxisMax(rawMaxNw) : rawMaxNw + nwSpan * 0.12;
  const nwMin =
    rawMinNw >= 0
      ? Math.max(0, Math.floor((rawMinNw - nwSpan * 0.15) / (nwMax / 8)) * (nwMax / 8))
      : rawMinNw - nwSpan * 0.12;
  const yNw = (v: number) => padTop + ((nwMax - v) / Math.max(1, nwMax - nwMin)) * plotH;

  const nwPoints = months.map((m, i) => ({
    x: padLeft + i * slotW + slotW / 2,
    y: yNw(m.closingNetWorth),
    yInv: yNw(m.closingLiquidNetWorth + m.closingInvestmentNet),
  }));

  const nwLinePath = nwPoints
    .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(" ");
  const nwAreaPath =
    nwPoints.length > 0
      ? `${nwLinePath} L ${nwPoints[nwPoints.length - 1].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${nwPoints[0].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`
      : "";
  const invLinePath = nwPoints
    .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.yInv.toFixed(1)}`)
    .join(" ");

  const activeMoM =
    activeMonth !== undefined
      ? activeMonth.closingNetWorth -
        (prevMonth ? prevMonth.closingNetWorth : report.summary.openingNetWorth)
      : 0;
  const activeNetSavings =
    activeMonth !== undefined
      ? activeMonth.income -
        activeMonth.regularExpense -
        activeMonth.extraordinaryExpense -
        activeMonth.capex
      : 0;

  return (
    <section className="panel report-card">
      <div className="report-card-head">
        <div>
          <h2>{t("Monthly pulse")}</h2>
          <p className="sub">
            {mode === "cashflow"
              ? `${t("Operating income")} · ${t("Daily spend")} · ${t("One-off")} · CapEx`
              : `${t("Net worth")} vs ${t("Investable wealth")}`}
          </p>
        </div>
        <div className="report-mode-switch" role="tablist" aria-label={t("Monthly pulse")}>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "cashflow"}
            onClick={() => setMode("cashflow")}
          >
            {t("Monthly cashflow")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "networth"}
            onClick={() => setMode("networth")}
          >
            {t("Net worth curve")}
          </button>
        </div>
      </div>

      <div className="mobile-scroll-hint">{t("Swipe horizontally to see more")}</div>
      <div className="report-svg-scroll" ref={scrollRef}>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="report-svg"
          role="img"
          aria-label={t(mode === "cashflow" ? "Monthly cashflow" : "Net worth curve")}
        >
          <defs>
            <linearGradient id="topazNwFill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="#2f6b48" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#2f6b48" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {/* Y axis ticks & grid */}
          {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
            const val = mode === "cashflow" ? cashMax * frac : nwMin + (nwMax - nwMin) * frac;
            const y = mode === "cashflow" ? yCash(val) : yNw(val);
            return (
              <g key={frac}>
                <line
                  x1={padLeft}
                  x2={width - padRight}
                  y1={y}
                  y2={y}
                  stroke={frac === 0 ? "#c8cabd" : "#e9eae1"}
                  strokeDasharray={frac === 0 ? undefined : "3 4"}
                />
                <text
                  x={padLeft - 8}
                  y={y + 4}
                  textAnchor="end"
                  className="svg-axis-label"
                  fill="#787e71"
                >
                  {compactMoney(Math.round(val))}
                </text>
              </g>
            );
          })}

          {mode === "cashflow" ? (
            months.map((m, idx) => {
              const cx = padLeft + idx * slotW + slotW / 2;
              const pairGap = 3;
              const bw = Math.min(20, Math.max(9, (slotW - 14) / 2));
              const incX = cx - bw - pairGap / 2;
              const outX = cx + pairGap / 2;

              const incH = Math.max(0, padTop + plotH - yCash(m.income));
              const regH = Math.max(0, padTop + plotH - yCash(m.regularExpense));
              const oneH = Math.max(0, padTop + plotH - yCash(m.extraordinaryExpense));
              const capH = Math.max(0, padTop + plotH - yCash(m.capex));

              const yReg = padTop + plotH - regH;
              const yOne = yReg - oneH;
              const yCap = yOne - capH;
              const isSelected = activeIdx === idx;

              return (
                <g
                  key={m.month}
                  style={{ cursor: "pointer" }}
                  onPointerEnter={(e) => {
                    if (e.pointerType === "mouse") setHoveredIdx(idx);
                  }}
                  onPointerLeave={(e) => {
                    if (e.pointerType === "mouse") setHoveredIdx(null);
                  }}
                  onClick={() => setSelectedIdx(idx)}
                >
                  <rect
                    x={padLeft + idx * slotW + 2}
                    y={padTop - 8}
                    width={slotW - 4}
                    height={plotH + 12}
                    rx="8"
                    fill={isSelected ? "rgba(42, 51, 37, 0.05)" : "transparent"}
                  />
                  {incH > 0 && (
                    <rect
                      x={incX}
                      y={padTop + plotH - incH}
                      width={bw}
                      height={incH}
                      rx="3"
                      fill="#2f6b48"
                    />
                  )}
                  {regH > 0 && (
                    <rect x={outX} y={yReg} width={bw} height={regH} rx="2.5" fill="#d89d34" />
                  )}
                  {oneH > 0 && (
                    <rect x={outX} y={yOne} width={bw} height={oneH} rx="2" fill="#78828a" />
                  )}
                  {capH > 0 && (
                    <rect x={outX} y={yCap} width={bw} height={capH} rx="2" fill="#c96a3a" />
                  )}
                  <text
                    x={cx}
                    y={height - 12}
                    textAnchor="middle"
                    className="svg-axis-label"
                    fontWeight={isSelected ? 700 : 500}
                    fill={isSelected ? "#262b22" : "#676d60"}
                  >
                    {shortMonthLabel(m.month, locale, showYear)}
                  </text>
                </g>
              );
            })
          ) : (
            <>
              {nwAreaPath && <path d={nwAreaPath} fill="url(#topazNwFill)" />}
              {invLinePath && (
                <path
                  d={invLinePath}
                  fill="none"
                  stroke="#d89d34"
                  strokeWidth="2"
                  strokeDasharray="5 4"
                />
              )}
              {nwLinePath && (
                <path
                  d={nwLinePath}
                  fill="none"
                  stroke="#2a3325"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              )}
              {months.map((m, idx) => {
                const pt = nwPoints[idx];
                const isSelected = activeIdx === idx;
                return (
                  <g
                    key={m.month}
                    style={{ cursor: "pointer" }}
                    onPointerEnter={(e) => {
                      if (e.pointerType === "mouse") setHoveredIdx(idx);
                    }}
                    onPointerLeave={(e) => {
                      if (e.pointerType === "mouse") setHoveredIdx(null);
                    }}
                    onClick={() => setSelectedIdx(idx)}
                  >
                    <rect
                      x={padLeft + idx * slotW}
                      y={padTop - 8}
                      width={slotW}
                      height={plotH + 14}
                      fill="transparent"
                    />
                    {isSelected && (
                      <line
                        x1={pt.x}
                        x2={pt.x}
                        y1={padTop}
                        y2={padTop + plotH}
                        stroke="#c8cabd"
                        strokeDasharray="3 3"
                      />
                    )}
                    <circle
                      cx={pt.x}
                      cy={pt.yInv}
                      r={isSelected ? 4 : 2.5}
                      fill="#d89d34"
                      stroke="#fff"
                      strokeWidth="1.5"
                    />
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={isSelected ? 5.5 : 3.5}
                      fill={isSelected ? "#f1b74f" : "#2a3325"}
                      stroke="#2a3325"
                      strokeWidth="2"
                    />
                    <text
                      x={pt.x}
                      y={height - 12}
                      textAnchor="middle"
                      className="svg-axis-label"
                      fontWeight={isSelected ? 700 : 500}
                      fill={isSelected ? "#262b22" : "#676d60"}
                    >
                      {shortMonthLabel(m.month, locale, showYear)}
                    </text>
                  </g>
                );
              })}
            </>
          )}
        </svg>
      </div>

      {activeMonth && (
        <div className="report-inspector-bar report-month-inspector">
          <div className="inspector-month-metrics">
            <strong className="inspector-month-tag">{activeMonth.month}</strong>
            {mode === "cashflow" ? (
              <>
                <span>
                  <i style={{ background: "#2f6b48" }} />
                  {t("Income")} <b>{money(activeMonth.income)}</b>
                </span>
                <span>
                  <i style={{ background: "#d89d34" }} />
                  {t("Daily spend")} <b>{money(activeMonth.regularExpense)}</b>
                </span>
                {activeMonth.extraordinaryExpense > 0 && (
                  <span>
                    <i style={{ background: "#78828a" }} />
                    {t("One-off")} <b>{money(activeMonth.extraordinaryExpense)}</b>
                  </span>
                )}
                {activeMonth.capex > 0 && (
                  <span>
                    <i style={{ background: "#c96a3a" }} />
                    CapEx <b>{money(activeMonth.capex)}</b>
                  </span>
                )}
                <span>
                  {t("Net savings")}{" "}
                  <b className={activeNetSavings >= 0 ? "positive" : "negative"}>
                    {fmtSigned(activeNetSavings, money)}
                  </b>
                </span>
              </>
            ) : (
              <>
                <span>
                  <i style={{ background: "#2a3325" }} />
                  {t("Net worth")} <b>{money(activeMonth.closingNetWorth)}</b>
                </span>
                <span>
                  <i style={{ background: "#d89d34" }} />
                  {t("Investable wealth")}{" "}
                  <b>{money(activeMonth.closingLiquidNetWorth + activeMonth.closingInvestmentNet)}</b>
                </span>
                <span>
                  {t("MoM change")}{" "}
                  <b className={activeMoM >= 0 ? "positive" : "negative"}>
                    {fmtSigned(activeMoM, money)}
                  </b>
                </span>
              </>
            )}
          </div>
          <button
            type="button"
            className="text-btn report-jump-btn"
            onClick={() => onJumpMonth(activeMonth.month)}
          >
            {t("Inspect month")} <ChevronRight size={14} />
          </button>
        </div>
      )}
    </section>
  );
}

/* ============================================================
   Block 4: Expense Structure + Income & Largest Outflows
   ============================================================ */

function ExpenseStructureCard({ report }: { report: PeriodReportData }) {
  const { t, money } = useI18n();
  const [includeOneOff, setIncludeOneOff] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    const withKids = report.expenseCategories.filter((c) => c.children.length > 0);
    // Auto-expand up to top 2 parent categories so subcategory insight is visible on first load.
    for (const c of withKids.slice(0, report.expenseCategories.length <= 4 ? 3 : 1)) {
      init[c.accountId] = true;
    }
    return init;
  });

  const hasOneOff = report.summary.extraordinaryExpense > 0;
  const hasChildren = report.expenseCategories.some((c) => c.children.length > 0);
  const allExpanded =
    hasChildren &&
    report.expenseCategories.filter((c) => c.children.length > 0).every((c) => expanded[c.accountId]);

  const rows = useMemo(() => {
    return report.expenseCategories
      .map((cat) => {
        const value = includeOneOff ? cat.totalMinor : cat.regularMinor;
        const children = cat.children
          .map((ch) => ({
            ...ch,
            value: includeOneOff ? ch.totalMinor : ch.regularMinor,
          }))
          .filter((ch) => ch.value > 0)
          .sort((a, b) => b.value - a.value);
        return { ...cat, value, children };
      })
      .filter((cat) => cat.value > 0)
      .sort((a, b) => b.value - a.value);
  }, [report.expenseCategories, includeOneOff]);

  const total = rows.reduce((s, r) => s + r.value, 0);
  const maxRow = rows[0]?.value ?? 1;
  const divisor = Math.max(1, report.period.activeMonthCount || report.period.monthCount);

  return (
    <section className="panel report-card">
      <div className="report-card-head">
        <div>
          <h2>{t("Expense structure")}</h2>
          <p className="sub">
            {total > 0 ? `${money(total)} · ${t("Avg {value}/mo", money(Math.round(total / divisor)))}` : t("No outflows recorded in this period")}
          </p>
        </div>
        <div className="donut-controls">
          {hasChildren && (
            <button
              type="button"
              className="mini-toggle-pill"
              onClick={() => {
                const next: Record<string, boolean> = {};
                if (!allExpanded) {
                  for (const c of report.expenseCategories) {
                    if (c.children.length > 0) next[c.accountId] = true;
                  }
                }
                setExpanded(next);
              }}
            >
              {t(allExpanded ? "Collapse all" : "Expand all")}
            </button>
          )}
          {hasOneOff && (
            <button
              type="button"
              className={includeOneOff ? "mini-toggle-pill is-on" : "mini-toggle-pill"}
              aria-pressed={includeOneOff}
              onClick={() => setIncludeOneOff((v) => !v)}
            >
              {t("Include one-off")}
            </button>
          )}
        </div>
      </div>

      {!rows.length ? (
        <p className="sub report-empty-copy">{t("No outflows recorded in this period")}</p>
      ) : (
        <ul className="report-rank-list">
          {rows.map((row) => {
            const share = total > 0 ? (row.value / total) * 100 : 0;
            const barWidth = Math.max(3, (row.value / maxRow) * 100);
            const regShareInRow =
              includeOneOff && row.value > 0 ? (row.regularMinor / row.value) * 100 : 100;
            const isOpen = Boolean(expanded[row.accountId]);
            const expandable = row.children.length > 0;

            return (
              <li key={row.accountId} className="report-rank-item">
                <button
                  type="button"
                  className={expandable ? "report-rank-trigger is-expandable" : "report-rank-trigger"}
                  onClick={() =>
                    expandable &&
                    setExpanded((prev) => ({ ...prev, [row.accountId]: !prev[row.accountId] }))
                  }
                  aria-expanded={expandable ? isOpen : undefined}
                >
                  <div className="report-rank-top">
                    <span className="report-rank-name">
                      {expandable &&
                        (isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />)}
                      <strong>{row.name}</strong>
                      <small>{t(row.entryCount === 1 ? "1 entry" : "{value} entries", row.entryCount)}</small>
                    </span>
                    <span className="report-rank-nums">
                      <b>{money(row.value)}</b>
                      <small>{share.toFixed(1)}%</small>
                    </span>
                  </div>
                  <div className="report-bar-track">
                    <div className="report-bar-fill" style={{ width: `${barWidth}%` }}>
                      <span className="seg-regular" style={{ width: `${regShareInRow}%` }} />
                      {includeOneOff && regShareInRow < 100 && (
                        <span className="seg-oneoff" style={{ width: `${100 - regShareInRow}%` }} />
                      )}
                    </div>
                  </div>
                </button>
                {expandable && isOpen && (
                  <ul className="report-subrank-list">
                    {row.children.map((ch) => (
                      <li key={ch.accountId}>
                        <span className="subrank-name">
                          {ch.name}
                          <small>{((ch.value / total) * 100).toFixed(1)}%</small>
                        </span>
                        <span className="subrank-val">{money(ch.value)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function IncomeAndTopCard({ report }: { report: PeriodReportData }) {
  const { t, money } = useI18n();
  const totalInc = report.incomeCategories.reduce((s, i) => s + i.amountMinor, 0);

  return (
    <section className="panel report-card report-side-stack">
      <div>
        <div className="report-card-head compact">
          <h2>{t("Income sources")}</h2>
          {totalInc > 0 && <strong className="positive">{money(totalInc)}</strong>}
        </div>
        {!report.incomeCategories.length ? (
          <p className="sub report-empty-copy">{t("No income recorded in this period")}</p>
        ) : (
          <ul className="report-income-list">
            {report.incomeCategories.map((inc) => {
              const share = totalInc > 0 ? (inc.amountMinor / totalInc) * 100 : 0;
              return (
                <li key={inc.accountId}>
                  <div className="report-rank-top">
                    <span className="report-rank-name">
                      <strong>{inc.name}</strong>
                      <small>{t(inc.entryCount === 1 ? "1 entry" : "{value} entries", inc.entryCount)}</small>
                    </span>
                    <span className="report-rank-nums">
                      <b>{money(inc.amountMinor)}</b>
                      <small>{share.toFixed(1)}%</small>
                    </span>
                  </div>
                  <div className="report-bar-track slim">
                    <div
                      className="report-bar-fill income"
                      style={{ width: `${Math.max(4, share)}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="report-hairline-divider" />

      <div>
        <div className="report-card-head compact">
          <h2>{t("Largest outflows")}</h2>
          <span className="sub">Top {Math.min(6, report.topExpenses.length)}</span>
        </div>
        {!report.topExpenses.length ? (
          <p className="sub report-empty-copy">{t("No outflows recorded in this period")}</p>
        ) : (
          <ul className="report-top-list">
            {report.topExpenses.slice(0, 6).map((item) => {
              const badge =
                item.intentType === "ASSET_BUY"
                  ? { label: "CapEx", cls: "capex" }
                  : item.excludeFromBudget
                    ? { label: t("One-off"), cls: "oneoff" }
                    : { label: t("Daily spend"), cls: "regular" };
              return (
                <li key={`${item.entryId}-${item.categoryName}`}>
                  <div className="top-item-main">
                    <strong>{item.description}</strong>
                    <span className="top-item-meta">
                      <span>{item.entryDate}</span>
                      <span>·</span>
                      <span>{item.categoryName}</span>
                      <i className={`report-tag ${badge.cls}`}>{badge.label}</i>
                    </span>
                  </div>
                  <b className="top-item-amount">{money(item.amountMinor)}</b>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

/* ============================================================
   Block 5: Balance Sheet Comparison & Allocation
   ============================================================ */

function BalanceSheetCard({ report }: { report: PeriodReportData }) {
  const { t, money, baseCurrency } = useI18n();
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const { balanceSheet, period, summary } = report;

  const positiveGroups = balanceSheet.groups.filter((g) => g.closingMinor > 0);
  const grossAssets = positiveGroups.reduce((s, g) => s + g.closingMinor, 0);

  return (
    <section className="panel report-card report-bs-card">
      <div className="report-card-head">
        <div>
          <h2>{t("Balance sheet comparison")}</h2>
          <p className="sub">
            {period.openingAsOfDate} → {period.toDate}
          </p>
        </div>
        {(summary.liquidRunwayMonths !== null || summary.investableRunwayMonths !== null) && (
          <div className="runway-pill-group">
            {summary.liquidRunwayMonths !== null && (
              <span className="runway-pill">
                {t("Liquid covers {value} mo", summary.liquidRunwayMonths.toFixed(1))}
              </span>
            )}
            {summary.investableRunwayMonths !== null &&
              summary.investableRunwayMonths !== summary.liquidRunwayMonths && (
                <span className="runway-pill accent">
                  {t("Investable covers {value} mo", summary.investableRunwayMonths.toFixed(1))}
                </span>
              )}
          </div>
        )}
      </div>

      {/* Allocation bar */}
      {grossAssets > 0 && (
        <div className="report-alloc-block">
          <div className="report-alloc-bar" role="img" aria-label={t("Asset allocation")}>
            {positiveGroups.map((g) => {
              const pct = (g.closingMinor / grossAssets) * 100;
              return (
                <span
                  key={g.key}
                  style={{ width: `${pct}%`, background: GROUP_META[g.key].color }}
                  title={`${t(GROUP_META[g.key].label)}: ${pct.toFixed(1)}%`}
                />
              );
            })}
          </div>
          <div className="report-alloc-legend">
            {positiveGroups.map((g) => {
              const pct = (g.closingMinor / grossAssets) * 100;
              return (
                <span key={g.key}>
                  <i style={{ background: GROUP_META[g.key].color }} />
                  {t(GROUP_META[g.key].label)} <b>{pct.toFixed(1)}%</b>
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* Comparative table */}
      <div className="report-table-wrap">
        <table className="report-bs-table">
          <thead>
            <tr>
              <th>{t("Accounts")}</th>
              <th className="num bs-col-open">{t("Opening ({value})", period.openingAsOfDate)}</th>
              <th className="num">{t("Closing ({value})", period.toDate)}</th>
              <th className="num bs-col-change">{t("Change")}</th>
            </tr>
          </thead>
          <tbody>
            {balanceSheet.groups.map((grp) => {
              const isOpen = Boolean(openGroups[grp.key]);
              const meta = GROUP_META[grp.key];
              return (
                <Fragment key={grp.key}>
                  <tr
                    className="bs-group-row"
                    onClick={() =>
                      setOpenGroups((prev) => ({ ...prev, [grp.key]: !prev[grp.key] }))
                    }
                  >
                    <td>
                      <button
                        type="button"
                        className="bs-expand-btn"
                        aria-expanded={isOpen}
                      >
                        {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        <i className="bs-dot" style={{ background: meta.color }} />
                        <span>{t(meta.label)}</span>
                        <small>{grp.accounts.length}</small>
                      </button>
                      <div className="bs-mobile-open-sub">
                        {t("Opening ({value})", period.openingAsOfDate.slice(5))}: {money(grp.openingMinor)}
                      </div>
                    </td>
                    <td className="num bs-col-open">{money(grp.openingMinor)}</td>
                    <td className="num strong">
                      {money(grp.closingMinor)}
                      <div
                        className={`bs-mobile-change-sub ${grp.changeMinor > 0 ? "positive" : grp.changeMinor < 0 ? "negative" : ""}`}
                      >
                        {fmtSigned(grp.changeMinor, money)}
                      </div>
                    </td>
                    <td className={`num bs-col-change ${grp.changeMinor > 0 ? "positive" : grp.changeMinor < 0 ? "negative" : ""}`}>
                      {fmtSigned(grp.changeMinor, money)}
                    </td>
                  </tr>
                  {isOpen &&
                    grp.accounts.map((acc) => (
                      <tr key={acc.accountId} className="bs-acc-row">
                        <td className="bs-acc-name">
                          <span>{acc.name}</span>
                          {acc.currency !== baseCurrency && <em className="ccy-chip">{acc.currency}</em>}
                        </td>
                        <td className="num bs-col-open">{money(acc.openingMinor)}</td>
                        <td className="num">
                          {money(acc.closingMinor)}
                          <div
                            className={`bs-mobile-change-sub ${acc.changeMinor > 0 ? "positive" : acc.changeMinor < 0 ? "negative" : ""}`}
                          >
                            {fmtSigned(acc.changeMinor, money)}
                          </div>
                        </td>
                        <td className={`num bs-col-change ${acc.changeMinor > 0 ? "positive" : acc.changeMinor < 0 ? "negative" : ""}`}>
                          {fmtSigned(acc.changeMinor, money)}
                        </td>
                      </tr>
                    ))}
                </Fragment>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th>{t("Total net worth")}</th>
              <th className="num bs-col-open">{money(balanceSheet.opening.netWorth)}</th>
              <th className="num">
                {money(balanceSheet.closing.netWorth)}
                <div
                  className={`bs-mobile-change-sub ${summary.netWorthChange > 0 ? "positive" : summary.netWorthChange < 0 ? "negative" : ""}`}
                >
                  {fmtSigned(summary.netWorthChange, money)}
                </div>
              </th>
              <th className={`num bs-col-change ${summary.netWorthChange > 0 ? "positive" : summary.netWorthChange < 0 ? "negative" : ""}`}>
                {fmtSigned(summary.netWorthChange, money)}
              </th>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

/* ============================================================
   Block 6: Fixed Assets & Depreciation Chronicle
   ============================================================ */

function FixedAssetsCard({ report }: { report: PeriodReportData }) {
  const { t, money } = useI18n();
  const { fixedAssets } = report;
  if (!fixedAssets.items.length) return null;

  return (
    <section className="panel report-card report-assets-card">
      <div className="report-card-head">
        <div className="report-title-row">
          <span className="small-icon sand">
            <Box size={15} />
          </span>
          <h2>{t("Fixed assets & depreciation")}</h2>
        </div>
      </div>

      <div className="report-asset-strip">
        <div>
          <span>{t("Opening net")}</span>
          <strong>{money(fixedAssets.openingNetMinor)}</strong>
        </div>
        <div>
          <span>{t("Period additions")}</span>
          <strong>{money(fixedAssets.additionsMinor)}</strong>
        </div>
        <div>
          <span>{t("Period depreciation")}</span>
          <strong className="negative">
            {fixedAssets.depreciationMinor > 0
              ? `-${money(fixedAssets.depreciationMinor)}`
              : money(0)}
          </strong>
        </div>
        <div>
          <span>{t("Closing net")}</span>
          <strong>{money(fixedAssets.closingNetMinor)}</strong>
        </div>
      </div>

      <ul className="report-asset-list">
        {fixedAssets.items.map((item) => {
          const remainPct =
            item.purchasePriceMinor > 0
              ? Math.max(0, Math.min(100, (item.bookValueMinor / item.purchasePriceMinor) * 100))
              : 0;
          const statusLabel =
            item.status === "DISPOSED"
              ? t("Disposed")
              : item.status === "IDLE"
                ? t("Idle")
                : t("Active");
          return (
            <li key={item.id}>
              <div className="asset-item-top">
                <div className="asset-item-title">
                  <strong>{item.name}</strong>
                  <span className="asset-item-sub">
                    {item.purchaseDate} ·{" "}
                    {item.deprMethod === "MARKET_VALUED"
                      ? t("Market valued")
                      : item.deprMethod === "SYD"
                        ? "SYD"
                        : "SL"}{" "}
                    · {statusLabel}
                  </span>
                </div>
                <div className="asset-item-nums">
                  <b>{money(item.bookValueMinor)}</b>
                  <small>
                    {t("Original cost")} {money(item.purchasePriceMinor)}
                    {item.periodDepreciationMinor > 0 &&
                      ` · -${money(item.periodDepreciationMinor)}`}
                  </small>
                </div>
              </div>
              <div className="report-bar-track slim">
                <div className="report-bar-fill asset" style={{ width: `${remainPct}%` }} />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* ============================================================
   Main FinancialReport Page
   ============================================================ */

export function FinancialReport({
  initialFrom,
  initialTo,
  version,
  go,
  onJumpMonth,
  done,
}: {
  initialFrom?: string | null;
  initialTo?: string | null;
  version: number;
  go: (url: string, opts?: NavigateOptions) => void;
  onJumpMonth: (ym: string) => void;
  done: (msg: Notice) => void;
}) {
  const { t, locale, money, displayCurrency, activeCurrency, setDisplayCurrency } = useI18n();
  const curYear = Number(today().slice(0, 4));
  const defaultRange = yearBounds(curYear);

  const validParam = (v?: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const [fromDate, setFromDate] = useState(() => validParam(initialFrom) ?? defaultRange.fromDate);
  const [toDate, setToDate] = useState(() => validParam(initialTo) ?? defaultRange.toDate);
  const [draftFrom, setDraftFrom] = useState(fromDate);
  const [draftTo, setDraftTo] = useState(toDate);
  const [rangeError, setRangeError] = useState("");
  const [customOpen, setCustomOpen] = useState(
    () => detectPreset(validParam(initialFrom) ?? defaultRange.fromDate, validParam(initialTo) ?? defaultRange.toDate) === "custom",
  );

  const activePreset = detectPreset(fromDate, toDate);
  const activeFullYear = fullYearOf(fromDate, toDate);

  function applyRange(nextFrom: string, nextTo: string, keepCustom = false) {
    setDraftFrom(nextFrom);
    setDraftTo(nextTo);
    if (nextFrom > nextTo) {
      setRangeError("Start date must not be after end date.");
      setCustomOpen(true);
      return;
    }
    setRangeError("");
    setFromDate(nextFrom);
    setToDate(nextTo);
    setCustomOpen(keepCustom);
    go(`/report?from=${nextFrom}&to=${nextTo}`, { replace: true });
  }

  const state = useLoad(
    `report/${fromDate}/${toDate}/${version}`,
    () =>
      api<PeriodReportData>(
        "reports/period?" + new URLSearchParams({ fromDate, toDate }),
      ),
    { keepPrevious: true },
  );

  const report = state.data;

  async function copyMarkdown() {
    if (!report) return;
    const md = formatPeriodReportMarkdown(report, {
      locale,
      formatMoney: money,
      currencyCode: activeCurrency,
    });
    try {
      await navigator.clipboard.writeText(md);
      done("Report copied to clipboard.");
    } catch {
      downloadMarkdown();
    }
  }

  function downloadMarkdown() {
    if (!report) return;
    const md = formatPeriodReportMarkdown(report, {
      locale,
      formatMoney: money,
      currencyCode: activeCurrency,
    });
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `topaz-report-${fromDate}-to-${toDate}.md`;
    a.click();
    URL.revokeObjectURL(url);
    done("Markdown downloaded.");
  }

  const presets: Array<{ key: PresetKey; label: string; range: () => { fromDate: string; toDate: string } }> = [
    { key: "thisMonth", label: t("This month"), range: monthBounds },
    { key: "thisQuarter", label: t("This quarter"), range: quarterBounds },
    { key: "thisYear", label: t("This year"), range: () => yearBounds(curYear) },
    { key: "lastYear", label: t("Last year"), range: () => yearBounds(curYear - 1) },
    { key: "last12m", label: t("Last 12M"), range: last12mBounds },
  ];

  return (
    <div className={state.stale ? "report-page is-stale" : "report-page"}>
      {/* Print-only Masthead */}
      <div className="report-print-meta" aria-hidden="true">
        <div className="print-brand">
          <img src="/topaz.svg" alt="" width={24} height={24} />
          <strong>Topaz</strong>
          <span>· {t("Financial report")}</span>
        </div>
        <span>
          {fromDate} — {toDate} · {activeCurrency} · {t("Generated on {value}", today())}
        </span>
      </div>

      {/* Period Selector Toolbar */}
      <div className="report-toolbar">
        <div className="report-presets" role="group" aria-label={t("Financial report")}>
          {presets.map((p) => (
            <button
              key={p.key}
              type="button"
              className={activePreset === p.key && !customOpen ? "preset-pill is-active" : "preset-pill"}
              onClick={() => {
                const r = p.range();
                applyRange(r.fromDate, r.toDate, false);
              }}
            >
              {p.label}
            </button>
          ))}
          <button
            type="button"
            className={customOpen || activePreset === "custom" ? "preset-pill is-active" : "preset-pill"}
            onClick={() => setCustomOpen((v) => !v)}
          >
            <Calendar size={13} />
            {t("Custom")}
          </button>
        </div>

        <div className="report-toolbar-right">
          {activeFullYear !== null && !customOpen && (
            <div className="report-year-stepper">
              <button
                type="button"
                aria-label={t("Previous year")}
                onClick={() => {
                  const r = yearBounds(activeFullYear - 1);
                  applyRange(r.fromDate, r.toDate, false);
                }}
              >
                <ChevronLeft size={16} />
              </button>
              <strong>FY {activeFullYear}</strong>
              <button
                type="button"
                aria-label={t("Next year")}
                disabled={activeFullYear >= curYear}
                onClick={() => {
                  const r = yearBounds(activeFullYear + 1);
                  applyRange(r.fromDate, r.toDate, false);
                }}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          )}
          {customOpen && (
            <div className="report-custom-range">
              <label>
                <span>{t("From")}</span>
                <input
                  type="date"
                  value={draftFrom}
                  onChange={(e) => e.target.value && applyRange(e.target.value, draftTo, true)}
                />
              </label>
              <label>
                <span>{t("To")}</span>
                <input
                  type="date"
                  value={draftTo}
                  onChange={(e) => e.target.value && applyRange(draftFrom, e.target.value, true)}
                />
              </label>
            </div>
          )}
        </div>
      </div>
      {rangeError && <Alert>{rangeError}</Alert>}

      {state.error ? (
        <Alert>{state.error}</Alert>
      ) : !report ? (
        <p role="status" className="sub">
          {t("Loading report…")}
        </p>
      ) : (
        <>
          {/* Block 1: Editorial Masthead Hero */}
          <section className="wealth-hero report-hero">
            <div className="contours" aria-hidden="true">
              {Array.from({ length: 8 }, (_, i) => (
                <i key={i} style={{ inset: i * 16 }} />
              ))}
            </div>

            <div className="report-hero-top">
              <div>
                <span className="report-eyebrow">
                  <FileSpreadsheet size={14} />
                  {t("FINANCIAL STATEMENT")} · {report.period.fromDate} — {report.period.toDate}
                </span>
                <p className="report-meta-line">
                  {report.period.monthCount === 1
                    ? t("1 month")
                    : t("{value} months", report.period.monthCount)}
                  {report.period.activeMonthCount > 0 &&
                    report.period.activeMonthCount < report.period.monthCount &&
                    ` · ${t("{value} active", report.period.activeMonthCount)}`}
                  {" · "}
                  {t(
                    report.period.entryCount === 1 ? "1 entry" : "{value} entries",
                    report.period.entryCount,
                  )}
                </p>
              </div>

              <div className="report-actions">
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
                <button
                  type="button"
                  className="hero-action-btn"
                  onClick={() => go("/goals", { scroll: "top" })}
                >
                  <Target size={14} />
                  <span>{t("Goals & FIRE")}</span>
                </button>
                <button type="button" className="hero-action-btn" onClick={copyMarkdown}>
                  <Copy size={14} />
                  <span>{t("Copy MD")}</span>
                </button>
                <button type="button" className="hero-action-btn" onClick={downloadMarkdown}>
                  <Download size={14} />
                  <span>{t("Download MD")}</span>
                </button>
                <button
                  type="button"
                  className="hero-action-btn primary-gold"
                  onClick={() => window.print()}
                >
                  <Printer size={14} />
                  <span>{t("Print / PDF")}</span>
                </button>
              </div>
            </div>

            <div className="report-hero-main">
              <div>
                <span className="report-hero-label">{t("Closing net worth")}</span>
                <div className="report-hero-figure-row">
                  <strong className="report-hero-total">
                    {money(report.summary.closingNetWorth)}
                  </strong>
                  <span
                    className={`report-delta-pill ${
                      report.summary.netWorthChange > 0
                        ? "is-pos"
                        : report.summary.netWorthChange < 0
                          ? "is-neg"
                          : "is-flat"
                    }`}
                  >
                    {report.summary.netWorthChange > 0 ? (
                      <ArrowUpRight size={14} />
                    ) : report.summary.netWorthChange < 0 ? (
                      <ArrowDownRight size={14} />
                    ) : null}
                    {fmtSigned(report.summary.netWorthChange, money)}
                    {report.summary.netWorthChangeRate !== null &&
                      ` (${fmtPct(report.summary.netWorthChangeRate)})`}
                  </span>
                </div>
              </div>

              {report.summary.regularSavingsRate !== null && (
                <div className="report-hero-rate-badge">
                  <span className="rate-label">
                    <TrendingUp size={13} />
                    {t("Regular savings rate")}
                  </span>
                  <strong>{fmtPct(report.summary.regularSavingsRate)}</strong>
                  {report.summary.totalSavingsRate !== null &&
                    report.summary.totalSavingsRate !== report.summary.regularSavingsRate && (
                      <small>
                        {t("All-in savings rate")} {fmtPct(report.summary.totalSavingsRate)}
                      </small>
                    )}
                </div>
              )}
            </div>

            <div className="report-kpi-ribbon">
              <div className="report-kpi">
                <span>{t("Operating income")}</span>
                <b>{money(report.summary.income)}</b>
                <small>
                  {t(
                    "Avg {value}/mo",
                    money(
                      Math.round(
                        report.summary.income /
                          Math.max(1, report.period.activeMonthCount || report.period.monthCount),
                      ),
                    ),
                  )}
                </small>
              </div>
              <div className="report-kpi">
                <span>{t("Total spending")}</span>
                <b>
                  {money(
                    report.summary.regularExpense +
                      report.summary.extraordinaryExpense +
                      report.summary.capex,
                  )}
                </b>
                <small>
                  {t("Daily spend")} {money(report.summary.regularExpense)}
                  {report.summary.extraordinaryExpense > 0 &&
                    ` · ${t("One-off")} ${money(report.summary.extraordinaryExpense)}`}
                  {report.summary.capex > 0 && ` · CapEx ${money(report.summary.capex)}`}
                </small>
              </div>
              <div className="report-kpi">
                <span>{t("Regular savings")}</span>
                <b>{money(report.summary.regularSavings)}</b>
                <small>
                  {t("Net cashflow")} {fmtSigned(report.summary.netCashflow, money)}
                </small>
              </div>
              <div className="report-kpi">
                <span>{t("Accrual net income")}</span>
                <b>{money(report.summary.accrualNetIncome)}</b>
                <small>
                  {t("Incl. {value} depreciation", money(report.summary.depreciation))}
                </small>
              </div>
            </div>
          </section>

          {report.period.entryCount === 0 && report.summary.closingNetWorth === 0 ? (
            <section className="panel report-card">
              <p className="sub report-empty-copy">{t("No activity in this period")}</p>
            </section>
          ) : (
            <>
              {/* Block 2: Net Worth Bridge */}
              <NetWorthBridge report={report} />

              {/* Block 3: Monthly Cashflow & Net Worth Trend */}
              <MonthlyPulseChart report={report} onJumpMonth={onJumpMonth} />

              {/* Block 4: Expense Structure + Income & Top Outflows */}
              <div className="report-split-grid">
                <ExpenseStructureCard report={report} />
                <IncomeAndTopCard report={report} />
              </div>

              {/* Block 5: Balance Sheet Comparison */}
              <BalanceSheetCard report={report} />

              {/* Block 6: Fixed Assets & Depreciation */}
              <FixedAssetsCard report={report} />
            </>
          )}
        </>
      )}
    </div>
  );
}
