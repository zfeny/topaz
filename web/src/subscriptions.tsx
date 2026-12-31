import { useMemo, useState } from "react";
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Flame,
  PauseCircle,
  Pencil,
  Play,
  Plus,
  Repeat,
  ShieldCheck,
  SkipForward,
  Trash2,
} from "lucide-react";
import {
  api,
  currencyStep,
  decimalAmount,
  fraction,
  funds,
  minorUnits,
  today,
  useLoad,
  type Account,
  type SubscriptionBundle,
  type SubscriptionCycle,
  type SubscriptionStatus,
  type SubscriptionView,
  type UserSettings,
} from "./data";
import { useI18n, type Notice } from "./i18n";
import { Alert, Form, Modal, Select } from "./ui";

const COMMON_CURRENCIES = [
  "CNY",
  "USD",
  "EUR",
  "GBP",
  "JPY",
  "HKD",
  "SGD",
  "THB",
  "AUD",
  "CAD",
  "CHF",
  "KRW",
  "TWD",
  "IDR",
  "MYR",
] as const;

const CYCLE_OPTIONS: { value: SubscriptionCycle; label: string }[] = [
  { value: "MONTHLY", label: "Monthly" },
  { value: "YEARLY", label: "Yearly" },
  { value: "QUARTERLY", label: "Quarterly" },
  { value: "SEMIANNUAL", label: "Semiannual" },
  { value: "WEEKLY", label: "Weekly" },
  { value: "CUSTOM_MONTHS", label: "Custom months" },
];

const STATUS_OPTIONS: { value: SubscriptionStatus; label: string }[] = [
  { value: "ACTIVE", label: "Active" },
  { value: "TRIAL", label: "Trial" },
  { value: "PAUSED", label: "Paused" },
  { value: "CANCELLED", label: "Cancelled" },
];

function cycleBadgeLabel(
  cycle: SubscriptionCycle,
  cycleMonths: number,
  t: (k: string, v?: string | number) => string,
) {
  switch (cycle) {
    case "WEEKLY":
      return t("Weekly");
    case "MONTHLY":
      return t("Monthly");
    case "QUARTERLY":
      return t("Quarterly");
    case "SEMIANNUAL":
      return t("Semiannual");
    case "YEARLY":
      return t("Yearly");
    case "CUSTOM_MONTHS":
      return t("Every {value} mo", cycleMonths);
  }
}

function statusBadgeLabel(status: SubscriptionStatus, t: (k: string, v?: string | number) => string) {
  switch (status) {
    case "ACTIVE":
      return t("Active");
    case "TRIAL":
      return t("Trial");
    case "PAUSED":
      return t("Paused");
    case "CANCELLED":
      return t("Cancelled");
  }
}

function formatNativeAmount(minor: number, currency: string, locale: string) {
  const digits = fraction(currency);
  const val = minor / 10 ** digits;
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(val);
  } catch {
    return `${val.toFixed(digits)} ${currency}`;
  }
}

function SubscriptionModal({
  initial,
  accounts,
  settings,
  close,
  saved,
}: {
  initial?: SubscriptionView;
  accounts: Account[];
  settings?: UserSettings;
  close: () => void;
  saved: (notice: Notice) => void;
}) {
  const { t, accountName, baseCurrency } = useI18n();
  const isEdit = Boolean(initial);

  const paymentAccounts = useMemo(
    () => accounts.filter((a) => funds(a) && ["CASH", "CHECKING", "SAVING", "CREDIT"].includes(a.subtype)),
    [accounts],
  );
  const expenseAccounts = useMemo(
    () => accounts.filter((a) => !a.isArchived && a.subtype === "OPERATING_EXPENSE"),
    [accounts],
  );

  const [name, setName] = useState(initial?.name ?? "");
  const [currency, setCurrency] = useState(initial?.currency ?? baseCurrency);
  const [amount, setAmount] = useState(() =>
    initial ? decimalAmount(initial.amountMinor, initial.currency) : "",
  );
  const [billingCycle, setBillingCycle] = useState<SubscriptionCycle>(initial?.billingCycle ?? "MONTHLY");
  const [cycleMonths, setCycleMonths] = useState(String(initial?.cycleMonths ?? 1));
  const [nextBillingDate, setNextBillingDate] = useState(initial?.nextBillingDate ?? today());
  const [paymentAccountId, setPaymentAccountId] = useState(
    initial?.paymentAccountId ||
      settings?.defaultPaymentAccountId ||
      paymentAccounts[0]?.id ||
      "",
  );
  const [expenseAccountId, setExpenseAccountId] = useState(
    initial?.expenseAccountId || expenseAccounts[0]?.id || "",
  );
  const [status, setStatus] = useState<SubscriptionStatus>(initial?.status ?? "ACTIVE");
  const [trialEndDate, setTrialEndDate] = useState(initial?.trialEndDate ?? "");
  const [autoPost, setAutoPost] = useState(initial?.autoPost ?? false);
  const [isEssential, setIsEssential] = useState(initial?.isEssential ?? false);
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const step = currencyStep(currency);
  const currencyOptions = [...new Set([baseCurrency, currency, ...COMMON_CURRENCIES])];
  const isAmortized =
    billingCycle === "QUARTERLY" ||
    billingCycle === "SEMIANNUAL" ||
    billingCycle === "YEARLY" ||
    (billingCycle === "CUSTOM_MONTHS" && Number(cycleMonths) > 1);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const amountMinor = minorUnits(amount.trim(), currency);
      if (amountMinor <= 0) throw new Error(t("Amount must be greater than 0"));
      const parsedCycleMonths =
        billingCycle === "CUSTOM_MONTHS" ? Math.max(1, Math.min(120, Math.trunc(Number(cycleMonths) || 1))) : undefined;
      const body = {
        name: name.trim(),
        amountMinor,
        currency,
        billingCycle,
        ...(parsedCycleMonths !== undefined && { cycleMonths: parsedCycleMonths }),
        nextBillingDate,
        paymentAccountId,
        expenseAccountId,
        autoPost,
        isEssential,
        status,
        trialEndDate: status === "TRIAL" && trialEndDate ? trialEndDate : null,
        notes: notes.trim(),
      };
      if (isEdit && initial) {
        await api(`subscriptions/${encodeURIComponent(initial.id)}`, { method: "PATCH", body });
        saved("Subscription updated.");
      } else {
        await api("subscriptions", body);
        saved("Subscription created.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={t(isEdit ? "Edit subscription" : "Add subscription")}
      close={close}
      preventBackdropClose={busy}
    >
      <Form className="entry-form" onSubmit={submit}>
        <label>
          {t("Service name")}
          <input
            required
            autoFocus
            pattern=".*\S.*"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("e.g. Cloud VPS, iCloud+, Spotify")}
          />
        </label>

        <div className="form-grid">
          <label>
            {t("Amount ({value})", currency)}
            <input
              required
              type="number"
              inputMode="decimal"
              min={step}
              step={step}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
            />
          </label>
          <label>
            {t("Currency")}
            <Select
              value={currency}
              onChange={setCurrency}
              ariaLabel={t("Currency")}
              options={currencyOptions.map((c) => ({ value: c, label: c }))}
            />
          </label>
        </div>

        <div className="form-grid">
          <label>
            {t("Billing cycle")}
            <Select
              value={billingCycle}
              onChange={(val) => setBillingCycle(val as SubscriptionCycle)}
              ariaLabel={t("Billing cycle")}
              options={CYCLE_OPTIONS.map((o) => ({ value: o.value, label: t(o.label) }))}
            />
          </label>
          <label>
            {t("Next billing")}
            <input
              type="date"
              required
              value={nextBillingDate}
              onChange={(e) => setNextBillingDate(e.target.value)}
            />
          </label>
        </div>

        {billingCycle === "CUSTOM_MONTHS" && (
          <label>
            {t("Cycle length (months)")}
            <input
              type="number"
              inputMode="numeric"
              min="1"
              max="120"
              step="1"
              required
              value={cycleMonths}
              onChange={(e) => setCycleMonths(e.target.value)}
            />
          </label>
        )}

        {isAmortized && (
          <p className="field-hint subs-amortize-hint">
            {t(
              "Multi-month plan: full cashflow posts on billing date (excluded from one-month budget spike) while its monthly share counts toward your daily budget bar.",
            )}
          </p>
        )}

        <div className="form-grid">
          <label>
            {t("Paid from")}
            <Select
              value={paymentAccountId}
              onChange={setPaymentAccountId}
              ariaLabel={t("Paid from")}
              options={paymentAccounts.map((a) => ({
                value: a.id,
                label: accountName(a),
                meta: a.currency,
              }))}
            />
          </label>
          <label>
            {t("Category")}
            <Select
              value={expenseAccountId}
              onChange={setExpenseAccountId}
              ariaLabel={t("Category")}
              options={expenseAccounts.map((a) => ({
                value: a.id,
                label: accountName(a),
              }))}
            />
          </label>
        </div>

        <div className="form-grid">
          <label>
            {t("Status")}
            <Select
              value={status}
              onChange={(val) => setStatus(val as SubscriptionStatus)}
              ariaLabel={t("Status")}
              options={STATUS_OPTIONS.map((o) => ({ value: o.value, label: t(o.label) }))}
            />
          </label>
          {status === "TRIAL" && (
            <label>
              {t("Trial end date")} <span className="muted">{t("(optional)")}</span>
              <input
                type="date"
                value={trialEndDate}
                onChange={(e) => setTrialEndDate(e.target.value)}
              />
            </label>
          )}
        </div>

        <label className="toggle-row">
          <input type="checkbox" checked={isEssential} onChange={(e) => setIsEssential(e.target.checked)} />
          <span>{t("Essential service (keep during layoff)")}</span>
        </label>

        <label className="toggle-row">
          <input type="checkbox" checked={autoPost} onChange={(e) => setAutoPost(e.target.checked)} />
          <span>{t("Auto-post expense when due")}</span>
        </label>

        <label>
          {t("Notes")} <span className="muted">{t("(optional)")}</span>
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={t("Account email, renewal tip, etc.")}
          />
        </label>

        {error && <Alert>{error}</Alert>}
        <div className="modal-actions">
          <button type="button" className="secondary" disabled={busy} onClick={close}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={busy}>
            {t(busy ? "Saving…" : isEdit ? "Save changes" : "Add subscription")}
          </button>
        </div>
      </Form>
    </Modal>
  );
}

function ChargeSubscriptionModal({
  sub,
  close,
  charged,
}: {
  sub: SubscriptionView;
  close: () => void;
  charged: () => void;
}) {
  const { t, baseCurrency } = useI18n();
  const [entryDate, setEntryDate] = useState(sub.nextBillingDate);
  const [amount, setAmount] = useState(() => decimalAmount(sub.amountMinor, sub.currency));
  const [excludeFromBudget, setExcludeFromBudget] = useState(sub.isAmortized);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const step = currencyStep(sub.currency);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const amountMinor = minorUnits(amount.trim(), sub.currency);
      if (amountMinor <= 0) throw new Error(t("Amount must be greater than 0"));
      await api(`subscriptions/${encodeURIComponent(sub.id)}/charge`, {
        entryDate,
        amountMinor,
        excludeFromBudget,
      });
      charged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={t("Confirm renewal charge")} close={close} preventBackdropClose={busy}>
      <Form className="entry-form" onSubmit={submit}>
        <p className="sub">
          <strong>{sub.name}</strong> · {sub.paymentAccountName} → {sub.expenseAccountName}
          {sub.currency !== baseCurrency && ` (${sub.currency})`}
        </p>
        <div className="form-grid">
          <label>
            {t("Amount ({value})", sub.currency)}
            <input
              required
              autoFocus
              type="number"
              inputMode="decimal"
              min={step}
              step={step}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <label>
            {t("Date")}
            <input type="date" required value={entryDate} onChange={(e) => setEntryDate(e.target.value)} />
          </label>
        </div>
        <label className="toggle-row">
          <input
            type="checkbox"
            checked={excludeFromBudget}
            onChange={(e) => setExcludeFromBudget(e.target.checked)}
          />
          <span>{t("Exclude from daily budget (amortized / one-off)")}</span>
        </label>
        {error && <Alert>{error}</Alert>}
        <div className="modal-actions">
          <button type="button" className="secondary" disabled={busy} onClick={close}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={busy}>
            {t(busy ? "Saving…" : "Charge now")}
          </button>
        </div>
      </Form>
    </Modal>
  );
}

export function SubscriptionsWorkspace({
  accounts,
  settings,
  asOf,
  version,
  done,
}: {
  accounts: Account[];
  settings?: UserSettings;
  asOf: string;
  version: number;
  done: (notice: Notice) => void;
}) {
  const { t, locale, date, money, baseCurrency } = useI18n();
  const [localVersion, setLocalVersion] = useState(0);
  const [statusFilter, setStatusFilter] = useState<"ALL" | SubscriptionStatus>("ALL");
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<SubscriptionView | undefined>();
  const [charging, setCharging] = useState<SubscriptionView | undefined>();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");

  const state = useLoad(
    `subscriptions/${asOf}/${version}/${localVersion}`,
    () => api<SubscriptionBundle>(`subscriptions?asOfDate=${encodeURIComponent(asOf)}`),
    { keepPrevious: true },
  );

  const bundle = state.data;
  const items = bundle?.items ?? [];
  const summary = bundle?.summary;

  const filtered = useMemo(() => {
    if (statusFilter === "ALL") return items;
    return items.filter((s) => s.status === statusFilter);
  }, [items, statusFilter]);

  function refresh(notice: Notice) {
    setLocalVersion((v) => v + 1);
    done(notice);
  }

  async function handleSkip(sub: SubscriptionView) {
    setBusyId(sub.id);
    setActionError("");
    try {
      await api(`subscriptions/${encodeURIComponent(sub.id)}/skip`, { method: "POST" });
      refresh("Subscription cycle skipped.");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(sub: SubscriptionView) {
    setBusyId(sub.id);
    setActionError("");
    try {
      await api(`subscriptions/${encodeURIComponent(sub.id)}`, { method: "DELETE" });
      setConfirmDeleteId(null);
      refresh("Subscription deleted.");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="subs-workspace">
      {summary && (
        <section className="subs-kpi-grid" aria-label={t("Fixed monthly burn")}>
          <article className="panel subs-kpi-card is-hero">
            <div className="card-caption">
              <span className="small-icon">
                <Flame size={15} />
              </span>
              {t("Fixed monthly burn")}
            </div>
            <strong>{money(summary.fixedMonthlyBurnMinor)}</strong>
            <small>
              {t("Depreciation")} {money(summary.monthlyDepreciationMinor)} + {t("Subscriptions")}{" "}
              {money(summary.totalMonthlyEquivalentMinor)}
            </small>
            <small className="subs-kpi-daily">
              ≈ {money(Math.round(summary.fixedMonthlyBurnMinor / 30))} / {t("day")}
            </small>
          </article>

          <article className="panel subs-kpi-card">
            <div className="card-caption">
              <span className="small-icon sand">
                <Repeat size={15} />
              </span>
              {t("Monthly equivalent")}
            </div>
            <strong>{money(summary.totalMonthlyEquivalentMinor)}</strong>
            <small>
              {t("Annualized")} {money(summary.annualizedMinor)} · {summary.activeCount} {t("Active")}
            </small>
          </article>

          <article className="panel subs-kpi-card">
            <div className="card-caption">
              <span className="small-icon">
                <CalendarClock size={15} />
              </span>
              {t("Budget amortization")}
            </div>
            <strong>{money(summary.amortizedMonthlyBudgetMinor)}</strong>
            <small>{t("Added into monthly daily budget bar")}</small>
          </article>

          <article className="panel subs-kpi-card">
            <div className="card-caption">
              <span className="small-icon">
                <ShieldCheck size={15} />
              </span>
              {t("Essential")} / {t("Discretionary")}
            </div>
            <strong>
              {money(summary.essentialMonthlyMinor)} / {money(summary.discretionaryMonthlyMinor)}
            </strong>
            <small>
              {summary.dueCount > 0
                ? t("{value} due now", summary.dueCount)
                : summary.upcoming14dCount > 0
                  ? t("{value} renewing in 14d", summary.upcoming14dCount)
                  : t("All renewals on schedule")}
            </small>
          </article>
        </section>
      )}

      {summary && summary.missingFxCurrencies.length > 0 && (
        <Alert>
          {t(
            "Missing cached FX rate for {value}. Refresh rates in Settings or record an entry to include in totals.",
            summary.missingFxCurrencies.join(", "),
          )}
        </Alert>
      )}

      {actionError && <Alert>{actionError}</Alert>}
      {state.error && <Alert>{state.error}</Alert>}

      <section className="panel subs-list-panel">
        <div className="subs-toolbar">
          <div className="filter-pills" role="group" aria-label={t("Status")}>
            {(["ALL", "ACTIVE", "TRIAL", "PAUSED", "CANCELLED"] as const).map((st) => (
              <button
                key={st}
                type="button"
                className="filter-pill"
                aria-pressed={statusFilter === st}
                onClick={() => setStatusFilter(st)}
              >
                {st === "ALL" ? t("All") : statusBadgeLabel(st, t)}
              </button>
            ))}
          </div>
          <button type="button" className="primary" onClick={() => setCreating(true)}>
            <Plus size={15} />
            {t("Add subscription")}
          </button>
        </div>

        {filtered.length === 0 ? (
          <div className="empty">
            <div className="empty-icon">
              <Repeat size={22} />
            </div>
            <strong>{t("No subscriptions yet")}</strong>
            <p>
              {t(
                "Track recurring bills like cloud servers, streaming, or memberships. Annual plans automatically amortize into your daily budget.",
              )}
            </p>
            <button type="button" className="primary" onClick={() => setCreating(true)}>
              <Plus size={15} />
              {t("Add subscription")}
            </button>
          </div>
        ) : (
          <div className="subs-cards">
            {filtered.map((sub) => {
              const busy = busyId === sub.id;
              const isConfirmingDel = confirmDeleteId === sub.id;
              const dueLabel = sub.isDue
                ? sub.daysUntilBilling === 0
                  ? t("Due today")
                  : t("Overdue {value}d", Math.abs(sub.daysUntilBilling))
                : sub.isUpcoming14d
                  ? t("In {value}d", sub.daysUntilBilling)
                  : date(sub.nextBillingDate);

              return (
                <article
                  key={sub.id}
                  className={
                    "subs-row-card" +
                    (sub.isDue ? " is-due" : "") +
                    (sub.status === "PAUSED" || sub.status === "CANCELLED" ? " is-muted" : "")
                  }
                >
                  <div className="subs-row-main">
                    <div className="subs-row-head">
                      <h3>{sub.name}</h3>
                      <div className="subs-badges">
                        <span className="ccy">{cycleBadgeLabel(sub.billingCycle, sub.cycleMonths, t)}</span>
                        <span className={`subs-status-badge is-${sub.status.toLowerCase()}`}>
                          {sub.status === "PAUSED" && <PauseCircle size={11} />}
                          {sub.status === "ACTIVE" && <CheckCircle2 size={11} />}
                          {statusBadgeLabel(sub.status, t)}
                        </span>
                        <span className={sub.isEssential ? "subs-tag is-essential" : "subs-tag"}>
                          {sub.isEssential ? t("Essential") : t("Discretionary")}
                        </span>
                        {sub.isAmortized && <span className="subs-tag is-amortized">{t("Amortized")}</span>}
                        {sub.autoPost && <span className="subs-tag">{t("Auto-post on due date")}</span>}
                      </div>
                    </div>

                    <div className="subs-row-meta">
                      <span>
                        {sub.paymentAccountName} → {sub.expenseAccountName}
                      </span>
                      <span className={sub.isDue ? "subs-due-text is-due" : sub.isUpcoming14d ? "subs-due-text is-soon" : undefined}>
                        {sub.isDue && <AlertCircle size={13} />}
                        {t("Next billing")}: {dueLabel}
                        {sub.isDue || sub.isUpcoming14d ? ` (${date(sub.nextBillingDate)})` : ""}
                      </span>
                      {sub.lastBilledDate && (
                        <span>
                          {t("Last billed")}: {date(sub.lastBilledDate)}
                        </span>
                      )}
                    </div>
                    {sub.notes && <p className="sub subs-row-notes">{sub.notes}</p>}
                  </div>

                  <div className="subs-row-right">
                    <div className="subs-row-amount">
                      <strong>{formatNativeAmount(sub.amountMinor, sub.currency, locale)}</strong>
                      {sub.monthlyEquivalentMinor !== null ? (
                        <small>
                          ≈ {money(sub.monthlyEquivalentMinor)}/{t("mo")}
                          {sub.currency !== baseCurrency && sub.baseAmountMinor !== null
                            ? ` · ${money(sub.baseAmountMinor)}`
                            : ""}
                        </small>
                      ) : (
                        <small>{t("FX unavailable")}</small>
                      )}
                    </div>

                    <div className="subs-row-actions">
                      {sub.status !== "CANCELLED" && (
                        <>
                          <button
                            type="button"
                            className={sub.isDue ? "primary subs-action-btn" : "secondary subs-action-btn"}
                            disabled={busy}
                            onClick={() => setCharging(sub)}
                          >
                            <Play size={13} />
                            {t("Charge now")}
                          </button>
                          <button
                            type="button"
                            className="secondary subs-action-btn"
                            disabled={busy}
                            onClick={() => void handleSkip(sub)}
                          >
                            <SkipForward size={13} />
                            {t("Skip cycle")}
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={t("Edit subscription")}
                        disabled={busy}
                        onClick={() => setEditing(sub)}
                      >
                        <Pencil size={14} />
                      </button>
                      {isConfirmingDel ? (
                        <button
                          type="button"
                          className="secondary delete subs-action-btn"
                          disabled={busy}
                          onClick={() => void handleDelete(sub)}
                        >
                          {t("Confirm delete")}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={t("Delete")}
                          disabled={busy}
                          onClick={() => setConfirmDeleteId(sub.id)}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {creating && (
        <SubscriptionModal
          accounts={accounts}
          settings={settings}
          close={() => setCreating(false)}
          saved={(notice) => {
            setCreating(false);
            refresh(notice);
          }}
        />
      )}

      {editing && (
        <SubscriptionModal
          initial={editing}
          accounts={accounts}
          settings={settings}
          close={() => setEditing(undefined)}
          saved={(notice) => {
            setEditing(undefined);
            refresh(notice);
          }}
        />
      )}

      {charging && (
        <ChargeSubscriptionModal
          sub={charging}
          close={() => setCharging(undefined)}
          charged={() => {
            setCharging(undefined);
            refresh("Subscription charged.");
          }}
        />
      )}
    </div>
  );
}
