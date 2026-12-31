import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowLeft,
  BookOpen,
  Check,
  ChevronRight,
  Cloud,
  Database,
  ExternalLink,
  FileSpreadsheet,
  LayoutDashboard,
  PanelLeft,
  Plus,
  RefreshCw,
  Repeat,
  RotateCcw,
  Server,
  Settings as SettingsIcon,
  Sparkles,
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
import { parseSettingsSection, Settings, settingsSectionTitle } from "./settings";
import { SubscriptionsWorkspace } from "./subscriptions";
import { api, period, today, useLoad, type Bootstrap } from "./data";
import { QuickEntry } from "./entry";
import { LedgerView } from "./ledger";
import {
  applyNavigation,
  currentNavId,
  currentRoute,
  initScrollRestoration,
  isInternalEntry,
  saveScrollPosition,
  USE_HASH_ROUTING,
  usePendingScroll,
  type NavigateOptions,
  type PendingScroll,
} from "./nav";
import {
  BUILD_MODE,
  getSyncStatus,
  loadMobileProfile,
  notifyNativeAppReady,
  readCachedBootstrap,
  resetDemoRuntime,
  saveMobileProfile,
  subscribeSyncedData,
  subscribeSyncStatus,
  syncLocalTopazServer,
  testLocalTopazServer,
  triggerActiveSync,
  triggerAutoSyncOnResume,
  warmupRuntime,
  writeCachedBootstrap,
  type MobileProfile,
  type SavedTopazServerConfig,
  type SyncUiSnapshot,
} from "./runtime";
import { Alert, dismissTopBackLayer, Modal, MonthPicker, Select } from "./ui";
import { currencySymbol, DISPLAY_CURRENCIES, I18nProvider, useI18n, type Notice } from "./i18n";
import "./style.css";

const BRAND_ICON = `${import.meta.env.BASE_URL}topaz.svg`;

initScrollRestoration();
warmupRuntime();

const pages = [
  { path: "/", name: "Overview", Icon: LayoutDashboard, mobile: true },
  { path: "/accounts", name: "Accounts", Icon: Wallet, mobile: true },
  { path: "/entry", name: "Quick entry", Icon: Plus, mobile: true },
  { path: "/ledger", name: "Ledger", Icon: BookOpen, mobile: true },
  { path: "/report", name: "Report", Icon: FileSpreadsheet, mobile: true },
  { path: "/subscriptions", name: "Subscriptions", Icon: Repeat, mobile: false },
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
          <img src={BRAND_ICON} alt="" className="brand-mark" width={34} height={34} />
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

function MobileOnboarding({
  initialProfile,
  onReady,
}: {
  initialProfile: MobileProfile;
  onReady: (profile: MobileProfile) => void;
}) {
  const { t, locale, setLocale } = useI18n();
  const [serverUrl, setServerUrl] = useState(initialProfile.topazServer?.url ?? "");
  const [token, setToken] = useState(initialProfile.topazServer?.token ?? "");
  const [cfClientId, setCfClientId] = useState(initialProfile.topazServer?.cfAccessClientId ?? "");
  const [cfClientSecret, setCfClientSecret] = useState(initialProfile.topazServer?.cfAccessClientSecret ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function chooseLocal() {
    const next: MobileProfile = { ...initialProfile, setup: "ready", syncTarget: "none" };
    saveMobileProfile(next);
    onReady(next);
  }

  async function connectServer(e: React.FormEvent) {
    e.preventDefault();
    if (!serverUrl.trim()) {
      setError(t("Server URL"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const cfg: SavedTopazServerConfig = {
        url: serverUrl.trim().replace(/\/+$/, ""),
        token: token.trim(),
        cfAccessClientId: cfClientId.trim() || undefined,
        cfAccessClientSecret: cfClientSecret.trim() || undefined,
      };
      await testLocalTopazServer(cfg);
      const syncRes = await syncLocalTopazServer(cfg, "auto", { allowSafeAutoMerge: true });
      if (syncRes.action === "conflict") {
        saveMobileProfile({
          ...loadMobileProfile(),
          setup: "ready",
          syncTarget: "topaz",
          topazServer: cfg,
        });
        history.replaceState(history.state, "", "/settings?section=sync");
      }
      onReady(loadMobileProfile());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="unlock-shell mobile-onboarding-shell">
      <div className="mobile-onboarding-wrap">
        <div className="mobile-onboarding-head">
          <div className="unlock-brand">
            <img src={BRAND_ICON} alt="" className="brand-mark" width={36} height={36} />
            <strong>Topaz</strong>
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
        <h1>{t("Choose how to run Topaz")}</h1>
        <p className="sub">
          {t(
            "Your financial data always stays under your control. You can switch modes or export your SQLite ledger anytime.",
          )}
        </p>

        <div className="mobile-mode-grid">
          <section className="panel mobile-mode-card">
            <div className="mobile-mode-icon">
              <Database size={20} />
            </div>
            <h2>{t("Local Offline Ledger")}</h2>
            <span className="mobile-mode-badge">{t("Recommended for standalone mobile use")}</span>
            <p className="sub">
              {t(
                "Stores a real SQLite database privately on this device. Works 100% offline; add Topaz Server or encrypted WebDAV sync anytime in Settings.",
              )}
            </p>
            <button type="button" className="primary" onClick={chooseLocal}>
              {t("Start Local Ledger")}
            </button>
          </section>

          <form className="panel mobile-mode-card entry-form" onSubmit={connectServer} noValidate>
            <div className="mobile-mode-icon">
              <Server size={20} />
            </div>
            <h2>{t("Connect to Self-Hosted Server")}</h2>
            <span className="mobile-mode-badge is-muted">{t("Direct sync with your Docker / Bun instance")}</span>
            <label>
              {t("Server URL")}
              <input
                type="url"
                placeholder="https://topaz.example.com"
                value={serverUrl}
                onChange={(e) => {
                  setServerUrl(e.target.value);
                  if (error) setError("");
                }}
                required
              />
            </label>
            <label>
              {t("Access token")}
              <input
                type="password"
                autoComplete="current-password"
                value={token}
                onChange={(e) => {
                  setToken(e.target.value);
                  if (error) setError("");
                }}
              />
            </label>
            <details className="sync-advanced-details">
              <summary>{t("Cloudflare Zero Trust / Access headers (optional)")}</summary>
              <div className="entry-form sync-advanced-body">
                <label>
                  CF-Access-Client-Id
                  <input
                    type="text"
                    autoComplete="off"
                    value={cfClientId}
                    onChange={(e) => setCfClientId(e.target.value)}
                  />
                </label>
                <label>
                  CF-Access-Client-Secret
                  <input
                    type="password"
                    autoComplete="off"
                    value={cfClientSecret}
                    onChange={(e) => setCfClientSecret(e.target.value)}
                  />
                </label>
              </div>
            </details>
            {error && <Alert>{error}</Alert>}
            <button type="submit" className="secondary" disabled={busy}>
              {busy ? t("Syncing…") : t("Connect & Sync")}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

function App() {
  const [mobileProfile, setMobileProfile] = useState<MobileProfile>(() => loadMobileProfile());
  const mobileNeedsSetup = BUILD_MODE === "mobile" && mobileProfile.setup !== "ready";
  const isInstantLocal = !mobileNeedsSetup && (BUILD_MODE === "demo" || BUILD_MODE === "mobile");

  const [auth, setAuth] = useState<{ authEnabled: boolean; authenticated: boolean } | undefined>(() =>
    isInstantLocal ? { authEnabled: false, authenticated: true } : undefined,
  );
  const [authError, setAuthError] = useState("");

  useEffect(() => {
    if (mobileNeedsSetup) {
      notifyNativeAppReady();
      return;
    }
    setAuthError("");
    if (isInstantLocal) {
      warmupRuntime();
      setAuth({ authEnabled: false, authenticated: true });
      return;
    }
    setAuth(undefined);
    api<{ authEnabled: boolean; authenticated: boolean }>("auth/status")
      .then((res) => {
        setAuth(res);
        if (res.authEnabled && !res.authenticated) notifyNativeAppReady();
      })
      .catch((err) => {
        setAuthError(err instanceof Error ? err.message : "Failed to load auth status");
        notifyNativeAppReady();
      });
  }, [mobileNeedsSetup, isInstantLocal]);

  if (mobileNeedsSetup) {
    return <MobileOnboarding initialProfile={mobileProfile} onReady={setMobileProfile} />;
  }

  if (authError)
    return (
      <div className="unlock-shell">
        <div className="panel unlock-card">
          <Alert>{authError}</Alert>
        </div>
      </div>
    );
  if (!auth) return null;
  if (auth.authEnabled && !auth.authenticated) {
    return <UnlockScreen onUnlocked={() => setAuth({ authEnabled: true, authenticated: true })} />;
  }
  return (
    <LedgerApp
      onLock={
        auth.authEnabled && BUILD_MODE === "server"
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
  const {
    t,
    locale,
    setLocale,
    baseCurrency,
    baseSymbol,
    setBaseCurrency,
    displayCurrency,
    setDisplayCurrency,
    fxQuote,
    fxError,
    noticeText,
  } = useI18n();
  const displayOptions = DISPLAY_CURRENCIES.some((c) => c.code === baseCurrency)
    ? DISPLAY_CURRENCIES
    : [{ code: baseCurrency, symbol: baseSymbol, name: baseCurrency }, ...DISPLAY_CURRENCIES];
  const activeCurrency = displayOptions.find((c) => c.code === displayCurrency) ?? displayOptions[0];

  const [route, setRoute] = useState(() => currentRoute());
  const [pendingScroll, setPendingScroll] = useState<PendingScroll>(null);
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const [version, setVersion] = useState(0);
  const [demoResetting, setDemoResetting] = useState(false);
  const [demoMenuOpen, setDemoMenuOpen] = useState(false);
  const [message, setMessage] = useState<Notice>();
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncUiSnapshot>(() => getSyncStatus());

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
      setRoute(currentRoute());
      setPendingScroll({ kind: "restore", navId: id });
    };
    window.addEventListener("popstate", onPopState);
    if (USE_HASH_ROUTING) window.addEventListener("hashchange", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
      if (USE_HASH_ROUTING) window.removeEventListener("hashchange", onPopState);
    };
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
  const settingsSection = path === "/settings" ? parseSettingsSection(params.get("section")) : null;
  const assetsTab = rawPathname === "/assets" || params.get("tab") === "assets";
  const { asOf } = period(month);

  const [initialBootstrap] = useState<Bootstrap | undefined>(() => readCachedBootstrap<Bootstrap>(month));
  const [sqliteHydrated, setSqliteHydrated] = useState(false);

  const state = useLoad(
    month + "/" + asOf + "/" + version,
    async () => {
      const fresh = await api<Bootstrap>("bootstrap?" + new URLSearchParams({ month, asOfDate: asOf }));
      if (BUILD_MODE === "mobile") {
        if (month === today().slice(0, 7)) {
          writeCachedBootstrap(month, fresh);
        }
        setSqliteHydrated(true);
      }
      return fresh;
    },
    { keepPrevious: true, initialData: initialBootstrap },
  );
  const data = state.data;
  useEffect(() => {
    if (data || state.error) {
      notifyNativeAppReady();
    }
  }, [Boolean(data), Boolean(state.error)]);

  // Mobile unified auto-sync: subscribe to status/data, pull on startup/resume/reconnect
  useEffect(() => {
    if (BUILD_MODE !== "mobile") return;
    setSyncStatus(getSyncStatus());
    const unsubStatus = subscribeSyncStatus(setSyncStatus);
    const unsubData = subscribeSyncedData(() => {
      setVersion((v) => v + 1);
      const [curRawPath, curSearch] = currentRoute().split("?");
      const isSyncSettings =
        normalizePath(curRawPath) === "/settings" && new URLSearchParams(curSearch).get("section") === "sync";
      if (!isSyncSettings) {
        setMessage("Synced remote updates.");
      }
    });
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        triggerAutoSyncOnResume(30_000);
      }
    };
    const onOnline = () => {
      triggerAutoSyncOnResume(0);
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    return () => {
      unsubStatus();
      unsubData();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  useEffect(() => {
    if (BUILD_MODE !== "mobile" || !sqliteHydrated) return;
    triggerAutoSyncOnResume(30_000);
  }, [sqliteHydrated]);
  useEffect(() => {
    if (data?.settings && Number.isFinite(data.settings.monthlyBudgetMinor)) {
      setBudget(data.settings.monthlyBudgetMinor);
      localStorage.setItem("topaz.monthlyBudgetMinor", String(data.settings.monthlyBudgetMinor));
    }
    if (data?.settings?.baseCurrency) {
      setBaseCurrency(data.settings.baseCurrency);
    }
  }, [data?.settings?.monthlyBudgetMinor, data?.settings?.baseCurrency]);

  const page = pages.find((p) => p.path === path) ?? pages[0];
  const selected = data?.accounts.find((account) => account.id === accountId);

  const go = useCallback((url: string, opts?: NavigateOptions) => {
    const { pending } = applyNavigation(url, opts);
    setRoute(currentRoute());
    if (pending) setPendingScroll(pending);
  }, []);

  useEffect(() => {
    const win = window as Window & { __topazBack?: () => "handled" | "exit" };
    win.__topazBack = () => {
      if (dismissTopBackLayer()) return "handled";
      const [curRawPath, curSearch] = currentRoute().split("?");
      const curPath = normalizePath(curRawPath);
      if (curPath === "/") return "exit";
      saveScrollPosition(currentNavId(), window.scrollY);
      if (isInternalEntry()) {
        history.back();
        return "handled";
      }
      const curParams = new URLSearchParams(curSearch);
      const fallback =
        curPath === "/accounts" && curParams.get("accountId")
          ? "/accounts"
          : curPath === "/settings" && curParams.get("section")
            ? "/settings"
            : "/";
      go(fallback, { replace: true, scroll: "top" });
      return "handled";
    };
    return () => {
      delete win.__topazBack;
    };
  }, [go]);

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
    !desktop &&
    ((page.path === "/accounts" && Boolean(selected)) ||
      page.path === "/settings" ||
      page.path === "/goals" ||
      page.path === "/subscriptions");

  const nav = (mobile: boolean) => (
    <nav aria-label={t(mobile ? "Mobile navigation" : "Main navigation")}>
      {pages
        .filter((p) => (mobile ? p.mobile : p.path !== "/entry"))
        .map(({ path: href, Icon, name }) => (
          <a
            className={href === "/entry" ? "nav-add" : undefined}
            aria-label={href === "/entry" ? t("Add entry") : undefined}
            key={href}
            href={USE_HASH_ROUTING ? `#${href}` : href}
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
          href={USE_HASH_ROUTING ? "#/" : "/"}
          className="brand"
          onClick={(e) => {
            e.preventDefault();
            go("/", { scroll: "top" });
          }}
        >
          <img src={BRAND_ICON} alt="" className="brand-mark" width={36} height={36} />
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
              <Select
                variant="subtle"
                ariaLabel={t("Display currency")}
                value={displayCurrency}
                onChange={(val) => setDisplayCurrency(val)}
                options={displayOptions.map((c) => ({
                  value: c.code,
                  label: `${c.code} · ${t(c.name)}`,
                }))}
              />
              <small>
                {displayCurrency === baseCurrency
                  ? t("Base currency · {value}", baseCurrency)
                  : fxQuote?.currency === displayCurrency
                    ? `${t("Display · {value}", displayCurrency)} · 1=${baseSymbol}${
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
          {BUILD_MODE === "demo" && (
            <button
              type="button"
              className="demo-pill-sidebar"
              onClick={() => setDemoMenuOpen(true)}
            >
              <Sparkles size={13} />
              <span>{t("Demo")} · {baseCurrency}</span>
            </button>
          )}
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
                onClick={() =>
                  goBack(
                    page.path === "/settings"
                      ? settingsSection
                        ? "/settings"
                        : "/"
                      : page.path === "/goals" || page.path === "/subscriptions"
                        ? "/"
                        : "/accounts",
                  )
                }
                aria-label={t("Back")}
              >
                <ArrowLeft size={18} />
                <span>
                  {page.path === "/settings"
                    ? settingsSection
                      ? t(settingsSectionTitle(settingsSection))
                      : t("Settings")
                    : page.path === "/goals"
                      ? t("Goals")
                      : page.path === "/subscriptions"
                        ? t("Subscriptions")
                        : selected
                        ? selected.name
                        : t("Account ledger")}
                </span>
              </button>
            ) : (
              <span className="mobile-brand">
                <img src={BRAND_ICON} alt="" className="mobile-brand-mark" width={28} height={28} />
                <span>{t(page.name)}</span>
              </span>
            )}
          </div>
          <div className="topbar-right">
            {BUILD_MODE === "demo" && !desktop && (
              <button
                type="button"
                className="demo-pill-mobile"
                onClick={() => setDemoMenuOpen(true)}
                aria-label={t("Interactive Demo")}
              >
                <Sparkles size={12} />
                <span>{locale === "zh-CN" ? "演示" : "Demo"}</span>
              </button>
            )}
            {showMonthPicker && (
              <MonthPicker month={month} setMonth={setMonth} label={t("Reporting month")} compact={!desktop} />
            )}
            {BUILD_MODE === "mobile" && syncStatus.enabled && (
              <button
                type="button"
                className={
                  syncStatus.phase === "conflict"
                    ? "icon-btn mobile-sync-btn is-conflict"
                    : syncStatus.phase === "pending" || syncStatus.phase === "offline"
                      ? "icon-btn mobile-sync-btn is-pending"
                      : "icon-btn mobile-sync-btn"
                }
                aria-label={
                  syncStatus.phase === "syncing"
                    ? t("Syncing…")
                    : syncStatus.phase === "conflict"
                      ? t("Sync conflict needs attention.")
                      : t("Sync now")
                }
                disabled={syncStatus.phase === "syncing"}
                onClick={async () => {
                  if (syncStatus.phase === "conflict") {
                    go("/settings?section=sync", { scroll: "top" });
                    return;
                  }
                  try {
                    const res = await triggerActiveSync({ silent: false, allowSafeAutoMerge: true });
                    if (!res) return;
                    if (res.action === "conflict") {
                      setMessage("Sync conflict needs attention.");
                      go("/settings?section=sync", { scroll: "top" });
                    } else if (res.action === "noop") {
                      setMessage("Already up to date.");
                    } else {
                      setMessage("Sync complete.");
                    }
                  } catch {
                    setMessage("Sync failed.");
                  }
                }}
              >
                {syncStatus.phase === "syncing" ? (
                  <RefreshCw size={16} className="is-spinning" />
                ) : (
                  <Cloud size={17} />
                )}
                {(syncStatus.phase === "pending" ||
                  syncStatus.phase === "offline" ||
                  syncStatus.phase === "conflict") && <span className="mobile-sync-dot" aria-hidden="true" />}
              </button>
            )}
            {!desktop && page.path !== "/settings" && (
              <a
                href={USE_HASH_ROUTING ? "#/settings" : "/settings"}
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
            <div className="boot-skeleton" role="status" aria-busy="true">
              <span className="sr-only">{t("Loading accounts…")}</span>
              <div className="boot-skeleton-hero" />
              <div className="boot-skeleton-row">
                <div className="boot-skeleton-card" />
                <div className="boot-skeleton-card" />
              </div>
            </div>
          ) : page.path === "/settings" ? (
            <Settings
              accounts={data.accounts}
              settings={data.settings}
              archived={archived}
              setArchived={setArchived}
              section={settingsSection}
              desktop={desktop}
              go={go}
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
          ) : page.path === "/subscriptions" ? (
            <SubscriptionsWorkspace
              accounts={data.accounts}
              settings={data.settings}
              asOf={asOf}
              version={version}
              done={done}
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
      {BUILD_MODE === "demo" && demoMenuOpen && (
        <Modal title={t("Interactive Demo")} close={() => setDemoMenuOpen(false)}>
          <div className="demo-modal-body">
            <p className="sub">
              {t("Local SQLite in your browser · No data leaves your device")}
            </p>
            <div className="demo-modal-presets">
              <button
                type="button"
                className={baseCurrency === "CNY" ? "primary" : "secondary"}
                disabled={demoResetting}
                onClick={async () => {
                  if (baseCurrency === "CNY") return;
                  setDemoResetting(true);
                  try {
                    await resetDemoRuntime("CNY");
                    setBaseCurrency("CNY");
                    setDisplayCurrency("CNY");
                    setMonth(today().slice(0, 7));
                    setDemoMenuOpen(false);
                    done("Demo currency switched.");
                  } finally {
                    setDemoResetting(false);
                  }
                }}
              >
                {currencySymbol("CNY")} {t("CNY Household")}
              </button>
              <button
                type="button"
                className={baseCurrency === "USD" ? "primary" : "secondary"}
                disabled={demoResetting}
                onClick={async () => {
                  if (baseCurrency === "USD") return;
                  setDemoResetting(true);
                  try {
                    await resetDemoRuntime("USD");
                    setBaseCurrency("USD");
                    setDisplayCurrency("USD");
                    setMonth(today().slice(0, 7));
                    setDemoMenuOpen(false);
                    done("Demo currency switched.");
                  } finally {
                    setDemoResetting(false);
                  }
                }}
              >
                {currencySymbol("USD")} {t("USD Household")}
              </button>
            </div>
            <div className="demo-modal-actions">
              <button
                type="button"
                className="secondary"
                disabled={demoResetting}
                onClick={async () => {
                  setDemoResetting(true);
                  try {
                    await resetDemoRuntime(baseCurrency === "USD" ? "USD" : "CNY");
                    setMonth(today().slice(0, 7));
                    setDemoMenuOpen(false);
                    done("Demo data reset.");
                  } finally {
                    setDemoResetting(false);
                  }
                }}
              >
                <RotateCcw size={14} />
                {demoResetting ? t("Resetting…") : t("Reset Demo")}
              </button>
              <a
                href="https://github.com/zfeny/topaz"
                target="_blank"
                rel="noopener noreferrer"
                className="secondary demo-modal-link"
              >
                <span>{t("Self-Host")}</span>
                <ExternalLink size={14} />
              </a>
            </div>
          </div>
        </Modal>
      )}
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
