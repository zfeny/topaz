import { useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { api, entryTotalMinor, fraction, funds, today, useLoad, type Account, type Bootstrap } from "./data";
import { DISPLAY_CURRENCIES, useI18n, type DisplayCurrency, type Locale, type Notice } from "./i18n";
import { Alert, Form } from "./ui";

async function serverVersion(): Promise<string> {
  const response = await fetch("/api/health");
  if (!response.ok) throw new Error((await response.text()) || response.statusText);
  const reply = (await response.json()) as { version?: string };
  if (!reply.version) throw new Error("Missing server version");
  return reply.version;
}

function downloadFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function transactionsCsv(entries: Bootstrap["entries"], accounts: Account[] = []) {
  const esc = (value: string) => {
    const safe = /^[=+@\-\t\r]/.test(value) ? "'" + value : value;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const header = [
    "Date",
    "Type",
    "Description",
    "CNY Amount",
    "Foreign Currency",
    "Foreign Amount",
    "Status",
    "Account",
    "Category",
  ];
  const lines = entries.map((entry) => {
    const cnyTotal = entryTotalMinor(entry);
    let foreignCurrency = entry.spentCurrency ?? "";
    let foreignAmt =
      entry.spentCurrency && entry.spentAmountMinor !== null
        ? (entry.spentAmountMinor / 10 ** fraction(entry.spentCurrency)).toFixed(fraction(entry.spentCurrency))
        : "";
    if (!foreignCurrency) {
      const fxLine = entry.postings.find((p) => p.origCurrency && p.origCurrency !== "CNY" && p.origAmount !== 0);
      if (fxLine) {
        foreignCurrency = fxLine.origCurrency;
        const digits = fraction(fxLine.origCurrency);
        foreignAmt = (Math.abs(fxLine.origAmount) / 10 ** digits).toFixed(digits);
      }
    }
    const fundNames: string[] = [];
    const catNames: string[] = [];
    for (const p of entry.postings) {
      const acc = accountById.get(p.accountId);
      if (!acc) continue;
      if (acc.subtype === "OPERATING_EXPENSE" || acc.subtype === "OPERATING_INCOME") {
        if (!catNames.includes(acc.name)) catNames.push(acc.name);
      } else if (funds(acc)) {
        if (!fundNames.includes(acc.name)) fundNames.push(acc.name);
      }
    }
    return [
      entry.entryDate,
      entry.intentType,
      entry.description,
      (cnyTotal / 100).toFixed(2),
      foreignCurrency,
      foreignAmt,
      entry.settlementStatus,
      fundNames.join(" → "),
      catNames.join(", "),
    ]
      .map(esc)
      .join(",");
  });
  return "\uFEFF" + [header.join(","), ...lines].join("\n");
}

type Props = {
  accounts: Account[];
  archived: boolean;
  setArchived: (value: boolean) => void;
  done: (notice: Notice) => void;
  onLock?: () => void;
};

export function Settings({ accounts, archived, setArchived, done, onLock }: Props) {
  const { t, accountName, locale, setLocale, displayCurrency, setDisplayCurrency, fxQuote, fxError } = useI18n();
  const paymentAccounts = accounts.filter((a) => funds(a) && !a.isArchived);
  const [defaultAccountId, setDefaultAccountId] = useState(
    () =>
      localStorage.getItem("topaz.defaultPaymentAccountId") ||
      paymentAccounts.find((a) => a.id === "cash")?.id ||
      paymentAccounts[0]?.id ||
      "",
  );
  const [defaultMethod, setDefaultMethod] = useState(
    () => localStorage.getItem("topaz.defaultDepreciationMethod") || "STRAIGHT_LINE",
  );
  const [fxBusy, setFxBusy] = useState(false);
  const [fxLoadError, setFxLoadError] = useState("");
  const [fxRates, setFxRates] = useState<{ currency: string; rate: number }[]>([]);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState("");
  const version = useLoad("version", serverVersion);

  async function refreshFx() {
    setFxBusy(true);
    setFxLoadError("");
    try {
      const dateStr = today();
      const targets = ["USD", "THB", "SGD", "EUR"];
      const results = await Promise.all(
        targets.map(async (currency) => {
          const quote = await api<{ rate: number }>(`fx/rate?currency=${currency}&date=${dateStr}`);
          return { currency, rate: quote.rate };
        }),
      );
      setFxRates(results);
    } catch (err) {
      setFxLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setFxBusy(false);
    }
  }

  async function exportData(format: "json" | "csv") {
    setExportBusy(true);
    setExportError("");
    try {
      if (format === "csv") {
        const entries = await api<Bootstrap["entries"]>("entries");
        downloadFile(`topaz-transactions-${today()}.csv`, transactionsCsv(entries, accounts), "text/csv;charset=utf-8");
      } else {
        const snapshot = await api("export");
        downloadFile(`topaz-backup-${today()}.json`, JSON.stringify(snapshot, null, 2), "application/json");
      }
    } catch (err) {
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setExportBusy(false);
    }
  }

  return (
    <div className="settings-grid">
      <section className="panel settings-card">
        <h2>{t("Preferences")}</h2>
        <Form
          className="entry-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (defaultAccountId) localStorage.setItem("topaz.defaultPaymentAccountId", defaultAccountId);
            localStorage.setItem("topaz.defaultDepreciationMethod", defaultMethod);
            done("Preferences saved.");
          }}
        >
          <label>
            {t("Display currency")}
            <select
              value={displayCurrency}
              onChange={(e) => setDisplayCurrency(e.target.value as DisplayCurrency)}
            >
              {DISPLAY_CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code} · {t(c.name)}
                </option>
              ))}
            </select>
            <small className="field-hint">
              {displayCurrency === "CNY"
                ? t("Base currency · CNY")
                : fxQuote?.currency === displayCurrency
                  ? `${t("Display · {value}", displayCurrency)} · 1 = ¥${
                      fxQuote.rate >= 0.1 ? fxQuote.rate.toFixed(2) : fxQuote.rate.toFixed(4)
                    }`
                  : fxError
                    ? t("FX unavailable")
                    : t("Loading FX…")}
            </small>
          </label>
          <label>
            {t("Default payment account")}
            <select value={defaultAccountId} onChange={(e) => setDefaultAccountId(e.target.value)}>
              {paymentAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountName(a)} · {a.currency}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("Default depreciation method")}
            <select value={defaultMethod} onChange={(e) => setDefaultMethod(e.target.value)}>
              <option value="STRAIGHT_LINE">{t("Evenly over time (Straight-line)")}</option>
              <option value="SYD">{t("More in the early months (SYD)")}</option>
            </select>
          </label>
          <label>
            {t("Language")}
            <select value={locale} onChange={(e) => setLocale(e.target.value as Locale)}>
              <option value="en">English</option>
              <option value="zh-CN">简体中文</option>
            </select>
          </label>
          <label className="toggle-row">
            <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
            <span>{t("Show archived")}</span>
          </label>
          <button className="primary full-mobile-btn">{t("Save preferences")}</button>
        </Form>
      </section>

      <div className="settings-side-stack">
        <section className="panel settings-card">
          <h2>{t("Exchange rates & backup")}</h2>
          <div className="setting-row">
            <span>{t("Today's public FX feed")}</span>
            <button type="button" className="secondary" disabled={fxBusy} onClick={refreshFx}>
              <RefreshCw size={14} />
              {fxBusy ? t("Refreshing…") : t("Check rates")}
            </button>
          </div>
          {fxLoadError && <Alert>{fxLoadError}</Alert>}
          {fxRates.length > 0 && (
            <dl className="fx-preview">
              {fxRates.map((item) => (
                <div key={item.currency}>
                  <dt>1 {item.currency}</dt>
                  <dd>¥{item.rate.toFixed(4)}</dd>
                </div>
              ))}
            </dl>
          )}
          {exportError && <Alert>{exportError}</Alert>}
          <div className="settings-actions">
            <button type="button" className="secondary" disabled={exportBusy} onClick={() => exportData("csv")}>
              <Download size={14} />
              {t("Export Transactions CSV")}
            </button>
            <button type="button" className="secondary" disabled={exportBusy} onClick={() => exportData("json")}>
              <Download size={14} />
              {t("Export JSON Backup")}
            </button>
          </div>
        </section>

        <section className="panel settings-card">
          <h2>{t("System information")}</h2>
          <dl>
            <div>
              <dt>{t("Base currency")}</dt>
              <dd>CNY</dd>
            </div>
            <div>
              <dt>{t("Active accounts")}</dt>
              <dd>
                {
                  accounts.filter(
                    (a) =>
                      !a.isArchived &&
                      ["CASH", "CHECKING", "SAVING", "CREDIT", "RECEIVABLE", "INVESTMENT"].includes(a.subtype),
                  ).length
                }
              </dd>
            </div>
            <div>
              <dt>{t("Local MCP endpoint")}</dt>
              <dd>
                <code>{window.location.origin}/mcp</code>
              </dd>
            </div>
            <div>
              <dt>{t("Server version")}</dt>
              <dd>{version.data ?? "…"}</dd>
            </div>
          </dl>
          {version.error && <Alert>{version.error}</Alert>}
          {onLock && (
            <div className="settings-actions">
              <button type="button" className="secondary" onClick={onLock}>
                {t("Lock ledger")}
              </button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
