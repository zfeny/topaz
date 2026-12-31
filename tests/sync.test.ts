import { describe, expect, it } from "bun:test";
import { createApp } from "../src/app";
import { openDatabase } from "../src/db";
import { postIntent } from "../src/engine/intents";
import { seedDefaultAccounts, seedMinimalAccounts } from "../src/engine/seed";
import { getBalanceSheet } from "../src/engine/reports";
import { bumpSessionEpoch, exportLedger, getSessionEpoch, listAccounts, listEntries } from "../src/queries";
import {
  decryptSyncPayload,
  encryptSyncPayload,
  SyncCryptoError,
} from "../src/sync/crypto";
import {
  canonicalSnapshotJson,
  isFreshEmptyLedger,
  snapshotHash,
  syncLedger,
  type LocalSyncState,
  type PushSnapshotInput,
  type PushSnapshotResult,
  type RemoteSyncMeta,
  type SyncDriver,
  type SyncLedgerSnapshot,
} from "../src/sync/protocol";
import { createTopazServerDriver } from "../src/sync/server";
import { createWebDavDriver } from "../src/sync/webdav";

function createMemoryDriver(): SyncDriver & {
  meta: RemoteSyncMeta | null;
  snapshot: SyncLedgerSnapshot | null;
} {
  const store = {
    kind: "memory" as const,
    meta: null as RemoteSyncMeta | null,
    snapshot: null as SyncLedgerSnapshot | null,
    async testConnection() {},
    async readRemoteMeta() {
      return store.meta;
    },
    async readRemoteSnapshot() {
      if (!store.meta || !store.snapshot) return null;
      return { meta: store.meta, snapshot: store.snapshot };
    },
    async pushSnapshot(input: PushSnapshotInput): Promise<PushSnapshotResult> {
      if (!input.force && store.meta && store.meta.snapshotSha256 !== input.expectedBaseSha256) {
        return {
          ok: false,
          conflict: true,
          remoteMeta: store.meta,
          remoteSnapshot: store.snapshot ?? undefined,
        };
      }
      const nextMeta: RemoteSyncMeta = {
        revision: Math.max(1, input.nextRevision),
        snapshotSha256: input.snapshotSha256,
        updatedAt: new Date().toISOString(),
        deviceId: input.deviceId,
        entryCount: input.snapshot.entries.length,
        isEmpty: false,
      };
      store.meta = nextMeta;
      store.snapshot = structuredClone(input.snapshot);
      return { ok: true, meta: nextMeta };
    },
  };
  return store;
}

function freshDb() {
  const db = openDatabase(":memory:");
  seedDefaultAccounts(db);
  return db;
}

function freshMinimalDb() {
  const db = openDatabase(":memory:");
  seedMinimalAccounts(db);
  return db;
}

describe("Unified sync engine: canonical hashing, E2EE WebDAV, and Topaz Server CAS sync", () => {
  it("encrypts and decrypts payloads with AES-256-GCM + PBKDF2 and rejects wrong passphrases", async () => {
    const secret = JSON.stringify({ accounts: ["cash"], balance: 123456 });
    const env1 = await encryptSyncPayload(secret, "correct-horse-battery");
    const env2 = await encryptSyncPayload(secret, "correct-horse-battery");

    expect(env1.v).toBe(1);
    expect(env1.salt).not.toBe(env2.salt);
    expect(env1.iv).not.toBe(env2.iv);
    expect(env1.ct).not.toBe(env2.ct);

    const decrypted = await decryptSyncPayload(env1, "correct-horse-battery");
    expect(decrypted).toBe(secret);

    await expect(decryptSyncPayload(env1, "wrong-passphrase")).rejects.toBeInstanceOf(SyncCryptoError);
  });

  it("produces deterministic canonical hashes regardless of row order, key order, or exportedAt", async () => {
    const db = freshDb();
    postIntent(db, {
      type: "OPENING",
      kind: "ACCOUNT",
      entryDate: "2026-03-01",
      description: "Seed",
      accountId: "cash",
      amountMinor: 50000,
    });
    const snap1 = exportLedger(db);
    const snap2 = {
      ...snap1,
      exportedAt: "2099-01-01T00:00:00.000Z",
      accounts: [...snap1.accounts].reverse(),
      postings: [...snap1.postings].reverse(),
    };

    expect(canonicalSnapshotJson(snap1)).toBe(canonicalSnapshotJson(snap2));
    expect(await snapshotHash(snap1)).toBe(await snapshotHash(snap2));
    expect(isFreshEmptyLedger(snap1)).toBe(false);

    const emptyMin = freshMinimalDb();
    const emptyDef = freshDb();
    expect(isFreshEmptyLedger(exportLedger(emptyMin))).toBe(true);
    expect(isFreshEmptyLedger(exportLedger(emptyDef))).toBe(true);

    db.$client.close();
    emptyMin.$client.close();
    emptyDef.$client.close();
  });

  it("syncs cleanly across two devices: push, fresh pull, fast-forward, conflict detection, and safe intent-replay merge", async () => {
    const driver = createMemoryDriver();

    const dbA = freshDb();
    const dbB = freshDb();

    let stateA: LocalSyncState = { deviceId: "phone-a", lastSyncedRevision: 0, lastSyncedSha256: null };
    let stateB: LocalSyncState = { deviceId: "laptop-b", lastSyncedRevision: 0, lastSyncedSha256: null };

    // 1. Device A adds opening balance + expense and pushes rev 1
    postIntent(dbA, {
      type: "OPENING",
      kind: "ACCOUNT",
      entryDate: "2026-03-01",
      description: "Opening cash",
      accountId: "cash",
      amountMinor: 100000,
    });
    postIntent(dbA, {
      type: "EXPENSE",
      entryDate: "2026-03-02",
      description: "Coffee",
      paymentAccountId: "cash",
      expenseAccountId: "expense-01",
      amountMinor: 3500,
    });

    const push1 = await syncLedger({ db: dbA, driver, state: stateA });
    expect(push1.action).toBe("pushed");
    if (push1.action === "pushed") {
      expect(push1.revision).toBe(1);
      stateA = push1.state;
    }

    // 2. Fresh empty Device B pulls rev 1 automatically
    const pullB = await syncLedger({ db: dbB, driver, state: stateB });
    expect(pullB.action).toBe("pulled");
    if (pullB.action === "pulled") {
      expect(pullB.revision).toBe(1);
      stateB = pullB.state;
    }
    expect(listEntries(dbB).length).toBe(2);
    expect(getBalanceSheet(dbB, "2026-03-31").netWorth).toBe(96500);

    // 3. Noop when nothing changed
    const noopB = await syncLedger({ db: dbB, driver, state: stateB });
    expect(noopB.action).toBe("noop");

    // 4. Concurrent offline edits on BOTH Device A and Device B
    postIntent(dbA, {
      type: "EXPENSE",
      entryDate: "2026-03-03",
      description: "Subway on phone",
      paymentAccountId: "cash",
      expenseAccountId: "expense-01",
      amountMinor: 600,
    });
    postIntent(dbB, {
      type: "INCOME",
      entryDate: "2026-03-04",
      description: "Freelance on laptop",
      receiptAccountId: "cash",
      incomeAccountId: "income",
      amountMinor: 50000,
    });

    // Device A pushes rev 2 first
    const push2 = await syncLedger({ db: dbA, driver, state: stateA });
    expect(push2.action).toBe("pushed");
    if (push2.action === "pushed") {
      expect(push2.revision).toBe(2);
      stateA = push2.state;
    }

    // Device B tries auto sync -> detects conflict without losing data
    const conflictB = await syncLedger({ db: dbB, driver, state: stateB, strategy: "auto" });
    expect(conflictB.action).toBe("conflict");
    if (conflictB.action === "conflict") {
      expect(conflictB.conflict.localOnlyCount).toBe(1);
      expect(conflictB.conflict.remoteOnlyCount).toBe(1);
      expect(conflictB.conflict.modifiedCount).toBe(0);
      expect(conflictB.conflict.canSafeMerge).toBe(true);
    }

    // Device B resolves via safe intent-replay merge -> rev 3 has BOTH entries and exact balance!
    const mergeB = await syncLedger({ db: dbB, driver, state: stateB, strategy: "merge" });
    expect(mergeB.action).toBe("merged");
    if (mergeB.action === "merged") {
      expect(mergeB.revision).toBe(3);
      expect(mergeB.replayedCount).toBe(1);
      stateB = mergeB.state;
    }
    expect(listEntries(dbB).length).toBe(4);
    expect(getBalanceSheet(dbB, "2026-03-31").netWorth).toBe(100000 - 3500 - 600 + 50000);

    // Device A pulls rev 3 cleanly
    const pullA = await syncLedger({ db: dbA, driver, state: stateA });
    expect(pullA.action).toBe("pulled");
    expect(listEntries(dbA).length).toBe(4);
    expect(getBalanceSheet(dbA, "2026-03-31").netWorth).toBe(145900);

    dbA.$client.close();
    dbB.$client.close();
  });

  it("WebDAV driver performs auth, MKCOL, atomic PUT+MOVE, and round-trips encrypted sync over HTTP", async () => {
    const files = new Map<string, string>();
    const dirs = new Set<string>(["/dav/"]);
    const expectedAuth = `Basic ${btoa("alice:secret-pass")}`;

    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        if (req.headers.get("authorization") !== expectedAuth) {
          return new Response("Unauthorized", { status: 401 });
        }
        const url = new URL(req.url);
        const path = url.pathname;
        if (req.method === "PROPFIND") {
          return new Response("<multistatus/>", { status: 207 });
        }
        if (req.method === "MKCOL") {
          if (dirs.has(path)) return new Response("Exists", { status: 405 });
          dirs.add(path);
          return new Response("", { status: 201 });
        }
        if (req.method === "PUT") {
          files.set(path, await req.text());
          return new Response("", { status: 201 });
        }
        if (req.method === "MOVE") {
          const dest = req.headers.get("destination");
          if (!dest) return new Response("Bad Request", { status: 400 });
          const destPath = new URL(dest).pathname;
          const data = files.get(path);
          if (data === undefined) return new Response("Not Found", { status: 404 });
          files.set(destPath, data);
          files.delete(path);
          return new Response("", { status: 204 });
        }
        if (req.method === "GET") {
          const data = files.get(path);
          if (data === undefined) return new Response("Not Found", { status: 404 });
          return new Response(data, { status: 200 });
        }
        return new Response("Method Not Allowed", { status: 405 });
      },
    });

    try {
      const driver = createWebDavDriver({
        url: `http://127.0.0.1:${server.port}/dav`,
        username: "alice",
        password: "secret-pass",
        passphrase: "my-webdav-e2ee-key",
      });
      await driver.testConnection();

      const db1 = freshDb();
      postIntent(db1, {
        type: "OPENING",
        kind: "ACCOUNT",
        entryDate: "2026-03-01",
        description: "WebDAV seed",
        accountId: "cash",
        amountMinor: 250000,
      });

      const res1 = await syncLedger({
        db: db1,
        driver,
        state: { deviceId: "dev-1", lastSyncedRevision: 0, lastSyncedSha256: null },
      });
      expect(res1.action).toBe("pushed");
      expect(files.has("/dav/topaz-sync/manifest.json")).toBe(true);
      expect(files.has("/dav/topaz-sync/snapshot.enc.json")).toBe(true);
      // Confirm snapshot on wire is actually encrypted (no plaintext "WebDAV seed")
      expect(files.get("/dav/topaz-sync/snapshot.enc.json")).not.toContain("WebDAV seed");

      const db2 = freshDb();
      const res2 = await syncLedger({
        db: db2,
        driver,
        state: { deviceId: "dev-2", lastSyncedRevision: 0, lastSyncedSha256: null },
      });
      expect(res2.action).toBe("pulled");
      expect(getBalanceSheet(db2, "2026-03-31").netWorth).toBe(250000);

      // Bad password rejected
      const badDriver = createWebDavDriver({
        url: `http://127.0.0.1:${server.port}/dav`,
        username: "alice",
        password: "wrong",
        passphrase: "my-webdav-e2ee-key",
      });
      await expect(badDriver.testConnection()).rejects.toThrow(/401/);

      db1.$client.close();
      db2.$client.close();
    } finally {
      server.stop(true);
    }
  });

  it("Topaz Server driver syncs bidirectionally with real Docker/Bun API, detects Web/MCP edits via CAS 409, and merges safely", async () => {
    const serverDb = freshMinimalDb();
    const initialEpoch = bumpSessionEpoch(serverDb);
    const authToken = "docker-topaz-secret-token";
    const app = createApp(serverDb, { authToken });

    const captured: { cfId: string | null; cfSecret: string | null } = {
      cfId: null,
      cfSecret: null,
    };

    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        captured.cfId = req.headers.get("cf-access-client-id");
        captured.cfSecret = req.headers.get("cf-access-client-secret");
        return app.fetch(req);
      },
    });

    const phoneDb = freshDb();
    let phoneState: LocalSyncState = {
      deviceId: "android-phone-1",
      lastSyncedRevision: 0,
      lastSyncedSha256: null,
    };

    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;

      // 1. Auth rejection with wrong token
      const badDriver = createTopazServerDriver({ url: baseUrl, token: "wrong-token" });
      await expect(badDriver.testConnection()).rejects.toThrow(/401/);

      // 2. Valid driver + CF Access headers pass through
      const driver = createTopazServerDriver({
        url: baseUrl,
        token: authToken,
        cfAccessClientId: "cf-id-123",
        cfAccessClientSecret: "cf-sec-456",
      });
      const info = await driver.testConnection();
      expect(info?.serverVersion).toBeTruthy();
      expect(info?.entryCount).toBe(0);
      expect(captured.cfId).toBe("cf-id-123");
      expect(captured.cfSecret).toBe("cf-sec-456");

      // 3. Phone records offline entries and pushes to fresh empty Docker server
      postIntent(phoneDb, {
        type: "OPENING",
        kind: "ACCOUNT",
        entryDate: "2026-04-01",
        description: "Opening bank",
        accountId: "cash",
        amountMinor: 300000,
      });
      postIntent(phoneDb, {
        type: "EXPENSE",
        entryDate: "2026-04-02",
        description: "Phone ramen",
        paymentAccountId: "cash",
        expenseAccountId: "expense-01",
        amountMinor: 4800,
      });

      const pushRes = await syncLedger({ db: phoneDb, driver, state: phoneState });
      expect(pushRes.action).toBe("pushed");
      if (pushRes.action === "pushed") {
        phoneState = pushRes.state;
      }
      expect(listEntries(serverDb).length).toBe(2);
      expect(getBalanceSheet(serverDb, "2026-04-30").netWorth).toBe(295200);
      // Web session epoch MUST survive sync push!
      expect(getSessionEpoch(serverDb)).toBe(initialEpoch);

      // 4. Immediate repeat sync is a noop
      const noopRes = await syncLedger({ db: phoneDb, driver, state: phoneState });
      expect(noopRes.action).toBe("noop");

      // 5. Server receives a live Web UI / MCP edit (outside sync protocol!)
      postIntent(serverDb, {
        type: "EXPENSE",
        entryDate: "2026-04-03",
        description: "Docker Web UI grocery",
        paymentAccountId: "cash",
        expenseAccountId: "expense-01",
        amountMinor: 12000,
      });

      // Phone has no local changes -> fast-forward pulls the Web UI edit
      const pullRes = await syncLedger({ db: phoneDb, driver, state: phoneState });
      expect(pullRes.action).toBe("pulled");
      if (pullRes.action === "pulled") {
        phoneState = pullRes.state;
      }
      expect(listEntries(phoneDb).length).toBe(3);
      expect(getBalanceSheet(phoneDb, "2026-04-30").netWorth).toBe(283200);

      // 6. Concurrent offline edits on BOTH phone and Docker server
      postIntent(phoneDb, {
        type: "EXPENSE",
        entryDate: "2026-04-04",
        description: "Offline subway",
        paymentAccountId: "cash",
        expenseAccountId: "expense-01",
        amountMinor: 500,
      });
      postIntent(serverDb, {
        type: "INCOME",
        entryDate: "2026-04-05",
        description: "MCP salary bonus",
        receiptAccountId: "cash",
        incomeAccountId: "income",
        amountMinor: 100000,
      });

      const conflictRes = await syncLedger({ db: phoneDb, driver, state: phoneState, strategy: "auto" });
      expect(conflictRes.action).toBe("conflict");
      if (conflictRes.action === "conflict") {
        expect(conflictRes.conflict.localOnlyCount).toBe(1);
        expect(conflictRes.conflict.remoteOnlyCount).toBe(1);
        expect(conflictRes.conflict.modifiedCount).toBe(0);
        expect(conflictRes.conflict.canSafeMerge).toBe(true);
      }

      // 7. Safe intent-replay merge combines both cleanly and pushes to Docker server
      const mergeRes = await syncLedger({ db: phoneDb, driver, state: phoneState, strategy: "merge" });
      expect(mergeRes.action).toBe("merged");
      if (mergeRes.action === "merged") {
        expect(mergeRes.replayedCount).toBe(1);
        phoneState = mergeRes.state;
      }
      const expectedNet = 300000 - 4800 - 12000 - 500 + 100000;
      expect(listEntries(phoneDb).length).toBe(5);
      expect(listEntries(serverDb).length).toBe(5);
      expect(getBalanceSheet(phoneDb, "2026-04-30").netWorth).toBe(expectedNet);
      expect(getBalanceSheet(serverDb, "2026-04-30").netWorth).toBe(expectedNet);

      // 8. Brand-new second phone pulls the full merged ledger from Docker server
      const phone2Db = freshMinimalDb();
      const pull2 = await syncLedger({
        db: phone2Db,
        driver,
        state: { deviceId: "android-phone-2", lastSyncedRevision: 0, lastSyncedSha256: null },
      });
      expect(pull2.action).toBe("pulled");
      expect(listEntries(phone2Db).length).toBe(5);
      expect(listAccounts(phone2Db).some((a) => a.id === "cash")).toBe(true);
      expect(getBalanceSheet(phone2Db, "2026-04-30").netWorth).toBe(expectedNet);
      phone2Db.$client.close();
    } finally {
      server.stop(true);
      serverDb.$client.close();
      phoneDb.$client.close();
    }
  });

  it("Topaz Server driver surfaces a clear error when a gateway returns HTML (e.g. Cloudflare Access login page)", async () => {
    const driver = createTopazServerDriver({
      url: "https://topaz.example.com",
      token: "tok",
      http: async () => ({
        status: 200,
        text: "<!DOCTYPE html><html><title>Sign in · Cloudflare Access</title></html>",
      }),
    });
    await expect(driver.testConnection()).rejects.toThrow(/Cloudflare Zero Trust/i);
  });
});
