import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BookOpen,
  Calendar,
  ChartColumn,
  Check,
  ChevronRight,
  Wallet,
  Gem,
  Settings as SettingsIcon,
  PanelLeft,
  Plus,
  X,
} from "lucide-react";
import { AccountsWorkspace, useDesktopAccounts, accountLedgerUrl, canAddEntry } from "./accounts";
import { Statistics } from "./statistics";
import { Settings } from "./settings";
import { api, period, today, useLoad, type Bootstrap } from "./data";
import { QuickEntry } from "./entry";
import { Entries } from "./ledger";
import { Alert, MonthPicker } from "./ui";
import { DISPLAY_CURRENCIES, I18nProvider, useI18n, type DisplayCurrency, type Notice } from "./i18n";
import "./style.css";

const pages = [
  { path: "/", name: "Transactions", Icon: BookOpen },
  { path: "/accounts", name: "Accounts", Icon: Wallet },
  { path: "/entry", name: "Quick entry", Icon: Plus },
  { path: "/stats", name: "Statistics", Icon: ChartColumn },
  { path: "/settings", name: "Settings", Icon: SettingsIcon },
] as const;

function monthOptions(selected: string) {
  const anchor = selected > today().slice(0, 7) ? selected : today().slice(0, 7);
  const [year, mon] = anchor.split("-").map(Number);
  const list: string[] = [];
  for (let i = 0; i < 12; i++) {
    const d = new Date(year, mon - 1 - i, 1);
    list.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  }
  return list;
}

function Transactions({
  data,
  budget,
  month,
  setMonth,
  done,
}: {
  data: Bootstrap;
  budget: number;
  month: string;
  setMonth: (m: string) => void;
  done: (msg: Notice) => void;
}) {
  const { t, locale, money } = useI18n();
  const { entries, accounts, cashflow } = data;
  const spend = cashflow.operatingSpend - cashflow.capex;
  const months = monthOptions(month);
  const monthFmt = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long" });
  return (
    <div className="tx-layout">
      <aside className="account-directory tx-month-rail" aria-label={t("Months")}>
        <dl className="rail-totals">
          <div>
            <dt>{t("Monthly cashflow spend")}</dt>
            <dd>{money(spend)}</dd>
          </div>
          <div>
            <dt>{t(spend > budget ? "{value} over budget" : "{value} remaining", money(Math.abs(budget - spend)))}</dt>
            <dd />
          </div>
        </dl>
        <nav className="category-nav">
          {months.map((m) => (
            <button
              key={m}
              type="button"
              className="category-link"
              aria-current={m === month ? "page" : undefined}
              onClick={() => setMonth(m)}
            >
              <Calendar size={15} />
              <span>{monthFmt.format(new Date(`${m}-01T00:00:00`))}</span>
              {m === month && <strong>{entries.length}</strong>}
            </button>
          ))}
        </nav>
      </aside>
      <div>
        <div className="month-summary tx-mobile-summary">
          <span>
            {t("Monthly cashflow spend")} <strong>{money(spend)}</strong>
          </span>
          <span className={spend > budget ? "over-budget" : ""}>
            {t(spend > budget ? "{value} over budget" : "{value} remaining", money(Math.abs(budget - spend)))}
          </span>
        </div>
        <section className="panel activity">
          <div className="section-heading">
            <h2>{t("Journal entries")}</h2>
            <span className="sub">
              {entries.length === 1 ? t("1 entry") : t("{value} entries", entries.length)}
            </span>
          </div>
          <Entries entries={entries} accounts={accounts} done={done} />
        </section>
      </div>
    </div>
  );
}
function UnlockScreen({ onUnlocked }: { onUnlocked: () => void }) {
  const { t, locale, setLocale } = useI18n();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!token.trim()) return;
    setBusy(true);
    setError("");
    try {
      await api("auth/login", { token: token.trim() });
      onUnlocked();
    } catch (err) {
      setError(err instanceof Error ? t(err.message) : t("Invalid access token"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="unlock-shell">
      <form className="panel unlock-card" onSubmit={submit}>
        <div className="unlock-brand">
          <span>
            <Gem size={24} />
          </span>
          <strong>Topaz</strong>
        </div>
        <h1>{t("Unlock Topaz")}</h1>
        <p>{t("Enter your access token to view and manage your ledger.")}</p>
        <label>
          {t("Access token")}
          <input
            type="password"
            autoFocus
            autoComplete="current-password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            required
          />
        </label>
        {error && <Alert>{error}</Alert>}
        <div className="unlock-actions">
          <button className="primary" disabled={busy}>
            {busy ? t("Unlocking…") : t("Unlock")}
          </button>
          <div className="lang-switch unlock-lang" role="group" aria-label={t("Language")}>
            <button type="button" aria-pressed={locale === "en"} onClick={() => setLocale("en")}>
              EN
            </button>
            <button type="button" aria-pressed={locale === "zh-CN"} onClick={() => setLocale("zh-CN")}>
              中文
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

function App() {
  const [auth, setAuth] = useState<{ authEnabled: boolean; authenticated: boolean }>();
  const [authError, setAuthError] = useState("");
  useEffect(() => {
    api<{ authEnabled: boolean; authenticated: boolean }>("auth/status")
      .then(setAuth)
      .catch((err) => setAuthError(err instanceof Error ? err.message : "Failed to load auth status"));
  }, []);
  if (authError) return <div className="unlock-shell"><Alert>{authError}</Alert></div>;
  if (!auth) return null;
  if (auth.authEnabled && !auth.authenticated) {
    return <UnlockScreen onUnlocked={() => setAuth({ authEnabled: true, authenticated: true })} />;
  }
  return (
    <LedgerApp
      onLock={
        auth.authEnabled
          ? async () => {
              await api("auth/logout", { method: "POST" });
              setAuth({ authEnabled: true, authenticated: false });
            }
          : undefined
      }
    />
  );
}

function LedgerApp({ onLock }: { onLock?: () => void }) {
  const { t, locale, setLocale, displayCurrency, setDisplayCurrency, fxQuote, fxError, noticeText } = useI18n();
  const activeCurrency = DISPLAY_CURRENCIES.find((c) => c.code === displayCurrency) ?? DISPLAY_CURRENCIES[0];
  const [route, setRoute] = useState(location.pathname + location.search),
    [month, setMonth] = useState(today().slice(0, 7));
  const [version, setVersion] = useState(0),
    [message, setMessage] = useState<Notice>();
  useEffect(() => {
    const update = () => setRoute(location.pathname + location.search);
    window.addEventListener("popstate", update);
    return () => window.removeEventListener("popstate", update);
  }, []);
  useEffect(() => {
    if (!message) return;
    const id = setTimeout(() => setMessage(undefined), 4500);
    return () => clearTimeout(id);
  }, [message]);
  const [pathname, search] = route.split("?");
  const path = pathname === "/ledger" ? "/" : pathname === "/assets" ? "/accounts" : pathname;
  const [budget, setBudget] = useState(() =>
    Number(localStorage.getItem("topaz.monthlyBudgetMinor") ?? 200000),
  );
  const [archived, setShowArchived] = useState(() => localStorage.getItem("topaz.showArchived") === "true");
  function setArchived(show: boolean) {
    localStorage.setItem("topaz.showArchived", String(show));
    setShowArchived(show);
  }
  const params = new URLSearchParams(search);
  const desktop = useDesktopAccounts();
  const accountId = params.get("accountId");
  const assetsTab = pathname === "/assets" || params.get("tab") === "assets";
  const { asOf } = period(month);
  const state = useLoad(month + "/" + asOf + "/" + version, () =>
    api<Bootstrap>("bootstrap?" + new URLSearchParams({ month, asOfDate: asOf })),
  );
  const data = state?.data;
  const page = pages.find((p) => p.path === path) ?? pages[0];
  const selected = data?.accounts.find((account) => account.id === accountId);
  const go = (url: string) => {
    history.pushState(null, "", url);
    setRoute(location.pathname + location.search);
    window.scrollTo(0, 0);
  };
  const done = (text: Notice) => {
    setMessage(text);
    setVersion((v) => v + 1);
  };
  const nav = (mobile: boolean) => (
    <nav aria-label={t(mobile ? "Mobile navigation" : "Main navigation")}>
      {pages
        .filter((p) => mobile || p.path !== "/entry")
        .map(({ path: href, Icon, name }) => (
          <a
            className={href === "/entry" ? "nav-add" : undefined}
            aria-label={href === "/entry" ? t("Add entry") : undefined}
            key={href}
            href={href}
            aria-current={page.path === href ? "page" : undefined}
            onClick={(e) => {
              if (!e.metaKey && !e.ctrlKey) {
                e.preventDefault();
                go(href);
              }
            }}
          >
            <span className="nav-item">
              <Icon size={19} />
              {href !== "/entry" && t(name)}
            </span>
          </a>
        ))}
    </nav>
  );
  return (
    <div className="shell">
      <aside>
        <a
          href="/"
          className="brand"
          onClick={(e) => {
            e.preventDefault();
            go("/");
          }}
        >
          <span>
            <Gem size={25} />
          </span>
          Topaz
        </a>
        <div className="sidebar-rule" />
        {nav(false)}
        <button
          className="primary sidebar-add"
          aria-current={path === "/entry" ? "page" : undefined}
          onClick={() => go("/entry")}
        >
          <Plus size={17} />
          {t("Add entry")}
        </button>
        <div className="currency-foot">
          <div className="currency-picker">
            <span>{activeCurrency.symbol}</span>
            <div className="currency-meta">
              <select
                aria-label={t("Display currency")}
                value={displayCurrency}
                onChange={(e) => setDisplayCurrency(e.target.value as DisplayCurrency)}
              >
                {DISPLAY_CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {t(c.name)}
                  </option>
                ))}
              </select>
              <small>
                {displayCurrency === "CNY"
                  ? t("Base currency · CNY")
                  : fxQuote?.currency === displayCurrency
                    ? `${t("Display · {value}", displayCurrency)} · 1=¥${
                        fxQuote.rate >= 0.1 ? fxQuote.rate.toFixed(2) : fxQuote.rate.toFixed(4)
                      }`
                    : fxError
                      ? t("FX unavailable")
                      : t("Loading FX…")}
              </small>
            </div>
          </div>
          <div className="lang-switch" role="group" aria-label={t("Language")}>
            <button type="button" aria-pressed={locale === "en"} onClick={() => setLocale("en")}>
              EN
            </button>
            <button type="button" aria-pressed={locale === "zh-CN"} onClick={() => setLocale("zh-CN")}>
              中文
            </button>
          </div>
        </div>
      </aside>
      <main>
        <header className="topbar">
          <div className="crumb">
            <PanelLeft size={16} />
            <span>{t("Workspace")}</span>
            <ChevronRight size={13} />
            <strong>{t(page.name)}</strong>
          </div>
          <span className="mobile-brand">
            <Gem size={19} />
            Topaz
          </span>
          {page.path !== "/entry" &&
            page.path !== "/settings" &&
            (!accountId || (desktop && path === "/accounts")) && (
              <MonthPicker month={month} setMonth={setMonth} label={t("Reporting month")} />
            )}
        </header>
        <div className={path === "/accounts" ? "content accounts-content" : "content"}>
          <div className="page-title">
            <h1>{path === "/accounts" && accountId && !desktop ? t("Account ledger") : t(page.name)}</h1>
          </div>
          {state?.error ? (
            <Alert>{state.error}</Alert>
          ) : !data ? (
            <p role="status">{t("Loading accounts…")}</p>
          ) : page.path === "/settings" ? (
            <Settings
              accounts={data.accounts}
              archived={archived}
              setArchived={setArchived}
              done={done}
              onLock={onLock}
            />
          ) : accountId !== null && !selected ? (
            <Alert>Account not found</Alert>
          ) : page.path === "/entry" && selected && !canAddEntry(selected) ? (
            <Alert>Account unavailable for new entries</Alert>
          ) : page.path === "/accounts" ? (
            <AccountsWorkspace
              data={data}
              selected={selected}
              desktop={desktop}
              month={month}
              asOf={asOf}
              requestedGroup={params.get("group")}
              assetsTab={assetsTab}
              archived={archived}
              setArchived={setArchived}
              go={go}
              done={done}
            />
          ) : page.path === "/entry" ? (
            <QuickEntry
              accounts={data.accounts}
              key={route}
              initialAccount={selected}
              initialTab={
                params.get("type") === "asset"
                  ? "ASSET_BUY"
                  : params.get("type") === "revalue" && selected?.subtype === "INVESTMENT"
                    ? "INVEST_REVALUE"
                    : selected?.subtype === "OPERATING_INCOME"
                      ? "INCOME"
                      : "EXPENSE"
              }
              done={(msg) => {
                done(msg);
                go(
                  selected
                    ? accountLedgerUrl(selected.id)
                    : params.get("type") === "asset"
                      ? "/accounts?tab=assets"
                      : "/",
                );
              }}
            />
          ) : page.path === "/stats" ? (
            <Statistics
              month={month}
              data={data}
              budget={budget}
              saveBudget={(amount) => {
                localStorage.setItem("topaz.monthlyBudgetMinor", String(amount));
                setBudget(amount);
                setMessage("Budget saved.");
              }}
            />
          ) : (
            <Transactions data={data} budget={budget} month={month} setMonth={setMonth} done={done} />
          )}
        </div>
      </main>
      <div className="mobile-nav">{nav(true)}</div>
      {message && (
        <div className="toast" role="status">
          <Check size={16} />
          {noticeText(message)}
          <button aria-label={t("Dismiss message")} onClick={() => setMessage(undefined)}>
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <I18nProvider>
    <App />
  </I18nProvider>,
);
