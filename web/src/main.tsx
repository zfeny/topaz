import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowLeft,
  BookOpen,
  Check,
  ChevronRight,
  FileSpreadsheet,
  LayoutDashboard,
  PanelLeft,
  Plus,
  Settings as SettingsIcon,
  Target,
  Wallet,
  X,
} from "lucide-react";
import {
  AccountsWorkspace,
  accountLedgerUrl,
  canAddEntry,
  useDesktopAccounts,
  type AccountsUiState,
} from "./accounts";
import { GoalsWorkspace } from "./goals";
import { Overview } from "./statistics";
import { FinancialReport } from "./report";
import { Settings } from "./settings";
import { api, period, today, useLoad, type Bootstrap } from "./data";
import { QuickEntry } from "./entry";
import { LedgerView } from "./ledger";
import {
  applyNavigation,
  currentNavId,
  initScrollRestoration,
  isInternalEntry,
  saveScrollPosition,
  usePendingScroll,
  type NavigateOptions,
  type PendingScroll,
} from "./nav";
import { Alert, MonthPicker } from "./ui";
import { DISPLAY_CURRENCIES, I18nProvider, useI18n, type DisplayCurrency, type Notice } from "./i18n";
import "./style.css";

initScrollRestoration();

const pages = [
  { path: "/", name: "Overview", Icon: LayoutDashboard, mobile: true },
  { path: "/accounts", name: "Accounts", Icon: Wallet, mobile: true },
  { path: "/entry", name: "Quick entry", Icon: Plus, mobile: true },
  { path: "/ledger", name: "Ledger", Icon: BookOpen, mobile: true },
  { path: "/report", name: "Report", Icon: FileSpreadsheet, mobile: true },
  { path: "/goals", name: "Goals", Icon: Target, mobile: false },
  { path: "/settings", name: "Settings", Icon: SettingsIcon, mobile: false },
] as const;

function normalizePath(pathname: string): string {
  if (pathname === "/stats") return "/";
  if (pathname === "/reports") return "/report";
  if (pathname === "/assets") return "/accounts";
  if (pathname === "/transactions") return "/ledger";
  return pathname;
}

function UnlockScreen({ onUnlocked }: { onUnlocked: () => void }) {
  const { t, locale, setLocale } = useI18n();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!token.trim()) {
      setError(t("Please enter your access token."));
      return;
    }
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
      <form className="panel unlock-card" onSubmit={submit} noValidate>
        <div className="unlock-brand">
          <img src="/topaz.svg" alt="" className="brand-mark" width={34} height={34} />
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
            onChange={(e) => {
              setToken(e.target.value);
              if (error) setError("");
            }}
            required
          />
          <small className="field-hint">
            {t("Set via TOPAZ_AUTH_TOKEN or read from <db>.auth-token.")}
          </small>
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
  if (authError)
    return (
      <div className="unlock-shell">
        <Alert>{authError}</Alert>
      </div>
    );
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

  const [route, setRoute] = useState(() => location.pathname + location.search);
  const [pendingScroll, setPendingScroll] = useState<PendingScroll>(null);
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const [version, setVersion] = useState(0);
  const [message, setMessage] = useState<Notice>();
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  // Persisted Accounts view UI state across mobile drilldown -> back.
  const [mobileCategory, setMobileCategory] = useState<AccountsUiState["mobileCategory"]>("ALL");
  const [hideZero, setHideZeroState] = useState<boolean>(
    () => localStorage.getItem("topaz.hideZero") === "true",
  );
  const [recentAccountIds, setRecentAccountIds] = useState<string[]>([]);
  const [activePockets, setActivePockets] = useState<Record<string, string>>({});

  const setHideZero = (v: boolean) => {
    localStorage.setItem("topaz.hideZero", String(v));
    setHideZeroState(v);
  };

  const accountsUiState: AccountsUiState = {
    mobileCategory,
    setMobileCategory,
    hideZero,
    setHideZero,
    recentAccountIds,
    addRecentAccountIds: (ids) => setRecentAccountIds((prev) => [...new Set([...prev, ...ids])]),
    activePockets,
    setActivePocket: (groupKey, pocketId) =>
      setActivePockets((prev) => ({ ...prev, [groupKey]: pocketId })),
  };

  useEffect(() => {
    const onPopState = () => {
      const id = currentNavId();
      setRoute(location.pathname + location.search);
      setPendingScroll({ kind: "restore", navId: id });
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // Hide mobile bottom navigation while a soft keyboard is visibly open.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const check = () => {
      const ratio = vv.height / window.innerHeight;
      const focused =
        document.activeElement instanceof HTMLInputElement ||
        document.activeElement instanceof HTMLTextAreaElement ||
        document.activeElement instanceof HTMLSelectElement;
      setKeyboardOpen(focused && ratio < 0.78);
    };
    vv.addEventListener("resize", check);
    document.addEventListener("focusin", check);
    document.addEventListener("focusout", check);
    return () => {
      vv.removeEventListener("resize", check);
      document.removeEventListener("focusin", check);
      document.removeEventListener("focusout", check);
    };
  }, []);

  useEffect(() => {
    if (!message) return;
    const id = setTimeout(() => setMessage(undefined), 4200);
    return () => clearTimeout(id);
  }, [message]);

  const [rawPathname, search] = route.split("?");
  const path = normalizePath(rawPathname);
  const [budget, setBudget] = useState(() => {
    const raw = localStorage.getItem("topaz.monthlyBudgetMinor");
    if (raw === null) return 0;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  });
  const [archived, setShowArchived] = useState(() => localStorage.getItem("topaz.showArchived") === "true");
  function setArchived(show: boolean) {
    localStorage.setItem("topaz.showArchived", String(show));
    setShowArchived(show);
  }

  const params = new URLSearchParams(search);
  const desktop = useDesktopAccounts();
  const accountId = params.get("accountId");
  const assetsTab = rawPathname === "/assets" || params.get("tab") === "assets";
  const { asOf } = period(month);

  const state = useLoad(
    month + "/" + asOf + "/" + version,
    () => api<Bootstrap>("bootstrap?" + new URLSearchParams({ month, asOfDate: asOf })),
    { keepPrevious: true },
  );
  const data = state.data;
  useEffect(() => {
    if (data?.settings && Number.isFinite(data.settings.monthlyBudgetMinor)) {
      setBudget(data.settings.monthlyBudgetMinor);
      localStorage.setItem("topaz.monthlyBudgetMinor", String(data.settings.monthlyBudgetMinor));
    }
  }, [data?.settings?.monthlyBudgetMinor]);

  const page = pages.find((p) => p.path === path) ?? pages[0];
  const selected = data?.accounts.find((account) => account.id === accountId);

  const go = useCallback((url: string, opts?: NavigateOptions) => {
    const { pending } = applyNavigation(url, opts);
    setRoute(location.pathname + location.search);
    if (pending) setPendingScroll(pending);
  }, []);

  const goBack = useCallback(
    (fallbackUrl: string) => {
      saveScrollPosition(currentNavId(), window.scrollY);
      if (isInternalEntry()) {
        history.back();
      } else {
        go(fallbackUrl, { replace: true, scroll: "top" });
      }
    },
    [go],
  );

  const clearPendingScroll = useCallback(() => setPendingScroll(null), []);
  usePendingScroll(pendingScroll, Boolean(data), clearPendingScroll);

  const done = (text: Notice) => {
    setMessage(text);
    setVersion((v) => v + 1);
  };

  const showMonthPicker =
    page.path === "/" ||
    page.path === "/ledger" ||
    (page.path === "/accounts" && (assetsTab || (desktop && !selected)));

  const mobileDetailBack =
    !desktop && ((page.path === "/accounts" && Boolean(selected)) || page.path === "/settings" || page.path === "/goals");

  const nav = (mobile: boolean) => (
    <nav aria-label={t(mobile ? "Mobile navigation" : "Main navigation")}>
      {pages
        .filter((p) => (mobile ? p.mobile : p.path !== "/entry"))
        .map(({ path: href, Icon, name }) => (
          <a
            className={href === "/entry" ? "nav-add" : undefined}
            aria-label={href === "/entry" ? t("Add entry") : undefined}
            key={href}
            href={href}
            aria-current={page.path === href ? "page" : undefined}
            onClick={(e) => {
              if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                e.preventDefault();
                go(href, { scroll: "top" });
              }
            }}
          >
            <span className="nav-item">
              <Icon size={href === "/entry" ? 21 : 19} />
              {href !== "/entry" && <span>{t(name)}</span>}
            </span>
          </a>
        ))}
    </nav>
  );

  return (
    <div className="shell">
      <aside className="desktop-sidebar">
        <a
          href="/"
          className="brand"
          onClick={(e) => {
            e.preventDefault();
            go("/", { scroll: "top" });
          }}
        >
          <img src="/topaz.svg" alt="" className="brand-mark" width={36} height={36} />
          Topaz
        </a>
        <div className="sidebar-rule" />
        {nav(false)}
        <button
          type="button"
          className="primary sidebar-add"
          aria-current={path === "/entry" ? "page" : undefined}
          onClick={() => go("/entry", { scroll: "top" })}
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
                    {c.code} · {t(c.name)}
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
          <div className="mobile-topbar-left">
            {mobileDetailBack ? (
              <button
                type="button"
                className="mobile-back-btn"
                onClick={() => goBack(page.path === "/settings" || page.path === "/goals" ? "/" : "/accounts")}
                aria-label={t("Back")}
              >
                <ArrowLeft size={18} />
                <span>
                  {page.path === "/settings"
                    ? t("Settings")
                    : page.path === "/goals"
                      ? t("Goals")
                      : selected
                        ? selected.name
                        : t("Account ledger")}
                </span>
              </button>
            ) : (
              <span className="mobile-brand">
                <img src="/topaz.svg" alt="" className="mobile-brand-mark" width={28} height={28} />
                <span>{t(page.name)}</span>
              </span>
            )}
          </div>
          <div className="topbar-right">
            {showMonthPicker && (
              <MonthPicker month={month} setMonth={setMonth} label={t("Reporting month")} compact={!desktop} />
            )}
            {!desktop && page.path !== "/settings" && (
              <a
                href="/settings"
                className="icon-btn mobile-settings-btn"
                aria-label={t("Settings")}
                onClick={(e) => {
                  if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                    e.preventDefault();
                    go("/settings", { scroll: "top" });
                  }
                }}
              >
                <SettingsIcon size={17} />
              </a>
            )}
          </div>
        </header>

        <div className={path === "/accounts" ? "content accounts-content" : "content"}>
          <div className="page-title desktop-page-title">
            <h1>
              {path === "/accounts" && accountId && !desktop
                ? t("Account ledger")
                : page.path === "/report"
                  ? t("Financial report")
                  : page.path === "/goals"
                    ? t("Goals & retirement")
                    : t(page.name)}
            </h1>
            {state.stale && <span className="sub">{t("Updating…")}</span>}
          </div>
          {state.error ? (
            <Alert>{state.error}</Alert>
          ) : !data ? (
            <p role="status">{t("Loading accounts…")}</p>
          ) : page.path === "/settings" ? (
            <Settings
              accounts={data.accounts}
              settings={data.settings}
              archived={archived}
              setArchived={setArchived}
              done={done}
              onLock={onLock}
            />
          ) : accountId !== null && !selected ? (
            <div className="panel empty">
              <Alert>{t("Account not found")}</Alert>
              <button
                type="button"
                className="secondary"
                onClick={() => go("/accounts", { replace: true, scroll: "top" })}
              >
                {t("Back to accounts")}
              </button>
            </div>
          ) : page.path === "/entry" && selected && !canAddEntry(selected) ? (
            <Alert>Account unavailable for new entries</Alert>
          ) : page.path === "/accounts" ? (
            <AccountsWorkspace
              version={version}
              data={data}
              selected={selected}
              desktop={desktop}
              month={month}
              setMonth={setMonth}
              asOf={asOf}
              requestedGroup={params.get("group")}
              assetsTab={assetsTab}
              archived={archived}
              setArchived={setArchived}
              uiState={accountsUiState}
              go={go}
              goBack={goBack}
              done={done}
            />
          ) : page.path === "/entry" ? (
            <QuickEntry
              accounts={data.accounts}
              settings={data.settings}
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
              done={(msg, meta) => {
                done(msg);
                if (meta?.entryDate && /^\d{4}-\d{2}/.test(meta.entryDate)) {
                  setMonth(meta.entryDate.slice(0, 7));
                }
                if (meta?.keepOpen) return;
                const dest =
                  meta?.action === "ASSET_BUY"
                    ? "/accounts?tab=assets"
                    : meta?.action === "INVEST_REVALUE" && meta.primaryId
                      ? accountLedgerUrl(meta.primaryId)
                      : selected && (!meta?.primaryId || meta.primaryId === selected.id)
                        ? accountLedgerUrl(selected.id)
                        : meta?.primaryId && selected
                          ? accountLedgerUrl(meta.primaryId)
                          : "/ledger";
                go(dest, { replace: true, scroll: "top" });
              }}
            />
          ) : page.path === "/goals" ? (
            <GoalsWorkspace
              accounts={data.accounts}
              assets={data.assets}
              settings={data.settings}
              asOf={asOf}
              version={version}
              createForAssetId={params.get("createForAsset")}
              go={go}
              done={done}
            />
          ) : page.path === "/report" ? (
            <FinancialReport
              initialFrom={params.get("from")}
              initialTo={params.get("to")}
              version={version}
              go={go}
              onJumpMonth={(ym) => {
                setMonth(ym);
                go("/", { scroll: "top" });
              }}
              done={done}
            />
          ) : page.path === "/ledger" ? (
            <LedgerView
              data={data}
              stale={state.stale}
              budget={budget}
              month={month}
              setMonth={setMonth}
              done={done}
            />
          ) : (
            <Overview
              data={data}
              stale={state.stale}
              version={version}
              month={month}
              asOf={asOf}
              budget={budget}
              saveBudget={async (amount) => {
                await api("settings", {
                  method: "PATCH",
                  body: { monthlyBudgetMinor: amount },
                });
                localStorage.setItem("topaz.monthlyBudgetMinor", String(amount));
                setBudget(amount);
                done("Budget saved.");
              }}
              go={go}
              done={done}
            />
          )}
        </div>
      </main>
      <div className={keyboardOpen ? "mobile-nav is-hidden" : "mobile-nav"}>{nav(true)}</div>
      {message && (
        <div className="toast" role="status">
          <Check size={16} />
          <span>{noticeText(message)}</span>
          <button type="button" aria-label={t("Dismiss message")} onClick={() => setMessage(undefined)}>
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
