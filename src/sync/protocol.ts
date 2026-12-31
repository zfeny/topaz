import { z } from "zod";
import { backupSnapshotSchema } from "../api";
import type { DB } from "../db/types";
import { accounts } from "../db/schema";
import { postIntent, type Intent } from "../engine/intents";
import { exportLedger, restoreLedger } from "../queries";
import {
  canonicalSnapshotJson,
  isFreshEmptyLedger,
  remoteSyncMetaSchema,
  snapshotHash,
  type RemoteSyncMeta,
} from "./canonical";

export { canonicalSnapshotJson, isFreshEmptyLedger, remoteSyncMetaSchema, snapshotHash, type RemoteSyncMeta };

export const syncManifestSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().min(1),
  deviceId: z.string().min(1),
  updatedAt: z.string().min(1),
  snapshotSha256: z.string().min(1),
  entryCount: z.number().int().min(0),
  encrypted: z.literal(true),
});

export type SyncManifest = z.infer<typeof syncManifestSchema>;

export type SyncLedgerSnapshot = z.infer<typeof backupSnapshotSchema>;

export type PushSnapshotInput = {
  snapshot: SyncLedgerSnapshot;
  snapshotSha256: string;
  expectedBaseSha256: string | null;
  expectedRevision: number;
  nextRevision: number;
  deviceId: string;
  force: boolean;
};

export type PushSnapshotResult =
  | { ok: true; meta: RemoteSyncMeta }
  | {
      ok: false;
      conflict: true;
      remoteMeta: RemoteSyncMeta;
      remoteSnapshot?: SyncLedgerSnapshot;
    };

export interface SyncDriver {
  readonly kind: "webdav" | "topaz-server" | "memory";
  testConnection(): Promise<{ serverVersion?: string; entryCount?: number } | void>;
  readRemoteMeta(): Promise<RemoteSyncMeta | null>;
  readRemoteSnapshot(): Promise<{ meta: RemoteSyncMeta; snapshot: SyncLedgerSnapshot } | null>;
  pushSnapshot(input: PushSnapshotInput): Promise<PushSnapshotResult>;
}

export type LocalSyncState = {
  deviceId: string;
  lastSyncedRevision: number;
  lastSyncedSha256: string | null;
};

export type SyncStrategy = "auto" | "merge" | "keep-remote" | "keep-local";

export type SyncConflictInfo = {
  remoteRevision: number;
  remoteUpdatedAt: string;
  remoteDeviceId: string;
  localEntryCount: number;
  remoteEntryCount: number;
  localOnlyCount: number;
  remoteOnlyCount: number;
  modifiedCount: number;
  canSafeMerge: boolean;
  mergeError?: string;
};

export type SyncResult =
  | {
      action: "noop" | "pushed" | "pulled" | "merged";
      revision: number;
      sha256: string;
      updatedAt: string;
      replayedCount?: number;
      state: LocalSyncState;
    }
  | {
      action: "conflict";
      conflict: SyncConflictInfo;
      state: LocalSyncState;
    };

function analyzeConflict(
  local: SyncLedgerSnapshot,
  remote: SyncLedgerSnapshot,
  remoteMeta: RemoteSyncMeta,
): SyncConflictInfo {
  const remoteById = new Map(remote.entries.map((e) => [e.id, e]));
  const localById = new Map(local.entries.map((e) => [e.id, e]));

  let localOnlyCount = 0;
  let modifiedCount = 0;
  for (const entry of local.entries) {
    const match = remoteById.get(entry.id);
    if (!match) {
      if (entry.intentType !== "DEPRECIATION") localOnlyCount += 1;
    } else if (
      match.entryDate !== entry.entryDate ||
      match.description !== entry.description ||
      match.sourceIntentJson !== entry.sourceIntentJson ||
      match.settlementStatus !== entry.settlementStatus ||
      Boolean(match.excludeFromBudget) !== Boolean(entry.excludeFromBudget)
    ) {
      modifiedCount += 1;
    }
  }

  let remoteOnlyCount = 0;
  for (const entry of remote.entries) {
    if (!localById.has(entry.id) && entry.intentType !== "DEPRECIATION") {
      remoteOnlyCount += 1;
    }
  }

  return {
    remoteRevision: remoteMeta.revision,
    remoteUpdatedAt: remoteMeta.updatedAt,
    remoteDeviceId: remoteMeta.deviceId,
    localEntryCount: local.entries.length,
    remoteEntryCount: remote.entries.length,
    localOnlyCount,
    remoteOnlyCount,
    modifiedCount,
    canSafeMerge: modifiedCount === 0 && localOnlyCount > 0,
  };
}

function trySafeReplayMerge(db: DB, local: SyncLedgerSnapshot, remote: SyncLedgerSnapshot): number {
  const remoteEntryIds = new Set(remote.entries.map((e) => e.id));
  const remoteAccountIds = new Set(remote.accounts.map((a) => a.id));

  const missingUserAccounts = local.accounts.filter(
    (a) =>
      !remoteAccountIds.has(a.id) &&
      a.subtype !== "FIXED_ORIG" &&
      a.subtype !== "FIXED_DEPR",
  );

  const localOnlyEntries = local.entries
    .filter((e) => !remoteEntryIds.has(e.id) && e.intentType !== "DEPRECIATION")
    .sort((a, b) => a.entryDate.localeCompare(b.entryDate) || (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));

  // Restore remote baseline, add any missing local-only user accounts, then replay each new local intent cleanly.
  // If anything throws, restore the pre-merge local snapshot so local state is never partially mutated.
  try {
    restoreLedger(db, remote);
    if (missingUserAccounts.length > 0) {
      db.insert(accounts)
        .values(
          missingUserAccounts.map((a) => ({
            ...a,
            includeInLiquid: Boolean(a.includeInLiquid),
            isArchived: Boolean(a.isArchived),
          })),
        )
        .onConflictDoNothing({ target: accounts.id })
        .run();
    }
    for (const entry of localOnlyEntries) {
      const intent = JSON.parse(entry.sourceIntentJson) as Intent;
      postIntent(db, intent, entry.id);
    }
    return localOnlyEntries.length;
  } catch (err) {
    restoreLedger(db, local);
    throw err;
  }
}

export async function syncLedger(params: {
  db: DB;
  driver: SyncDriver;
  state: LocalSyncState;
  strategy?: SyncStrategy;
}): Promise<SyncResult> {
  const { db, driver, state, strategy = "auto" } = params;
  const localSnapshot = backupSnapshotSchema.parse(exportLedger(db));
  const localSha = await snapshotHash(localSnapshot);
  const localEmpty = isFreshEmptyLedger(localSnapshot);

  const tryPushCurrent = async (opts: {
    expectedBaseSha256: string | null;
    expectedRevision: number;
    nextRevision: number;
    force: boolean;
    action: "pushed" | "merged";
    replayedCount?: number;
  }): Promise<
    | { done: true; result: SyncResult }
    | { done: false; remoteMeta: RemoteSyncMeta; remoteSnapshot?: SyncLedgerSnapshot }
  > => {
    const snap = backupSnapshotSchema.parse(exportLedger(db));
    const sha = await snapshotHash(snap);
    const pushRes = await driver.pushSnapshot({
      snapshot: snap,
      snapshotSha256: sha,
      expectedBaseSha256: opts.expectedBaseSha256,
      expectedRevision: opts.expectedRevision,
      nextRevision: opts.nextRevision,
      deviceId: state.deviceId,
      force: opts.force,
    });
    if (!pushRes.ok) {
      return {
        done: false,
        remoteMeta: pushRes.remoteMeta,
        remoteSnapshot: pushRes.remoteSnapshot,
      };
    }
    const finalSha = pushRes.meta.snapshotSha256 || sha;
    return {
      done: true,
      result: {
        action: opts.action,
        revision: pushRes.meta.revision,
        sha256: finalSha,
        updatedAt: pushRes.meta.updatedAt,
        ...(opts.replayedCount !== undefined ? { replayedCount: opts.replayedCount } : {}),
        state: {
          deviceId: state.deviceId,
          lastSyncedRevision: pushRes.meta.revision,
          lastSyncedSha256: finalSha,
        },
      },
    };
  };

  let remoteMeta = await driver.readRemoteMeta();
  let prefetchedRemoteSnapshot: SyncLedgerSnapshot | undefined;

  // Remote is completely empty or uninitialized
  const remoteEmpty = !remoteMeta || Boolean(remoteMeta.isEmpty);
  if (remoteEmpty) {
    if (localEmpty && strategy !== "keep-local") {
      // Both sides are fresh empty: stay in sync without pushing empty boilerplate
      const alignedSha = remoteMeta?.snapshotSha256 ?? localSha;
      const alignedRev = remoteMeta?.revision ?? 0;
      return {
        action: "noop",
        revision: alignedRev,
        sha256: alignedSha,
        updatedAt: remoteMeta?.updatedAt || new Date().toISOString(),
        state: {
          deviceId: state.deviceId,
          lastSyncedRevision: alignedRev,
          lastSyncedSha256: alignedSha,
        },
      };
    }
    const pushed = await tryPushCurrent({
      expectedBaseSha256: remoteMeta?.snapshotSha256 ?? null,
      expectedRevision: remoteMeta?.revision ?? 0,
      nextRevision: (remoteMeta?.revision ?? 0) + 1,
      force: strategy === "keep-local",
      action: "pushed",
    });
    if (pushed.done) return pushed.result;
    // Concurrent push happened while we tried to initialize: continue with conflict resolution
    remoteMeta = pushed.remoteMeta;
    prefetchedRemoteSnapshot = pushed.remoteSnapshot;
  }

  // Exact canonical match: nothing changed on either side
  if (remoteMeta && remoteMeta.snapshotSha256 === localSha) {
    return {
      action: "noop",
      revision: remoteMeta.revision,
      sha256: localSha,
      updatedAt: remoteMeta.updatedAt || new Date().toISOString(),
      state: {
        deviceId: state.deviceId,
        lastSyncedRevision: remoteMeta.revision,
        lastSyncedSha256: localSha,
      },
    };
  }

  const activeMeta = remoteMeta!;
  const localUnchanged =
    state.lastSyncedSha256 !== null && localSha === state.lastSyncedSha256;
  const remoteUnchanged =
    state.lastSyncedSha256 !== null &&
    activeMeta.snapshotSha256 === state.lastSyncedSha256;

  // Fast-forward push: local changed, remote has not moved since our last sync
  if (remoteUnchanged && strategy !== "keep-remote") {
    const pushed = await tryPushCurrent({
      expectedBaseSha256: activeMeta.snapshotSha256,
      expectedRevision: activeMeta.revision,
      nextRevision: activeMeta.revision + 1,
      force: false,
      action: "pushed",
    });
    if (pushed.done) return pushed.result;
    remoteMeta = pushed.remoteMeta;
    prefetchedRemoteSnapshot = pushed.remoteSnapshot;
  } else if (strategy === "keep-local") {
    // Explicit overwrite remote with local
    const pushed = await tryPushCurrent({
      expectedBaseSha256: activeMeta.snapshotSha256,
      expectedRevision: activeMeta.revision,
      nextRevision: activeMeta.revision + 1,
      force: true,
      action: "pushed",
    });
    if (pushed.done) return pushed.result;
    remoteMeta = pushed.remoteMeta;
    prefetchedRemoteSnapshot = pushed.remoteSnapshot;
  }

  // Ensure we have the latest remote snapshot + meta for pull or conflict analysis
  let latestMeta = remoteMeta!;
  let remoteSnapshot = prefetchedRemoteSnapshot;
  if (!remoteSnapshot) {
    const fetched = await driver.readRemoteSnapshot();
    if (!fetched) {
      throw new Error("Remote sync metadata exists but snapshot could not be loaded.");
    }
    latestMeta = fetched.meta;
    remoteSnapshot = fetched.snapshot;
  }

  // Fast-forward pull: local unchanged, OR fresh empty local ledger joining existing remote, OR explicit keep-remote
  if (localUnchanged || localEmpty || strategy === "keep-remote") {
    restoreLedger(db, remoteSnapshot);
    const pulledSha = await snapshotHash(backupSnapshotSchema.parse(exportLedger(db)));
    return {
      action: "pulled",
      revision: latestMeta.revision,
      sha256: pulledSha,
      updatedAt: latestMeta.updatedAt || new Date().toISOString(),
      state: {
        deviceId: state.deviceId,
        lastSyncedRevision: latestMeta.revision,
        lastSyncedSha256: pulledSha,
      },
    };
  }

  // True divergence: both sides changed (or two independent non-empty ledgers)
  const conflict = analyzeConflict(localSnapshot, remoteSnapshot, latestMeta);

  if (strategy === "merge") {
    if (conflict.modifiedCount > 0) {
      return {
        action: "conflict",
        conflict: {
          ...conflict,
          mergeError: "Both sides edited the same entries. Choose Keep Remote or Overwrite Remote with Local.",
        },
        state,
      };
    }
    if (!conflict.canSafeMerge) {
      return {
        action: "conflict",
        conflict: {
          ...conflict,
          mergeError: "Changes include account, goal, or deletion edits that cannot be safely auto-merged. Choose Keep Remote or Overwrite Remote with Local.",
        },
        state,
      };
    }
    try {
      const replayedCount = trySafeReplayMerge(db, localSnapshot, remoteSnapshot);
      const mergedPush = await tryPushCurrent({
        expectedBaseSha256: latestMeta.snapshotSha256,
        expectedRevision: latestMeta.revision,
        nextRevision: latestMeta.revision + 1,
        force: false,
        action: "merged",
        replayedCount,
      });
      if (mergedPush.done) return mergedPush.result;
      // Remote changed again mid-merge: restore pre-merge local ledger and surface fresh conflict
      restoreLedger(db, localSnapshot);
      const refreshedRemote = mergedPush.remoteSnapshot ?? (await driver.readRemoteSnapshot())?.snapshot ?? remoteSnapshot;
      const freshConflict = analyzeConflict(localSnapshot, refreshedRemote, mergedPush.remoteMeta);
      return {
        action: "conflict",
        conflict: {
          ...freshConflict,
          mergeError: "Remote changed during merge. Review and retry sync.",
        },
        state,
      };
    } catch (err) {
      restoreLedger(db, localSnapshot);
      return {
        action: "conflict",
        conflict: {
          ...conflict,
          canSafeMerge: false,
          mergeError: err instanceof Error ? err.message : String(err),
        },
        state,
      };
    }
  }

  return {
    action: "conflict",
    conflict,
    state,
  };
}
