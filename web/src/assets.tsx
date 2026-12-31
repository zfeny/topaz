import { useState } from "react";
import { Box, CalendarCheck, LineChart, PiggyBank, Plus } from "lucide-react";
import { useI18n, type Notice } from "./i18n";
import { api, currentMonth, isFutureMonth, shiftMonth, today, useLoad, type Account, type GoalsOverview, type ValuedAsset } from "./data";
import { EntryForm } from "./entry";
import type { NavigateOptions } from "./nav";
import { Alert, Modal } from "./ui";

type ScheduleRow = {
  period: number;
  yearMonth: string;
  charge: number;
  accumulated: number;
  netValue: number;
  state: "posted" | "pending" | "current" | "upcoming";
};

function buildSchedule(asset: ValuedAsset, currentMonth: string): ScheduleRow[] {
  const basis = BigInt(asset.purchasePriceMinor - asset.salvageValueMinor);
  const n = BigInt(asset.usefulLifeMonths);
  const [startYear, startMonth] = asset.purchaseDate.slice(0, 7).split("-").map(Number);
  const rows: ScheduleRow[] = [];
  let accum = 0n;

  for (let k = 1; k <= asset.usefulLifeMonths; k++) {
    const raw =
      k === asset.usefulLifeMonths
        ? basis - accum
        : asset.deprMethod === "STRAIGHT_LINE"
          ? basis / n
          : (basis * 2n * (n - BigInt(k) + 1n)) / (n * (n + 1n));
    accum += raw;
    const totalMonths = startYear * 12 + (startMonth - 1) + (k - 1);
    const y = Math.floor(totalMonths / 12);
    const m = (totalMonths % 12) + 1;
    const ym = `${y}-${String(m).padStart(2, "0")}`;
    if (asset.disposedDate && ym > asset.disposedDate.slice(0, 7)) break;
    const state: ScheduleRow["state"] =
      asset.lastDeprMonth && ym <= asset.lastDeprMonth
        ? "posted"
        : ym < currentMonth
          ? "pending"
          : ym === currentMonth
            ? "current"
            : "upcoming";
    rows.push({
      period: k,
      yearMonth: ym,
      charge: Number(raw),
      accumulated: Number(accum),
      netValue: asset.purchasePriceMinor - Number(accum),
      state,
    });
  }
  return rows;
}

function AssetDetailModal({
  asset,
  asOf,
  close,
}: {
  asset: ValuedAsset;
  asOf: string;
  close: () => void;
}) {
  const { t, date, money } = useI18n();
  const currentMonth = asOf.slice(0, 7);
  const schedule = buildSchedule(asset, currentMonth);
  const points = [
    { x: 0, y: asset.purchasePriceMinor, ym: asset.purchaseDate.slice(0, 7) },
    ...schedule.map((row) => ({ x: row.period, y: row.netValue, ym: row.yearMonth })),
  ];
  const maxVal = Math.max(1, asset.purchasePriceMinor);
  const w = 520;
  const h = 140;
  const padX = 12;
  const padY = 14;
  const innerW = w - padX * 2;
  const innerH = h - padY * 2;
  const toX = (i: number) => padX + (i / Math.max(1, points.length - 1)) * innerW;
  const toY = (val: number) => padY + (1 - val / maxVal) * innerH;
  const linePath = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${toX(i).toFixed(1)},${toY(p.y).toFixed(1)}`)
    .join(" ");
  const areaPath = `${linePath} L${toX(points.length - 1).toFixed(1)},${(h - padY).toFixed(1)} L${toX(0).toFixed(1)},${(h - padY).toFixed(1)} Z`;
  const currentIndex = points.findIndex((p) => p.ym === currentMonth);
  const activePoint = currentIndex >= 0 ? points[currentIndex] : undefined;

  return (
    <Modal title={asset.name} close={close} size="wide">
      <div className="asset-detail-body">
        <div className="asset-detail-summary">
          <div>
            <span>{t("Purchase price")}</span>
            <strong>{money(asset.purchasePriceMinor)}</strong>
          </div>
          <div>
            <span>{t("Estimated value")}</span>
            <strong>{money(asset.valuation.currentNetValue)}</strong>
          </div>
          <div>
            <span>{t("Accumulated depreciation")}</span>
            <strong>{money(asset.valuation.accumulatedDepreciation)}</strong>
          </div>
          <div>
            <span>{t("Salvage value")}</span>
            <strong>{money(asset.salvageValueMinor)}</strong>
          </div>
        </div>
        <div className="asset-curve-card">
          <div className="asset-curve-meta">
            <span>{t("Purchased {value}", date(asset.purchaseDate))}</span>
            <span>
              {t(asset.deprMethod === "SYD" ? "Sum-of-years’ digits (SYD)" : "Straight-line")} ·{" "}
              {asset.usefulLifeMonths}m
            </span>
          </div>
          <svg viewBox={`0 0 ${w} ${h}`} className="asset-curve-svg" role="img" aria-label={t("Value schedule")}>
            <path d={areaPath} fill="#303a2914" />
            <path d={linePath} fill="none" stroke="#303a29" strokeWidth="2.2" strokeLinejoin="round" />
            {activePoint && currentIndex >= 0 && (
              <>
                <line
                  x1={toX(currentIndex)}
                  y1={padY}
                  x2={toX(currentIndex)}
                  y2={h - padY}
                  stroke="#c99537"
                  strokeDasharray="3 3"
                  strokeWidth="1.2"
                />
                <circle
                  cx={toX(currentIndex)}
                  cy={toY(activePoint.y)}
                  r="4.5"
                  fill="#c99537"
                  stroke="#fff"
                  strokeWidth="1.5"
                />
              </>
            )}
          </svg>
        </div>
        <div className="mobile-scroll-hint">{t("Swipe horizontally to see more")}</div>
        <div className="asset-schedule-wrap">
          <table className="asset-schedule-table">
            <thead>
              <tr>
                <th>{t("Period")}</th>
                <th>{t("Month")}</th>
                <th>{t("Monthly depreciation")}</th>
                <th>{t("Accumulated depreciation")}</th>
                <th>{t("Remaining value")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {schedule.map((row) => (
                <tr key={row.period} className={row.state === "current" ? "is-current" : undefined}>
                  <td>{row.period}</td>
                  <td>{row.yearMonth}</td>
                  <td>{money(row.charge)}</td>
                  <td>{money(row.accumulated)}</td>
                  <td>
                    <strong>{money(row.netValue)}</strong>
                  </td>
                  <td>
                    <span className={`schedule-badge ${row.state}`}>
                      {t(
                        row.state === "posted"
                          ? "Posted"
                          : row.state === "pending"
                            ? "Pending"
                            : row.state === "current"
                              ? "Current month"
                              : "Upcoming",
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  );
}

export function Assets({
  month,
  asOf,
  assets,
  accounts,
  done,
  onDisposedDate,
  go,
  add,
}: {
  month: string;
  asOf: string;
  assets: ValuedAsset[];
  accounts: Account[];
  done: (message: Notice) => void;
  onDisposedDate?: (entryDate: string) => void;
  go?: (url: string, opts?: NavigateOptions) => void;
  add: () => void;
}) {
  const { t, date, money } = useI18n();
  const [sell, setSell] = useState<ValuedAsset>();
  const [detail, setDetail] = useState<ValuedAsset>();
  const goalsState = useLoad(
    `asset-goals/${asOf}/${assets.length}`,
    () => api<GoalsOverview>(`goals?asOfDate=${encodeURIComponent(asOf)}`),
    { keepPrevious: true },
  );
  const replacementByAsset = new Map(
    (goalsState.data?.goals ?? [])
      .filter((g) => g.status === "ACTIVE" && g.sourceAssetId)
      .map((g) => [g.sourceAssetId!, g]),
  );
  return (
    <>
      <div className="asset-controls">
        <span className="sub">{t("Valuation as of {value}", date(asOf))}</span>
        <div className="asset-controls-actions">
          <RunDepreciation month={month} done={done} />
          <button type="button" className="primary asset-buy-btn" onClick={add}>
            <Plus size={16} />
            {t("Buy asset")}
          </button>
        </div>
      </div>
      {assets.length ? (
        <div className="asset-grid">
          {assets.map((asset) => {
            const sold = !!asset.disposedDate && asset.disposedDate <= asOf;
            const basis = asset.purchasePriceMinor - asset.salvageValueMinor;
            const percent = sold
              ? 100
              : basis
                ? Math.round((asset.valuation.accumulatedDepreciation / basis) * 100)
                : 0;
            return (
              <section className="panel asset" key={asset.id}>
                <div className="section-heading">
                  <span className="chip-icon sand">
                    <Box size={19} />
                  </span>
                  <span className="status">{t(sold ? "Sold" : asset.status === "IDLE" ? "Idle" : "Active")}</span>
                </div>
                <h2>
                  <button type="button" className="asset-title-btn" onClick={() => setDetail(asset)}>
                    {asset.name}
                  </button>
                </h2>
                <span className="sub">{t("Purchased {value}", date(asset.purchaseDate))}</span>
                <dl>
                  <div>
                    <dt>{t("Purchase price")}</dt>
                    <dd>{money(asset.purchasePriceMinor)}</dd>
                  </div>
                  <div>
                    <dt>{t("Net book value")}</dt>
                    <dd>{money(asset.bookValueMinor)}</dd>
                  </div>
                  <div>
                    <dt>{t("Estimated value")}</dt>
                    <dd>{money(asset.valuation.currentNetValue)}</dd>
                  </div>
                  <div>
                    <dt>{t("Daily cost")}</dt>
                    <dd>{t("{value}/day", money(asset.valuation.dailyCost))}</dd>
                  </div>
                </dl>
                <div className="bar-labels">
                  <span>{t(asset.deprMethod === "SYD" ? "Sum-of-years’ digits (SYD)" : "Straight-line")}</span>
                  <b>{percent}%</b>
                </div>
                <div className="bar light">
                  <span style={{ width: percent + "%" }} />
                </div>
                <div className="asset-card-actions">
                  <button type="button" className="secondary" onClick={() => setDetail(asset)}>
                    <LineChart size={15} />
                    {t("Value schedule")}
                  </button>
                  {go && asset.status !== "DISPOSED" && (
                    replacementByAsset.has(asset.id) ? (
                      <button
                        type="button"
                        className="secondary asset-goal-btn"
                        onClick={() => go("/goals", { scroll: "top" })}
                      >
                        <PiggyBank size={14} />
                        {t(
                          "Fund {value}%",
                          Math.round((replacementByAsset.get(asset.id)!.progressRatio ?? 0) * 100),
                        )}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="secondary asset-goal-btn"
                        onClick={() =>
                          go(`/goals?createForAsset=${encodeURIComponent(asset.id)}`, { scroll: "top" })
                        }
                      >
                        <PiggyBank size={14} />
                        {t("Plan replacement")}
                      </button>
                    )
                  )}
                  {asset.status !== "DISPOSED" && (
                    <button type="button" className="secondary" onClick={() => setSell(asset)}>
                      {t("Dispose / Sell")}
                    </button>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="panel empty">
          <span className="empty-icon">
            <Box />
          </span>
          <strong>{t("No fixed assets yet")}</strong>
          <p>{t("Add a purchase to see its value and daily cost.")}</p>
          <button type="button" className="primary" onClick={add}>
            <Plus size={15} />
            {t("Buy asset")}
          </button>
        </div>
      )}
      {detail && <AssetDetailModal asset={detail} asOf={asOf} close={() => setDetail(undefined)} />}
      {sell && (
        <Modal title={t("Sell {value}", sell.name)} close={() => setSell(undefined)} preventBackdropClose>
          <EntryForm
            action="ASSET_DISPOSE"
            asset={sell}
            accounts={accounts}
            done={(msg, meta) => {
              setSell(undefined);
              if (meta?.entryDate) onDisposedDate?.(meta.entryDate);
              done(msg);
            }}
          />
        </Modal>
      )}
    </>
  );
}

function latestCompletedMonth(): string {
  const cur = currentMonth();
  const now = today();
  const [y, m] = cur.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const monthEndDate = `${cur}-${String(lastDay).padStart(2, "0")}`;
  return now >= monthEndDate ? cur : shiftMonth(cur, -1);
}

export function RunDepreciation({ month, done }: { month: string; done: (message: Notice) => void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const future = isFutureMonth(month);
  const maxMonth = latestCompletedMonth();
  const targetMonth = month <= maxMonth ? month : maxMonth;
  const cappedToPrev = !future && month > maxMonth;
  async function run() {
    if (future) return;
    setBusy(true);
    setError("");
    try {
      const { entriesPosted } = await api<{ entriesPosted: number }>("assets/run-depreciation", {
        yearMonth: targetMonth,
      });
      done({ entriesPosted });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="run-depreciation">
      <button
        type="button"
        className="secondary"
        disabled={busy || future}
        title={
          future
            ? t("Cannot post depreciation for a future month")
            : cappedToPrev
              ? t("Posts completed months through {value}", targetMonth)
              : undefined
        }
        onClick={run}
      >
        <CalendarCheck size={15} />
        {busy
          ? t("Posting…")
          : cappedToPrev
            ? t("Run depreciation (through {value})", targetMonth)
            : t("Run monthly depreciation")}
      </button>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
