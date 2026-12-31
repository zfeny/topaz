import { useEffect, useRef, useState } from "react";
import {
  ChevronRight,
  Cloud,
  Database,
  Download,
  Info,
  RefreshCw,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Upload,
} from "lucide-react";
import {
  api,
  decimalAmount,
  entryTotalMinor,
  fraction,
  funds,
  today,
  useLoad,
  type Account,
  type Bootstrap,
  type UserSettings,
} from "./data";
import { DISPLAY_CURRENCIES, useI18n, type Locale, type Notice } from "./i18n";
import type { NavigateOptions } from "./nav";
import {
  BUILD_MODE,
  clearSyncConflict,
  exportLocalSqlite,
  getSyncStatus,
  getTargetSyncState,
  importLocalSqlite,
  isAutoSyncEnabled,
  isLocalRuntime,
  loadMobileProfile,
  saveMobileProfile,
  subscribeSyncStatus,
  syncLocalTopazServer,
  syncLocalWebDav,
  testLocalTopazServer,
  testLocalWebDav,
  topazTargetKey,
  webdavTargetKey,
  type SavedTopazServerConfig,
  type SavedWebDavConfig,
  type SyncTarget,
  type SyncUiSnapshot,
} from "./runtime";
import type { SyncStrategy } from "../../src/sync/protocol";
import { Alert, Form, Modal, Select } from "./ui";
import { CsvImportModal } from "./csv-import";

export type SettingsSection = "preferences" | "exchange" | "sync" | "system";

export function parseSettingsSection(raw: string | null): SettingsSection | null {
  if (raw === "preferences" || raw === "exchange" || raw === "system") return raw;
  if (raw === "sync" && BUILD_MODE === "mobile") return raw;
  return null;
}

export function settingsSectionTitle(section: SettingsSection): string {
  switch (section) {
    case "preferences":
      return "Preferences";
    case "exchange":
      return "Exchange rates & backup";
    case "sync":
      return "Sync";
    case "system":
      return "System information";
  }
}

async function serverVersion(): Promise<string> {
  const reply = await api<{ version?: string }>("health");
  if (!reply.version) throw new Error("Missing server version");
  return reply.version;
}

function downloadFile(filename: string, content: string | Uint8Array, mime: string) {
  const part: BlobPart =
    typeof content === "string"
      ? content
      : (content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength) as ArrayBuffer);
  const blob = new Blob([part], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function transactionsCsv(entries: Bootstrap["entries"], accounts: Account[] = [], baseCurrency = "CNY") {
  const esc = (value: string) => {
    const safe =
      /^[=+@\t\r]/.test(value) || (/^-/.test(value) && !/^-\d+(\.\d+)?$/.test(value))
        ? "'" + value
        : value;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const header = [
    "Date",
    "Type",
    "Description",
    `${baseCurrency} Amount`,
    "Foreign Currency",
    "Foreign Amount",
    "Status",
    "One-off",
    "Account",
    "Category",
  ];
  const lines = entries.map((entry) => {
    let baseTotal = entryTotalMinor(entry);
    if (entry.intentType === "INVEST_REVALUE" || entry.intentType === "ASSET_REVALUE") {
      const targetLine = entry.postings.find((p) => p.accountId !== "unrealized-pnl");
      if (targetLine) baseTotal = targetLine.baseAmount;
    } else if (entry.intentType === "OPENING") {
      const openEq = entry.postings.find((p) => p.accountId === "opening-equity");
      if (openEq) baseTotal = -openEq.baseAmount;
    }
    let foreignCurrency = entry.spentCurrency ?? "";
    let foreignAmt =
      entry.spentCurrency && entry.spentAmountMinor !== null
        ? (entry.spentAmountMinor / 10 ** fraction(entry.spentCurrency)).toFixed(fraction(entry.spentCurrency))
        : "";
    if (!foreignCurrency) {
      const fxLine = entry.postings.find((p) => p.origCurrency && p.origCurrency !== baseCurrency && p.origAmount !== 0);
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
      decimalAmount(baseTotal, baseCurrency),
      foreignCurrency,
      foreignAmt,
      entry.settlementStatus,
      entry.excludeFromBudget ? "Yes" : "",
      fundNames.join(" → "),
      catNames.join(", "),
    ]
      .map(esc)
      .join(",");
  });
  return "\uFEFF" + [header.join(","), ...lines].join("\n");
}

function fxProviderShortName(provider: UserSettings["fxProvider"]): string {
  switch (provider) {
    case "EXCHANGERATE_API":
      return "ExchangeRate-API";
    case "FRANKFURTER":
      return "Frankfurter";
    case "FAWAZ_CDN":
      return "Currency API CDN";
    case "CUSTOM":
      return "Custom URL";
    case "MANUAL":
      return "Manual";
  }
}

type Props = {
  accounts: Account[];
  settings?: UserSettings;
  archived: boolean;
  setArchived: (value: boolean) => void;
  section: SettingsSection | null;
  desktop: boolean;
  go: (url: string, opts?: NavigateOptions) => void;
  done: (notice: Notice) => void;
  onLock?: () => void;
};

export function Settings({
  accounts,
  settings,
  archived,
  setArchived,
  section,
  desktop,
  go,
  done,
  onLock,
}: Props) {
  const {
    t,
    accountName,
    locale,
    setLocale,
    baseCurrency,
    baseSymbol,
    setBaseCurrency,
    displayCurrency,
    setDisplayCurrency,
    fxQuote,
    fxError,
  } = useI18n();
  const displayOptions = DISPLAY_CURRENCIES.some((c) => c.code === baseCurrency)
    ? DISPLAY_CURRENCIES
    : [{ code: baseCurrency, symbol: baseSymbol, name: baseCurrency }, ...DISPLAY_CURRENCIES];
  const baseCurrencyOptions = [
    ...new Set([
      baseCurrency,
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
    ]),
  ];
  const [ledgerBaseCurrency, setLedgerBaseCurrency] = useState<string>(
    () => settings?.baseCurrency ?? baseCurrency,
  );
  const baseCurrencyLocked = Boolean(settings?.baseCurrencyLocked);
  const paymentAccounts = accounts.filter((a) => funds(a) && !a.isArchived);
  const [defaultAccountId, setDefaultAccountId] = useState(
    () =>
      settings?.defaultPaymentAccountId ||
      localStorage.getItem("topaz.defaultPaymentAccountId") ||
      paymentAccounts.find((a) => a.id === "cash")?.id ||
      paymentAccounts[0]?.id ||
      "",
  );
  const [defaultMethod, setDefaultMethod] = useState<"STRAIGHT_LINE" | "SYD">(
    () =>
      settings?.defaultDepreciationMethod ??
      (localStorage.getItem("topaz.defaultDepreciationMethod") === "SYD" ? "SYD" : "STRAIGHT_LINE"),
  );
  const [fxProvider, setFxProvider] = useState<UserSettings["fxProvider"]>(
    () => settings?.fxProvider ?? "EXCHANGERATE_API",
  );
  const [fxCustomUrl, setFxCustomUrl] = useState(() => settings?.fxCustomUrl ?? "");
  useEffect(() => {
    if (!settings) return;
    setDefaultAccountId(settings.defaultPaymentAccountId);
    setDefaultMethod(settings.defaultDepreciationMethod);
    setFxProvider(settings.fxProvider);
    setFxCustomUrl(settings.fxCustomUrl);
    if (settings.baseCurrency) setLedgerBaseCurrency(settings.baseCurrency);
  }, [
    settings?.defaultPaymentAccountId,
    settings?.defaultDepreciationMethod,
    settings?.fxProvider,
    settings?.fxCustomUrl,
    settings?.baseCurrency,
  ]);

  const [prefBusy, setPrefBusy] = useState(false);
  const [prefError, setPrefError] = useState("");
  const [fxSaveBusy, setFxSaveBusy] = useState(false);
  const [fxBusy, setFxBusy] = useState(false);
  const [fxLoadError, setFxLoadError] = useState("");
  const [fxRates, setFxRates] = useState<{ currency: string; rate: number }[]>([]);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState("");
  const [restoreCandidate, setRestoreCandidate] = useState<{
    filename: string;
    snapshot: Record<string, unknown>;
    accountsCount: number;
    entriesCount: number;
    assetsCount: number;
  } | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreError, setRestoreError] = useState("");
  const [csvImportOpen, setCsvImportOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const sqliteInputRef = useRef<HTMLInputElement>(null);
  const version = useLoad("version", serverVersion);

  const localRuntime = isLocalRuntime();
  const initialProfile = BUILD_MODE === "mobile" ? loadMobileProfile() : undefined;

  const [syncTarget, setSyncTarget] = useState<SyncTarget>(() => initialProfile?.syncTarget ?? "none");
  const [autoSync, setAutoSync] = useState<boolean>(() =>
    initialProfile ? isAutoSyncEnabled(initialProfile) : true,
  );
  const [topazUrl, setTopazUrl] = useState(() => initialProfile?.topazServer?.url ?? "");
  const [topazToken, setTopazToken] = useState(() => initialProfile?.topazServer?.token ?? "");
  const [cfClientId, setCfClientId] = useState(() => initialProfile?.topazServer?.cfAccessClientId ?? "");
  const [cfClientSecret, setCfClientSecret] = useState(() => initialProfile?.topazServer?.cfAccessClientSecret ?? "");

  const [davUrl, setDavUrl] = useState(() => initialProfile?.webdav?.url ?? "");
  const [davUser, setDavUser] = useState(() => initialProfile?.webdav?.username ?? "");
  const [davPass, setDavPass] = useState(() => initialProfile?.webdav?.password ?? "");
  const [davDir, setDavDir] = useState(() => initialProfile?.webdav?.directory ?? "topaz-sync");
  const [davKey, setDavKey] = useState(() => initialProfile?.webdav?.passphrase ?? "");

  const [syncStatus, setSyncStatus] = useState<SyncUiSnapshot>(() => getSyncStatus());
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncTesting, setSyncTesting] = useState(false);
  const [syncError, setSyncError] = useState("");
  const [syncSummary, setSyncSummary] = useState("");
  const [, setProfileTick] = useState(0);

  useEffect(() => {
    if (BUILD_MODE !== "mobile") return;
    setSyncStatus(getSyncStatus());
    return subscribeSyncStatus(setSyncStatus);
  }, []);

  const effectiveSyncBusy = syncBusy || syncStatus.phase === "syncing";
  const syncConflict = syncStatus.conflict;
  const displayedSyncError = syncError || (syncStatus.phase !== "syncing" ? syncStatus.lastError ?? "" : "");

  const liveProfile = BUILD_MODE === "mobile" ? loadMobileProfile() : undefined;
  const activeTargetLastSync = (() => {
    if (!liveProfile) return "";
    if (syncTarget === "topaz" && topazUrl.trim()) {
      return getTargetSyncState(liveProfile, topazTargetKey({ url: topazUrl })).lastSyncAt ?? syncStatus.lastSyncAt ?? "";
    }
    if (syncTarget === "webdav" && davUrl.trim()) {
      return (
        getTargetSyncState(liveProfile, webdavTargetKey({ url: davUrl, directory: davDir })).lastSyncAt ??
        syncStatus.lastSyncAt ??
        ""
      );
    }
    return "";
  })();

  function currentTopazConfig(): SavedTopazServerConfig {
    return {
      url: topazUrl.trim().replace(/\/+$/, ""),
      token: topazToken.trim(),
      cfAccessClientId: cfClientId.trim() || undefined,
      cfAccessClientSecret: cfClientSecret.trim() || undefined,
    };
  }

  function currentWebDavConfig(): SavedWebDavConfig {
    return {
      url: davUrl.trim().replace(/\/+$/, ""),
      username: davUser.trim(),
      password: davPass,
      directory: davDir.trim() || "topaz-sync",
      passphrase: davKey,
    };
  }

  function selectSyncTarget(next: SyncTarget) {
    setSyncTarget(next);
    setSyncError("");
    setSyncSummary("");
    clearSyncConflict();
    if (BUILD_MODE !== "mobile") return;
    const cur = loadMobileProfile();
    saveMobileProfile({
      ...cur,
      syncTarget: next,
    });
    setProfileTick((v) => v + 1);
  }

  function toggleAutoSync(checked: boolean) {
    setAutoSync(checked);
    if (BUILD_MODE !== "mobile") return;
    const cur = loadMobileProfile();
    saveMobileProfile({
      ...cur,
      autoSync: checked,
    });
    setProfileTick((v) => v + 1);
  }

  async function handleExportSqlite() {
    setExportBusy(true);
    setExportError("");
    try {
      const bytes = await exportLocalSqlite();
      downloadFile(`topaz-${today()}.sqlite`, bytes, "application/vnd.sqlite3");
    } catch (err) {
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setExportBusy(false);
    }
  }

  async function handleImportSqlite(file: File | undefined) {
    if (!file) return;
    setExportBusy(true);
    setExportError("");
    try {
      const buf = await file.arrayBuffer();
      await importLocalSqlite(new Uint8Array(buf));
      done("SQLite database imported.");
    } catch (err) {
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setExportBusy(false);
      if (sqliteInputRef.current) sqliteInputRef.current.value = "";
    }
  }

  async function handleTestSync() {
    setSyncTesting(true);
    setSyncError("");
    setSyncSummary("");
    try {
      if (syncTarget === "topaz") {
        const cfg = currentTopazConfig();
        if (!cfg.url) {
          setSyncError("Enter a Topaz server URL first.");
          return;
        }
        const info = await testLocalTopazServer(cfg);
        saveMobileProfile({ ...loadMobileProfile(), syncTarget: "topaz", topazServer: cfg });
        setProfileTick((v) => v + 1);
        if (info?.serverVersion) {
          setSyncSummary(t("Connected to Topaz v{value}.", info.serverVersion));
        }
        done("Topaz server connection verified.");
      } else if (syncTarget === "webdav") {
        const cfg = currentWebDavConfig();
        if (!cfg.url) {
          setSyncError("Enter a WebDAV URL first.");
          return;
        }
        await testLocalWebDav(cfg);
        saveMobileProfile({ ...loadMobileProfile(), syncTarget: "webdav", webdav: cfg });
        setProfileTick((v) => v + 1);
        done("WebDAV connection verified.");
      }
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncTesting(false);
    }
  }

  async function handleSync(strategy: SyncStrategy = "auto") {
    if (syncTarget === "none") return;
    setSyncBusy(true);
    setSyncError("");
    setSyncSummary("");
    try {
      let res;
      if (syncTarget === "topaz") {
        const cfg = currentTopazConfig();
        if (!cfg.url) {
          setSyncError("Enter a Topaz server URL first.");
          return;
        }
        saveMobileProfile({ ...loadMobileProfile(), syncTarget: "topaz", autoSync, topazServer: cfg });
        res = await syncLocalTopazServer(cfg, strategy, { allowSafeAutoMerge: strategy === "auto" });
      } else {
        const cfg = currentWebDavConfig();
        if (!cfg.url) {
          setSyncError("Enter a WebDAV URL first.");
          return;
        }
        if (!cfg.passphrase || cfg.passphrase.length < 4) {
          setSyncError("Encryption passphrase must be at least 4 characters.");
          return;
        }
        saveMobileProfile({ ...loadMobileProfile(), syncTarget: "webdav", autoSync, webdav: cfg });
        res = await syncLocalWebDav(cfg, strategy, { allowSafeAutoMerge: strategy === "auto" });
      }

      if (res.action === "conflict") {
        return;
      }
      setProfileTick((v) => v + 1);
      if (res.action === "noop") setSyncSummary(t("Already up to date (rev {value}).", res.revision));
      else if (res.action === "pushed") setSyncSummary(t("Pushed local changes (rev {value}).", res.revision));
      else if (res.action === "pulled") setSyncSummary(t("Pulled remote ledger (rev {value}).", res.revision));
      else if (res.action === "merged") setSyncSummary(t("Merged and pushed (rev {value}).", res.revision));
      done("Sync complete.");
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncBusy(false);
    }
  }

  async function saveFxProvider(e: React.FormEvent) {
    e.preventDefault();
    setFxSaveBusy(true);
    setFxLoadError("");
    try {
      await api("settings", {
        method: "PATCH",
        body: {
          fxProvider,
          fxCustomUrl: fxCustomUrl.trim(),
        },
      });
      setFxRates([]);
      done("FX feed updated.");
    } catch (err) {
      setFxLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setFxSaveBusy(false);
    }
  }

  async function refreshFx() {
    setFxBusy(true);
    setFxLoadError("");
    try {
      const dateStr = today();
      const targets = ["USD", "CNY", "EUR", "THB", "SGD", "JPY"]
        .filter((c) => c !== baseCurrency)
        .slice(0, 4);
      const first = await api<{ rate: number }>(`fx/rate?currency=${targets[0]}&date=${dateStr}&refresh=1`);
      const rest = await Promise.all(
        targets.slice(1).map(async (currency) => {
          const quote = await api<{ rate: number }>(`fx/rate?currency=${currency}&date=${dateStr}`);
          return { currency, rate: quote.rate };
        }),
      );
      setFxRates([{ currency: targets[0], rate: first.rate }, ...rest]);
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
        downloadFile(
          `topaz-transactions-${today()}.csv`,
          transactionsCsv(entries, accounts, baseCurrency),
          "text/csv;charset=utf-8",
        );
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

  async function onPickBackupFile(file: File | undefined) {
    if (!file) return;
    setExportError("");
    setRestoreError("");
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (
        !parsed ||
        !Array.isArray(parsed.accounts) ||
        !Array.isArray(parsed.entries) ||
        !Array.isArray(parsed.postings)
      ) {
        throw new Error("Invalid backup file format.");
      }
      setRestoreCandidate({
        filename: file.name,
        snapshot: parsed,
        accountsCount: parsed.accounts.length,
        entriesCount: parsed.entries.length,
        assetsCount: Array.isArray(parsed.assets) ? parsed.assets.length : 0,
      });
    } catch (err) {
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function confirmRestore() {
    if (!restoreCandidate) return;
    setRestoreBusy(true);
    setRestoreError("");
    try {
      await api("import", { confirm: true, snapshot: restoreCandidate.snapshot });
      setRestoreCandidate(null);
      done("Backup restored.");
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : String(err));
    } finally {
      setRestoreBusy(false);
    }
  }

  const runtimeLabel =
    BUILD_MODE === "demo"
      ? t("Local WASM SQLite (Demo)")
      : BUILD_MODE === "server"
        ? t("Self-Hosted Server")
        : syncTarget === "topaz"
          ? t("Local SQLite + Topaz Server Sync")
          : syncTarget === "webdav"
            ? t("Local SQLite + WebDAV Sync")
            : t("Local Offline SQLite");

  const syncSubtitle =
    syncTarget === "none"
      ? t("Local only")
      : `${syncTarget === "topaz" ? t("Topaz Server") : t("WebDAV")} · ${
          syncStatus.phase === "conflict"
            ? t("Conflict")
            : syncStatus.phase === "pending"
              ? t("Pending sync")
              : activeTargetLastSync
                ? new Date(activeTargetLastSync).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
                : t("Not synced yet")
        }`;

  const directoryItems: Array<{
    id: SettingsSection;
    title: string;
    subtitle: string;
    Icon: typeof SlidersHorizontal;
  }> = [
    {
      id: "preferences",
      title: t("Preferences"),
      subtitle: `${displayCurrency} · ${locale === "zh-CN" ? "简体中文" : "English"}`,
      Icon: SlidersHorizontal,
    },
    {
      id: "exchange",
      title: t("Exchange rates & backup"),
      subtitle: fxProviderShortName(fxProvider),
      Icon: RefreshCw,
    },
    ...(BUILD_MODE === "mobile"
      ? [
          {
            id: "sync" as const,
            title: t("Sync"),
            subtitle: syncSubtitle,
            Icon: Cloud,
          },
        ]
      : []),
    {
      id: "system",
      title: t("System information"),
      subtitle: `${version.data ? `v${version.data}` : "…"} · ${runtimeLabel}`,
      Icon: Info,
    },
  ];

  const activeSection: SettingsSection | null = desktop ? (section ?? "preferences") : section;

  function openSection(id: SettingsSection) {
    go(`/settings?section=${id}`, desktop ? { replace: true, scroll: "preserve" } : { scroll: "top" });
  }

  const renderSection = (current: SettingsSection) => {
    if (current === "preferences") {
      return (
        <section className="panel settings-card">
          <h2>{t("Preferences")}</h2>
          <Form
            className="entry-form"
            onSubmit={async (e) => {
              e.preventDefault();
              setPrefBusy(true);
              setPrefError("");
              try {
                await api("settings", {
                  method: "PATCH",
                  body: {
                    ...(defaultAccountId ? { defaultPaymentAccountId: defaultAccountId } : {}),
                    defaultDepreciationMethod: defaultMethod,
                    ...(!baseCurrencyLocked && ledgerBaseCurrency !== baseCurrency
                      ? { baseCurrency: ledgerBaseCurrency }
                      : {}),
                  },
                });
                if (!baseCurrencyLocked && ledgerBaseCurrency !== baseCurrency) {
                  setBaseCurrency(ledgerBaseCurrency);
                  setDisplayCurrency(ledgerBaseCurrency);
                }
                if (defaultAccountId) localStorage.setItem("topaz.defaultPaymentAccountId", defaultAccountId);
                localStorage.setItem("topaz.defaultDepreciationMethod", defaultMethod);
                done("Preferences saved.");
              } catch (err) {
                setPrefError(err instanceof Error ? err.message : String(err));
              } finally {
                setPrefBusy(false);
              }
            }}
          >
            <label>
              {t("Base currency")}
              {baseCurrencyLocked ? (
                <input type="text" value={`${baseCurrency} · ${t("Locked after first entry")}`} disabled readOnly />
              ) : (
                <Select
                  value={ledgerBaseCurrency}
                  onChange={setLedgerBaseCurrency}
                  ariaLabel={t("Base currency")}
                  options={baseCurrencyOptions.map((code) => ({
                    value: code,
                    label: code,
                  }))}
                />
              )}
              <small className="field-hint">
                {t("Base currency can only be changed before the first journal entry is posted.")}
              </small>
            </label>
            <label>
              {t("Display currency")}
              <Select
                value={displayCurrency}
                onChange={(val) => setDisplayCurrency(val)}
                ariaLabel={t("Display currency")}
                options={displayOptions.map((c) => ({
                  value: c.code,
                  label: `${c.code} · ${t(c.name)}`,
                }))}
              />
              <small className="field-hint">
                {displayCurrency === baseCurrency
                  ? t("Base currency · {value}", baseCurrency)
                  : fxQuote?.currency === displayCurrency
                    ? `${t("Display · {value}", displayCurrency)} · 1 = ${baseSymbol}${
                        fxQuote.rate >= 0.1 ? fxQuote.rate.toFixed(2) : fxQuote.rate.toFixed(4)
                      }`
                    : fxError
                      ? t("FX unavailable")
                      : t("Loading FX…")}
              </small>
            </label>
            <label>
              {t("Default payment account")}
              <Select
                value={defaultAccountId}
                onChange={setDefaultAccountId}
                ariaLabel={t("Default payment account")}
                options={paymentAccounts.map((a) => ({
                  value: a.id,
                  label: accountName(a),
                  meta: a.currency,
                }))}
              />
            </label>
            <label>
              {t("Default depreciation method")}
              <Select
                value={defaultMethod}
                onChange={(val) => setDefaultMethod(val as "STRAIGHT_LINE" | "SYD")}
                ariaLabel={t("Default depreciation method")}
                options={[
                  { value: "STRAIGHT_LINE", label: t("Evenly over time (Straight-line)") },
                  { value: "SYD", label: t("More in the early months (SYD)") },
                ]}
              />
            </label>
            <label>
              {t("Language")}
              <Select
                value={locale}
                onChange={(val) => setLocale(val as Locale)}
                ariaLabel={t("Language")}
                options={[
                  { value: "en", label: "English" },
                  { value: "zh-CN", label: "简体中文" },
                ]}
              />
            </label>
            <label className="toggle-row">
              <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
              <span>{t("Show archived")}</span>
            </label>
            {prefError && <Alert>{prefError}</Alert>}
            <button className="primary full-mobile-btn" disabled={prefBusy}>
              {t(prefBusy ? "Saving…" : "Save preferences")}
            </button>
          </Form>
        </section>
      );
    }

    if (current === "exchange") {
      return (
        <section className="panel settings-card">
          <h2>{t("Exchange rates & backup")}</h2>
          <Form className="entry-form fx-provider-form" onSubmit={saveFxProvider}>
            <label>
              {t("Online FX rate source")}
              <Select
                value={fxProvider}
                onChange={(val) => setFxProvider(val as UserSettings["fxProvider"])}
                ariaLabel={t("Online FX rate source")}
                options={[
                  { value: "EXCHANGERATE_API", label: t("ExchangeRate-API (Default · 160+ currencies)") },
                  { value: "FRANKFURTER", label: t("Frankfurter (ECB official · live & historical)") },
                  { value: "FAWAZ_CDN", label: t("Currency API · jsDelivr CDN (200+ currencies)") },
                  { value: "CUSTOM", label: t("Custom public/self-hosted URL") },
                  { value: "MANUAL", label: t("Manual / Offline only (no network)") },
                ]}
              />
            </label>
            {fxProvider === "CUSTOM" && (
              <label>
                {t("Custom FX feed URL")}
                <input
                  type="url"
                  placeholder={`https://example.com/latest/${baseCurrency}`}
                  value={fxCustomUrl}
                  onChange={(e) => setFxCustomUrl(e.target.value)}
                  required
                />
                <small className="field-hint">
                  {t("Supports ExchangeRate-API, Frankfurter, or Currency-API JSON. Optional {date} placeholder.")}
                </small>
              </label>
            )}
            <div className="fx-provider-actions">
              <button type="submit" className="secondary" disabled={fxSaveBusy}>
                {t(fxSaveBusy ? "Saving…" : "Save FX source")}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={fxBusy || fxProvider === "MANUAL"}
                onClick={refreshFx}
              >
                <RefreshCw size={14} />
                {fxBusy ? t("Refreshing…") : t("Check rates")}
              </button>
            </div>
          </Form>
          {fxLoadError && <Alert>{fxLoadError}</Alert>}
          {fxRates.length > 0 && (
            <dl className="fx-preview">
              {fxRates.map((item) => (
                <div key={item.currency}>
                  <dt>1 {item.currency}</dt>
                  <dd>
                    {baseSymbol}
                    {item.rate.toFixed(4)}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {exportError && <Alert>{exportError}</Alert>}
          <div className="settings-actions">
            <button type="button" className="secondary" disabled={exportBusy} onClick={() => setCsvImportOpen(true)}>
              <Upload size={14} />
              {t("Import Statement CSV")}
            </button>
            <button type="button" className="secondary" disabled={exportBusy} onClick={() => exportData("csv")}>
              <Download size={14} />
              {t("Export Transactions CSV")}
            </button>
            <button type="button" className="secondary" disabled={exportBusy} onClick={() => exportData("json")}>
              <Download size={14} />
              {t("Export JSON Backup")}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              className="sr-only"
              onChange={(e) => void onPickBackupFile(e.target.files?.[0])}
            />
            <button
              type="button"
              className="secondary"
              disabled={exportBusy || restoreBusy}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={14} />
              {t("Restore JSON Backup")}
            </button>
            {localRuntime && (
              <button type="button" className="secondary" disabled={exportBusy} onClick={handleExportSqlite}>
                <Database size={14} />
                {t("Export SQLite (.sqlite)")}
              </button>
            )}
            {BUILD_MODE === "mobile" && localRuntime && (
              <>
                <input
                  ref={sqliteInputRef}
                  type="file"
                  accept=".sqlite,.db,application/vnd.sqlite3,application/x-sqlite3"
                  className="sr-only"
                  onChange={(e) => void handleImportSqlite(e.target.files?.[0])}
                />
                <button
                  type="button"
                  className="secondary"
                  disabled={exportBusy || restoreBusy}
                  onClick={() => sqliteInputRef.current?.click()}
                >
                  <Upload size={14} />
                  {t("Import SQLite (.sqlite)")}
                </button>
              </>
            )}
          </div>
          {csvImportOpen && (
            <CsvImportModal
              accounts={accounts}
              close={() => setCsvImportOpen(false)}
              done={(msg) => {
                setCsvImportOpen(false);
                done(msg);
              }}
            />
          )}
          {restoreCandidate && (
            <Modal
              title={t("Restore JSON Backup")}
              close={() => !restoreBusy && setRestoreCandidate(null)}
              preventBackdropClose={restoreBusy}
            >
              <div className="entry-form">
                <p className="sub">
                  {t(
                    "Restoring replaces all current accounts, journal entries, and fixed assets with the selected backup.",
                  )}
                </p>
                <dl>
                  <div>
                    <dt>{t("Backup file")}</dt>
                    <dd>{restoreCandidate.filename}</dd>
                  </div>
                  <div>
                    <dt>{t("Accounts")}</dt>
                    <dd>{restoreCandidate.accountsCount}</dd>
                  </div>
                  <div>
                    <dt>{t("Journal entries")}</dt>
                    <dd>{restoreCandidate.entriesCount}</dd>
                  </div>
                  <div>
                    <dt>{t("Fixed assets")}</dt>
                    <dd>{restoreCandidate.assetsCount}</dd>
                  </div>
                </dl>
                {restoreError && <Alert>{restoreError}</Alert>}
                <div className="form-actions">
                  <button
                    type="button"
                    className="secondary"
                    disabled={restoreBusy}
                    onClick={() => setRestoreCandidate(null)}
                  >
                    {t("Cancel")}
                  </button>
                  <button
                    type="button"
                    className="danger-btn is-confirm"
                    disabled={restoreBusy}
                    onClick={confirmRestore}
                  >
                    {t(restoreBusy ? "Restoring…" : "Confirm restore")}
                  </button>
                </div>
              </div>
            </Modal>
          )}
        </section>
      );
    }

    if (current === "sync" && BUILD_MODE === "mobile") {
      return (
        <section className="panel settings-card">
          <h2 className="sync-card-title">
            <Cloud size={17} />
            {t("Data sync")}
          </h2>

          <div className="sync-target-tabs" role="tablist" aria-label={t("Sync target")}>
            <button
              type="button"
              role="tab"
              aria-selected={syncTarget === "none"}
              className={syncTarget === "none" ? "sync-target-tab is-active" : "sync-target-tab"}
              onClick={() => selectSyncTarget("none")}
            >
              <Database size={14} />
              <span>{t("Local only")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={syncTarget === "topaz"}
              className={syncTarget === "topaz" ? "sync-target-tab is-active" : "sync-target-tab"}
              onClick={() => selectSyncTarget("topaz")}
            >
              <Server size={14} />
              <span>{t("Topaz Server")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={syncTarget === "webdav"}
              className={syncTarget === "webdav" ? "sync-target-tab is-active" : "sync-target-tab"}
              onClick={() => selectSyncTarget("webdav")}
            >
              <Cloud size={14} />
              <span>{t("WebDAV")}</span>
            </button>
          </div>

          {syncTarget === "none" && (
            <div className="sync-local-box">
              <strong>{t("Local-only offline mode")}</strong>
              <p className="sub">
                {t(
                  "Your ledger stays privately in SQLite on this device with zero network traffic. Switch to Topaz Server or WebDAV above anytime without losing local records.",
                )}
              </p>
            </div>
          )}

          {syncTarget !== "none" && (
            <div className="sync-auto-box">
              <label className="toggle-row sync-auto-toggle">
                <input
                  type="checkbox"
                  checked={autoSync}
                  onChange={(e) => toggleAutoSync(e.target.checked)}
                />
                <span>{t("Auto-sync on open & after changes")}</span>
              </label>
              <small className="field-hint">
                {t(
                  "Pulls updates when you open the app and pushes local changes automatically. Non-conflicting entries merge cleanly.",
                )}
              </small>
            </div>
          )}

          {syncTarget === "topaz" && (
            <>
              <p className="sub sync-card-note">
                <Server size={14} />
                <span>
                  {t(
                    "Syncs your local offline SQLite ledger bidirectionally with your Docker / Bun Topaz instance. Changes made via Web UI, CLI, or MCP merge safely.",
                  )}
                </span>
              </p>
              <Form
                className="entry-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSync("auto");
                }}
              >
                <label>
                  {t("Server URL")}
                  <input
                    type="url"
                    placeholder="https://topaz.example.com"
                    value={topazUrl}
                    onChange={(e) => setTopazUrl(e.target.value)}
                  />
                </label>
                <label>
                  {t("Access token")}
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={topazToken}
                    onChange={(e) => setTopazToken(e.target.value)}
                  />
                </label>
                <details className="sync-advanced-details" open={Boolean(cfClientId || cfClientSecret)}>
                  <summary>{t("Cloudflare Zero Trust / Access headers (optional)")}</summary>
                  <div className="entry-form sync-advanced-body">
                    <small className="field-hint">
                      {t("Only needed when your Topaz server is behind Cloudflare Access without a bypass rule.")}
                    </small>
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
                {displayedSyncError && <Alert>{displayedSyncError}</Alert>}
                {syncSummary && <p className="sync-status-ok">{syncSummary}</p>}
                {activeTargetLastSync && (
                  <p className="sub">
                    {t("Last synced")}: {new Date(activeTargetLastSync).toLocaleString()}
                  </p>
                )}
                <div className="fx-provider-actions">
                  <button
                    type="button"
                    className="secondary"
                    disabled={syncTesting || effectiveSyncBusy}
                    onClick={() => void handleTestSync()}
                  >
                    {syncTesting ? t("Testing…") : t("Test connection")}
                  </button>
                  <button type="submit" className="primary" disabled={effectiveSyncBusy || syncTesting}>
                    <RefreshCw size={14} className={effectiveSyncBusy ? "is-spinning" : undefined} />
                    {effectiveSyncBusy ? t("Syncing…") : t("Sync now")}
                  </button>
                </div>
              </Form>
            </>
          )}

          {syncTarget === "webdav" && (
            <>
              <p className="sub sync-card-note">
                <ShieldCheck size={14} />
                <span>
                  {t(
                    "End-to-end encrypted on your device (AES-256-GCM) before upload. The WebDAV server only sees ciphertext.",
                  )}
                </span>
              </p>
              <Form
                className="entry-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSync("auto");
                }}
              >
                <label>
                  {t("WebDAV URL")}
                  <input
                    type="url"
                    placeholder="https://dav.example.com/dav"
                    value={davUrl}
                    onChange={(e) => setDavUrl(e.target.value)}
                  />
                </label>
                <div className="form-grid">
                  <label>
                    {t("Username")}
                    <input
                      type="text"
                      autoComplete="username"
                      value={davUser}
                      onChange={(e) => setDavUser(e.target.value)}
                    />
                  </label>
                  <label>
                    {t("Password")}
                    <input
                      type="password"
                      autoComplete="current-password"
                      value={davPass}
                      onChange={(e) => setDavPass(e.target.value)}
                    />
                  </label>
                </div>
                <div className="form-grid">
                  <label>
                    {t("Sync folder")}
                    <input type="text" value={davDir} onChange={(e) => setDavDir(e.target.value)} />
                  </label>
                  <label>
                    {t("Encryption passphrase")}
                    <input
                      type="password"
                      autoComplete="off"
                      value={davKey}
                      onChange={(e) => setDavKey(e.target.value)}
                    />
                  </label>
                </div>
                <small className="field-hint">
                  {t("Remember this passphrase — it never leaves your device and cannot be recovered if lost.")}
                </small>
                {displayedSyncError && <Alert>{displayedSyncError}</Alert>}
                {syncSummary && <p className="sync-status-ok">{syncSummary}</p>}
                {activeTargetLastSync && (
                  <p className="sub">
                    {t("Last synced")}: {new Date(activeTargetLastSync).toLocaleString()}
                  </p>
                )}
                <div className="fx-provider-actions">
                  <button
                    type="button"
                    className="secondary"
                    disabled={syncTesting || effectiveSyncBusy}
                    onClick={() => void handleTestSync()}
                  >
                    {syncTesting ? t("Testing…") : t("Test connection")}
                  </button>
                  <button type="submit" className="primary" disabled={effectiveSyncBusy || syncTesting}>
                    <RefreshCw size={14} className={effectiveSyncBusy ? "is-spinning" : undefined} />
                    {effectiveSyncBusy ? t("Syncing…") : t("Sync now")}
                  </button>
                </div>
              </Form>
            </>
          )}

          {syncConflict && (
            <div className="sync-conflict-box">
              <strong>{t("Sync conflict detected")}</strong>
              <p className="sub">
                {t("Both this device and remote storage changed since last sync. Choose how to resolve safely:")}
              </p>
              <dl>
                <div>
                  <dt>{t("Local-only entries")}</dt>
                  <dd>{syncConflict.localOnlyCount}</dd>
                </div>
                <div>
                  <dt>{t("Remote-only entries")}</dt>
                  <dd>{syncConflict.remoteOnlyCount}</dd>
                </div>
                <div>
                  <dt>{t("Edited on both sides")}</dt>
                  <dd>{syncConflict.modifiedCount}</dd>
                </div>
              </dl>
              {syncConflict.mergeError && <Alert>{syncConflict.mergeError}</Alert>}
              <div className="settings-actions">
                {syncConflict.canSafeMerge && (
                  <button
                    type="button"
                    className="primary"
                    disabled={effectiveSyncBusy}
                    onClick={() => void handleSync("merge")}
                  >
                    {t("Auto-merge new entries")}
                  </button>
                )}
                <button
                  type="button"
                  className="secondary"
                  disabled={effectiveSyncBusy}
                  onClick={() => void handleSync("keep-remote")}
                >
                  {t("Keep remote")}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={effectiveSyncBusy}
                  onClick={() => void handleSync("keep-local")}
                >
                  {t("Overwrite remote with local")}
                </button>
              </div>
            </div>
          )}
        </section>
      );
    }

    return (
      <section className="panel settings-card">
        <h2>{t("System information")}</h2>
        <dl>
          <div>
            <dt>{t("Base currency")}</dt>
            <dd>{baseCurrency}</dd>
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
          {BUILD_MODE === "server" ? (
            <div>
              <dt>{t("Local MCP endpoint")}</dt>
              <dd>
                <code>{window.location.origin}/mcp</code>
              </dd>
            </div>
          ) : (
            <div>
              <dt>{t("Runtime mode")}</dt>
              <dd>{runtimeLabel}</dd>
            </div>
          )}
          {BUILD_MODE === "mobile" && liveProfile?.deviceId && (
            <div>
              <dt>{t("Device ID")}</dt>
              <dd>
                <code>{liveProfile.deviceId}</code>
              </dd>
            </div>
          )}
          <div>
            <dt>{t("Server version")}</dt>
            <dd>{version.data ?? "…"}</dd>
          </div>
        </dl>
        {version.error && <Alert>{version.error}</Alert>}
        {(onLock || BUILD_MODE === "mobile") && (
          <div className="settings-actions">
            {onLock && (
              <button type="button" className="secondary" onClick={onLock}>
                {t("Lock ledger")}
              </button>
            )}
            {BUILD_MODE === "mobile" && (
              <button type="button" className="secondary" onClick={() => openSection("sync")}>
                <Cloud size={14} />
                {t("Configure sync")}
              </button>
            )}
          </div>
        )}
      </section>
    );
  };

  if (!desktop) {
    if (!activeSection) {
      return (
        <div className="settings-dir-wrap">
          <div className="panel settings-dir-list" role="list">
            {directoryItems.map(({ id, title, subtitle, Icon }) => (
              <button
                key={id}
                type="button"
                className="settings-dir-row"
                onClick={() => openSection(id)}
              >
                <span className="settings-dir-icon">
                  <Icon size={18} />
                </span>
                <span className="settings-dir-copy">
                  <strong>{title}</strong>
                  <small>{subtitle}</small>
                </span>
                <ChevronRight size={17} className="settings-dir-chevron" />
              </button>
            ))}
          </div>
        </div>
      );
    }
    return <div className="settings-detail-wrap">{renderSection(activeSection)}</div>;
  }

  return (
    <div className="settings-desktop-layout">
      <nav className="panel settings-desktop-nav" aria-label={t("Settings")}>
        {directoryItems.map(({ id, title, subtitle, Icon }) => (
          <button
            key={id}
            type="button"
            className={activeSection === id ? "settings-dir-row is-active" : "settings-dir-row"}
            aria-current={activeSection === id ? "page" : undefined}
            onClick={() => openSection(id)}
          >
            <span className="settings-dir-icon">
              <Icon size={17} />
            </span>
            <span className="settings-dir-copy">
              <strong>{title}</strong>
              <small>{subtitle}</small>
            </span>
            <ChevronRight size={15} className="settings-dir-chevron" />
          </button>
        ))}
      </nav>
      <div className="settings-desktop-pane">{renderSection(activeSection ?? "preferences")}</div>
    </div>
  );
}
