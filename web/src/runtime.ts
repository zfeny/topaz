import type { LocalSyncState, SyncConflictInfo, SyncResult, SyncStrategy } from "../../src/sync/protocol";
import type { HttpAdapter } from "../../src/sync/webdav";

export const BUILD_MODE: "server" | "demo" | "mobile" =
  typeof __TOPAZ_MODE__ !== "undefined" ? __TOPAZ_MODE__ : "server";

export type MobileSetupState = "unset" | "ready";
export type SyncTarget = "none" | "topaz" | "webdav";

export type SavedTopazServerConfig = {
  url: string;
  token: string;
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
};

export type SavedWebDavConfig = {
  url: string;
  username: string;
  password: string;
  directory: string;
  passphrase: string;
};

export type TargetSyncState = {
  lastSyncedRevision: number;
  lastSyncedSha256: string | null;
  lastSyncAt?: string;
};

export type MobileProfile = {
  setup: MobileSetupState;
  syncTarget: SyncTarget;
  autoSync?: boolean;
  deviceId: string;
  topazServer?: SavedTopazServerConfig;
  webdav?: SavedWebDavConfig;
  syncStates?: Record<string, TargetSyncState>;
};

export type SyncUiPhase = "idle" | "syncing" | "pending" | "offline" | "conflict";

export type SyncUiSnapshot = {
  enabled: boolean;
  target: SyncTarget;
  autoSync: boolean;
  phase: SyncUiPhase;
  lastSyncAt?: string;
  lastAction?: "noop" | "pushed" | "pulled" | "merged";
  lastRevision?: number;
  lastError?: string;
  conflict: SyncConflictInfo | null;
};

const PROFILE_KEY = "topaz.mobile.profile.v1";
const BOOTSTRAP_CACHE_KEY = "topaz.mobile.bootstrapCache.v1";

export function readCachedBootstrap<T>(month: string): T | undefined {
  if (BUILD_MODE !== "mobile") return undefined;
  try {
    const raw = localStorage.getItem(BOOTSTRAP_CACHE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as { month?: string; data?: T & { accounts?: unknown; balanceSheet?: unknown } };
    if (parsed.month === month && parsed.data && Array.isArray(parsed.data.accounts) && parsed.data.balanceSheet) {
      return parsed.data;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function writeCachedBootstrap(month: string, data: unknown): void {
  if (BUILD_MODE !== "mobile") return;
  try {
    localStorage.setItem(BOOTSTRAP_CACHE_KEY, JSON.stringify({ month, data }));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearCachedBootstrap(): void {
  if (BUILD_MODE !== "mobile") return;
  try {
    localStorage.removeItem(BOOTSTRAP_CACHE_KEY);
  } catch {
    // Ignore
  }
}

function randomDeviceId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `dev-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `dev-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export function topazTargetKey(cfg: Pick<SavedTopazServerConfig, "url">): string {
  return `topaz:${normalizeUrl(cfg.url)}`;
}

export function webdavTargetKey(cfg: Pick<SavedWebDavConfig, "url" | "directory">): string {
  const dir = (cfg.directory || "topaz-sync").replace(/^\/+|\/+$/g, "");
  return `webdav:${normalizeUrl(cfg.url)}/${dir}`;
}

export function isAutoSyncEnabled(profile: MobileProfile): boolean {
  return profile.autoSync !== false;
}

export function hasConfiguredSyncTarget(profile: MobileProfile): boolean {
  if (BUILD_MODE !== "mobile" || profile.setup !== "ready") return false;
  if (profile.syncTarget === "topaz") {
    return Boolean(profile.topazServer?.url?.trim());
  }
  if (profile.syncTarget === "webdav") {
    return Boolean(profile.webdav?.url?.trim() && (profile.webdav?.passphrase?.length ?? 0) >= 4);
  }
  return false;
}

export function activeTargetLastSyncAt(profile: MobileProfile): string | undefined {
  if (profile.syncTarget === "topaz" && profile.topazServer?.url) {
    return getTargetSyncState(profile, topazTargetKey(profile.topazServer)).lastSyncAt;
  }
  if (profile.syncTarget === "webdav" && profile.webdav?.url) {
    return getTargetSyncState(profile, webdavTargetKey(profile.webdav)).lastSyncAt;
  }
  return undefined;
}

export function loadMobileProfile(): MobileProfile {
  const fallback: MobileProfile = {
    setup: "unset",
    syncTarget: "none",
    autoSync: true,
    deviceId: randomDeviceId(),
    syncStates: {},
  };
  if (BUILD_MODE !== "mobile") return fallback;
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<MobileProfile> & {
      mode?: "unset" | "local" | "remote";
      remoteUrl?: string;
      remoteToken?: string;
      syncState?: LocalSyncState;
      lastSyncAt?: string;
    };

    const deviceId = parsed.deviceId || parsed.syncState?.deviceId || randomDeviceId();

    // Migrate legacy v1 profiles (which had separate mode: "local" | "remote") into unified local-first + syncTarget
    if (!parsed.setup && parsed.mode) {
      const migratedStates: Record<string, TargetSyncState> = { ...(parsed.syncStates ?? {}) };
      if (parsed.webdav?.url && parsed.syncState) {
        migratedStates[webdavTargetKey(parsed.webdav)] = {
          lastSyncedRevision: parsed.syncState.lastSyncedRevision,
          lastSyncedSha256: parsed.syncState.lastSyncedSha256,
          lastSyncAt: parsed.lastSyncAt,
        };
      }
      if (parsed.mode === "remote" && parsed.remoteUrl) {
        const migrated: MobileProfile = {
          setup: "ready",
          syncTarget: "topaz",
          autoSync: true,
          deviceId,
          topazServer: {
            url: normalizeUrl(parsed.remoteUrl),
            token: parsed.remoteToken ?? "",
          },
          webdav: parsed.webdav,
          syncStates: migratedStates,
        };
        localStorage.setItem(PROFILE_KEY, JSON.stringify(migrated));
        return migrated;
      }
      const migrated: MobileProfile = {
        setup: parsed.mode === "local" ? "ready" : "unset",
        syncTarget: parsed.webdav?.url ? "webdav" : "none",
        autoSync: true,
        deviceId,
        webdav: parsed.webdav,
        syncStates: migratedStates,
      };
      if (parsed.mode === "local") {
        localStorage.setItem(PROFILE_KEY, JSON.stringify(migrated));
      }
      return migrated;
    }

    const syncTarget: SyncTarget =
      parsed.syncTarget === "topaz" || parsed.syncTarget === "webdav" || parsed.syncTarget === "none"
        ? parsed.syncTarget
        : "none";

    return {
      setup: parsed.setup === "ready" ? "ready" : "unset",
      syncTarget,
      autoSync: parsed.autoSync !== false,
      deviceId,
      topazServer: parsed.topazServer,
      webdav: parsed.webdav,
      syncStates: parsed.syncStates ?? {},
    };
  } catch {
    return fallback;
  }
}

export function saveMobileProfile(profile: MobileProfile) {
  if (BUILD_MODE !== "mobile") return;
  localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
  refreshSyncStatusFromProfile();
}

export function getTargetSyncState(profile: MobileProfile, targetKey: string): TargetSyncState {
  return (
    profile.syncStates?.[targetKey] ?? {
      lastSyncedRevision: 0,
      lastSyncedSha256: null,
    }
  );
}

export function isLocalRuntime(): boolean {
  if (BUILD_MODE === "demo") return true;
  if (BUILD_MODE === "mobile") return loadMobileProfile().setup === "ready";
  return false;
}

// ============================================================
// Unified Single-Flight Sync Coordinator (Topaz Server + WebDAV)
// ============================================================

type SyncStatusListener = (snap: SyncUiSnapshot) => void;
type SyncedDataListener = (action: "pulled" | "merged") => void;

const syncStatusListeners = new Set<SyncStatusListener>();
const syncedDataListeners = new Set<SyncedDataListener>();

let activeSyncPromise: Promise<SyncResult | null> | null = null;
let queuedSilentSync = false;
let localMutationSeq = 0;
let syncedMutationSeq = 0;
let writeDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let lastSuccessMs = 0;

function hasUnsyncedLocalWrite(): boolean {
  return localMutationSeq > syncedMutationSeq;
}

function initialSyncStatus(): SyncUiSnapshot {
  const profile = loadMobileProfile();
  const lastSyncAt = activeTargetLastSyncAt(profile);
  if (lastSyncAt) {
    const parsed = Date.parse(lastSyncAt);
    if (Number.isFinite(parsed)) lastSuccessMs = parsed;
  }
  return {
    enabled: hasConfiguredSyncTarget(profile),
    target: profile.syncTarget,
    autoSync: isAutoSyncEnabled(profile),
    phase: "idle",
    lastSyncAt,
    conflict: null,
  };
}

let syncSnapshot: SyncUiSnapshot = initialSyncStatus();

function emitSyncStatus(patch?: Partial<SyncUiSnapshot>) {
  if (patch) {
    syncSnapshot = { ...syncSnapshot, ...patch };
  }
  for (const fn of syncStatusListeners) {
    try {
      fn(syncSnapshot);
    } catch {
      // Ignore listener errors
    }
  }
}

export function refreshSyncStatusFromProfile() {
  const profile = loadMobileProfile();
  const enabled = hasConfiguredSyncTarget(profile);
  const lastSyncAt = activeTargetLastSyncAt(profile);
  const targetChanged = profile.syncTarget !== syncSnapshot.target;
  if (targetChanged) {
    const parsed = lastSyncAt ? Date.parse(lastSyncAt) : Number.NaN;
    lastSuccessMs = Number.isFinite(parsed) ? parsed : 0;
  }
  emitSyncStatus({
    enabled,
    target: profile.syncTarget,
    autoSync: isAutoSyncEnabled(profile),
    lastSyncAt,
    ...(targetChanged
      ? {
          phase: "idle",
          conflict: null,
          lastError: undefined,
          lastAction: undefined,
        }
      : !enabled
        ? { phase: "idle", conflict: null }
        : {}),
  });
}

export function getSyncStatus(): SyncUiSnapshot {
  return syncSnapshot;
}

export function subscribeSyncStatus(listener: SyncStatusListener): () => void {
  syncStatusListeners.add(listener);
  return () => {
    syncStatusListeners.delete(listener);
  };
}

export function subscribeSyncedData(listener: SyncedDataListener): () => void {
  syncedDataListeners.add(listener);
  return () => {
    syncedDataListeners.delete(listener);
  };
}

export function clearSyncConflict() {
  if (syncSnapshot.conflict || syncSnapshot.phase === "conflict") {
    emitSyncStatus({ conflict: null, phase: hasUnsyncedLocalWrite() ? "pending" : "idle" });
  }
}

function scheduleFollowUpSilentSync(delayMs = 350) {
  if (writeDebounceTimer) clearTimeout(writeDebounceTimer);
  writeDebounceTimer = setTimeout(() => {
    writeDebounceTimer = null;
    void triggerActiveSync({ silent: true, allowSafeAutoMerge: true });
  }, delayMs);
}

export function markLocalLedgerMutated() {
  if (BUILD_MODE !== "mobile") return;
  const profile = loadMobileProfile();
  if (!hasConfiguredSyncTarget(profile)) return;
  localMutationSeq += 1;
  if (syncSnapshot.phase !== "syncing" && syncSnapshot.phase !== "conflict") {
    emitSyncStatus({ phase: "pending" });
  }
  if (!isAutoSyncEnabled(profile)) return;
  if (writeDebounceTimer) clearTimeout(writeDebounceTimer);
  writeDebounceTimer = setTimeout(() => {
    writeDebounceTimer = null;
    void triggerActiveSync({ silent: true, allowSafeAutoMerge: true });
  }, 1500);
}

export function triggerAutoSyncOnResume(minIntervalMs = 30_000) {
  if (BUILD_MODE !== "mobile") return;
  const profile = loadMobileProfile();
  if (!hasConfiguredSyncTarget(profile) || !isAutoSyncEnabled(profile)) return;
  if (syncSnapshot.phase === "conflict") return;
  const elapsed = Date.now() - lastSuccessMs;
  const due =
    hasUnsyncedLocalWrite() ||
    syncSnapshot.phase === "offline" ||
    syncSnapshot.phase === "pending" ||
    lastSuccessMs === 0 ||
    elapsed >= minIntervalMs;
  if (!due) return;
  void triggerActiveSync({ silent: true, allowSafeAutoMerge: true });
}

const capacitorCorePromise = BUILD_MODE === "mobile" ? import("@capacitor/core").catch(() => null) : null;

let warmedUp = false;
export function warmupRuntime(): void {
  if (warmedUp || BUILD_MODE === "server") return;
  warmedUp = true;
  void import("./local-engine")
    .then((engine) => engine.warmupEngine())
    .catch(() => {
      warmedUp = false;
    });
}

let nativeReadyNotified = false;
export function notifyNativeAppReady(): void {
  if (BUILD_MODE !== "mobile" || nativeReadyNotified) return;
  nativeReadyNotified = true;
  const dispatch = () => {
    const loader = capacitorCorePromise ?? import("@capacitor/core").catch(() => null);
    void loader.then((mod) => {
      if (!mod || !mod.Capacitor.isNativePlatform()) return;
      const TopazSplash = mod.registerPlugin<{ hide(): Promise<void> }>("TopazSplash");
      return TopazSplash.hide();
    });
  };
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(dispatch);
  } else {
    dispatch();
  }
}

async function getNativeHttpAdapter(): Promise<HttpAdapter | undefined> {
  if (BUILD_MODE === "server") return undefined;
  const { Capacitor, CapacitorHttp } = await import("@capacitor/core");
  if (!Capacitor.isNativePlatform()) return undefined;
  return async ({ url, method, headers, body }) => {
    const res = await CapacitorHttp.request({
      url,
      method,
      headers,
      data: body,
      responseType: "text",
    });
    const text =
      typeof res.data === "string"
        ? res.data
        : res.data === undefined || res.data === null
          ? ""
          : JSON.stringify(res.data);
    return { status: res.status, text };
  };
}

export async function runtimeFetch(path: string, init: RequestInit): Promise<Response> {
  if (BUILD_MODE === "server") {
    return fetch("/api/" + path, init);
  }
  const engine = await import("./local-engine");
  const res = await engine.localFetch("/api/" + path, init);
  const method = (init.method ?? "GET").toUpperCase();
  if (BUILD_MODE === "mobile" && res.ok && method !== "GET" && method !== "HEAD") {
    markLocalLedgerMutated();
  }
  return res;
}

export async function resetDemoRuntime(baseCurrency?: "CNY" | "USD"): Promise<void> {
  if (BUILD_MODE !== "demo") return;
  const engine = await import("./local-engine");
  await engine.resetDemoLedger(baseCurrency);
}

export async function exportLocalSqlite(): Promise<Uint8Array> {
  if (BUILD_MODE === "server") {
    throw new Error("SQLite file export is only available in local/demo runtime.");
  }
  const engine = await import("./local-engine");
  return engine.exportSqliteBytes();
}

export async function importLocalSqlite(bytes: Uint8Array): Promise<void> {
  if (BUILD_MODE === "server") {
    throw new Error("SQLite file import is only available in local/demo runtime.");
  }
  const engine = await import("./local-engine");
  await engine.importSqliteBytes(bytes);
  clearCachedBootstrap();
  markLocalLedgerMutated();
}

export async function testLocalWebDav(config: SavedWebDavConfig) {
  if (BUILD_MODE === "server") return;
  const engine = await import("./local-engine");
  const http = await getNativeHttpAdapter();
  return engine.testWebDavConnection({
    url: config.url,
    username: config.username,
    password: config.password,
    directory: config.directory,
    passphrase: config.passphrase,
    http,
  });
}

export async function testLocalTopazServer(config: SavedTopazServerConfig) {
  if (BUILD_MODE === "server") return;
  const engine = await import("./local-engine");
  const http = await getNativeHttpAdapter();
  return engine.testTopazServerConnection({
    url: normalizeUrl(config.url),
    token: config.token,
    cfAccessClientId: config.cfAccessClientId,
    cfAccessClientSecret: config.cfAccessClientSecret,
    http,
  });
}

async function rawSyncWebDav(config: SavedWebDavConfig, strategy: SyncStrategy): Promise<SyncResult> {
  const profile = loadMobileProfile();
  const key = webdavTargetKey(config);
  const targetState = getTargetSyncState(profile, key);
  const state: LocalSyncState = {
    deviceId: profile.deviceId,
    lastSyncedRevision: targetState.lastSyncedRevision,
    lastSyncedSha256: targetState.lastSyncedSha256,
  };
  const engine = await import("./local-engine");
  const http = await getNativeHttpAdapter();
  const result = await engine.runWebDavSync({
    webdav: {
      url: normalizeUrl(config.url),
      username: config.username,
      password: config.password,
      directory: config.directory,
      passphrase: config.passphrase,
      http,
    },
    state,
    strategy,
  });
  const latest = loadMobileProfile();
  if (result.action !== "conflict") {
    const nowIso = new Date().toISOString();
    saveMobileProfile({
      ...latest,
      setup: "ready",
      syncTarget: "webdav",
      webdav: { ...config, url: normalizeUrl(config.url) },
      syncStates: {
        ...(latest.syncStates ?? {}),
        [key]: {
          lastSyncedRevision: result.state.lastSyncedRevision,
          lastSyncedSha256: result.state.lastSyncedSha256,
          lastSyncAt: nowIso,
        },
      },
    });
  }
  return result;
}

async function rawSyncTopazServer(config: SavedTopazServerConfig, strategy: SyncStrategy): Promise<SyncResult> {
  const normalized: SavedTopazServerConfig = {
    url: normalizeUrl(config.url),
    token: config.token.trim(),
    cfAccessClientId: config.cfAccessClientId?.trim() || undefined,
    cfAccessClientSecret: config.cfAccessClientSecret?.trim() || undefined,
  };
  const profile = loadMobileProfile();
  const key = topazTargetKey(normalized);
  const targetState = getTargetSyncState(profile, key);
  const state: LocalSyncState = {
    deviceId: profile.deviceId,
    lastSyncedRevision: targetState.lastSyncedRevision,
    lastSyncedSha256: targetState.lastSyncedSha256,
  };
  const engine = await import("./local-engine");
  const http = await getNativeHttpAdapter();
  const result = await engine.runTopazServerSync({
    server: {
      url: normalized.url,
      token: normalized.token,
      cfAccessClientId: normalized.cfAccessClientId,
      cfAccessClientSecret: normalized.cfAccessClientSecret,
      http,
    },
    state,
    strategy,
  });
  const latest = loadMobileProfile();
  if (result.action !== "conflict") {
    const nowIso = new Date().toISOString();
    saveMobileProfile({
      ...latest,
      setup: "ready",
      syncTarget: "topaz",
      topazServer: normalized,
      syncStates: {
        ...(latest.syncStates ?? {}),
        [key]: {
          lastSyncedRevision: result.state.lastSyncedRevision,
          lastSyncedSha256: result.state.lastSyncedSha256,
          lastSyncAt: nowIso,
        },
      },
    });
  }
  return result;
}

async function executeSerializedSync(
  runOnce: (strategy: SyncStrategy) => Promise<SyncResult>,
  opts: {
    strategy: SyncStrategy;
    silent: boolean;
    allowSafeAutoMerge: boolean;
  },
): Promise<SyncResult | null> {
  if (activeSyncPromise) {
    if (opts.silent) {
      queuedSilentSync = true;
      return null;
    }
    try {
      await activeSyncPromise;
    } catch {
      // Proceed with explicit manual sync after previous run settles
    }
  }

  const seqBeforeRun = localMutationSeq;
  if (writeDebounceTimer) {
    clearTimeout(writeDebounceTimer);
    writeDebounceTimer = null;
  }

  emitSyncStatus({
    phase: "syncing",
    lastError: undefined,
  });

  const promise = (async (): Promise<SyncResult | null> => {
    try {
      let res = await runOnce(opts.strategy);
      if (
        res.action === "conflict" &&
        opts.allowSafeAutoMerge &&
        opts.strategy === "auto" &&
        res.conflict.canSafeMerge &&
        res.conflict.modifiedCount === 0
      ) {
        res = await runOnce("merge");
      }

      if (res.action === "conflict") {
        emitSyncStatus({
          phase: "conflict",
          conflict: res.conflict,
          lastError: undefined,
        });
        return res;
      }

      const nowIso = new Date().toISOString();
      lastSuccessMs = Date.now();
      syncedMutationSeq = Math.max(syncedMutationSeq, seqBeforeRun);
      const stillPending = hasUnsyncedLocalWrite();

      const profile = loadMobileProfile();
      emitSyncStatus({
        enabled: hasConfiguredSyncTarget(profile),
        target: profile.syncTarget,
        autoSync: isAutoSyncEnabled(profile),
        phase: stillPending ? "pending" : "idle",
        conflict: null,
        lastSyncAt: nowIso,
        lastAction: res.action,
        lastRevision: res.revision,
        lastError: undefined,
      });

      if (res.action === "pulled" || res.action === "merged") {
        for (const fn of syncedDataListeners) {
          try {
            fn(res.action);
          } catch {
            // Ignore listener errors
          }
        }
      }

      return res;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      emitSyncStatus({
        phase: hasUnsyncedLocalWrite() ? "pending" : "offline",
        lastError: message,
      });
      if (!opts.silent) throw err;
      return null;
    } finally {
      activeSyncPromise = null;
      const needsFollowUp = queuedSilentSync || (hasUnsyncedLocalWrite() && isAutoSyncEnabled(loadMobileProfile()));
      queuedSilentSync = false;
      if (needsFollowUp && syncSnapshot.phase !== "conflict" && !writeDebounceTimer) {
        scheduleFollowUpSilentSync(400);
      }
    }
  })();

  activeSyncPromise = promise;
  return promise;
}

export async function syncLocalWebDav(
  config: SavedWebDavConfig,
  strategy: SyncStrategy = "auto",
  opts?: { allowSafeAutoMerge?: boolean },
): Promise<SyncResult> {
  if (BUILD_MODE === "server") {
    throw new Error("WebDAV sync is only available in mobile local runtime.");
  }
  const res = await executeSerializedSync((s) => rawSyncWebDav(config, s), {
    strategy,
    silent: false,
    allowSafeAutoMerge: opts?.allowSafeAutoMerge ?? false,
  });
  return res!;
}

export async function syncLocalTopazServer(
  config: SavedTopazServerConfig,
  strategy: SyncStrategy = "auto",
  opts?: { allowSafeAutoMerge?: boolean },
): Promise<SyncResult> {
  if (BUILD_MODE === "server") {
    throw new Error("Topaz Server sync is only available in mobile local runtime.");
  }
  const res = await executeSerializedSync((s) => rawSyncTopazServer(config, s), {
    strategy,
    silent: false,
    allowSafeAutoMerge: opts?.allowSafeAutoMerge ?? false,
  });
  return res!;
}

export async function triggerActiveSync(opts?: {
  strategy?: SyncStrategy;
  silent?: boolean;
  allowSafeAutoMerge?: boolean;
}): Promise<SyncResult | null> {
  if (BUILD_MODE !== "mobile") return null;
  const profile = loadMobileProfile();
  if (!hasConfiguredSyncTarget(profile)) return null;
  const strategy = opts?.strategy ?? "auto";
  const silent = opts?.silent ?? false;
  const allowSafeAutoMerge = opts?.allowSafeAutoMerge ?? true;

  if (profile.syncTarget === "topaz" && profile.topazServer?.url) {
    return executeSerializedSync((s) => rawSyncTopazServer(profile.topazServer!, s), {
      strategy,
      silent,
      allowSafeAutoMerge,
    });
  }
  if (profile.syncTarget === "webdav" && profile.webdav?.url) {
    return executeSerializedSync((s) => rawSyncWebDav(profile.webdav!, s), {
      strategy,
      silent,
      allowSafeAutoMerge,
    });
  }
  return null;
}
