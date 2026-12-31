import { backupSnapshotSchema } from "../api";
import { decryptSyncPayload, encryptSyncPayload, isEncryptedEnvelope } from "./crypto";
import {
  syncManifestSchema,
  type PushSnapshotInput,
  type PushSnapshotResult,
  type RemoteSyncMeta,
  type SyncDriver,
  type SyncManifest,
} from "./protocol";

export type HttpRequest = {
  url: string;
  method: string;
  headers?: Record<string, string>;
  body?: string;
};

export type HttpResponse = {
  status: number;
  text: string;
};

export type HttpAdapter = (req: HttpRequest) => Promise<HttpResponse>;

export type WebDavConfig = {
  url: string;
  username: string;
  password: string;
  directory?: string;
  passphrase?: string;
  http?: HttpAdapter;
};

function encodeBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

const defaultHttpAdapter: HttpAdapter = async ({ url, method, headers, body }) => {
  const res = await fetch(url, { method, headers, body });
  const text = await res.text();
  return { status: res.status, text };
};

function manifestToMeta(manifest: SyncManifest): RemoteSyncMeta {
  return {
    revision: manifest.revision,
    snapshotSha256: manifest.snapshotSha256,
    updatedAt: manifest.updatedAt,
    deviceId: manifest.deviceId,
    entryCount: manifest.entryCount,
    isEmpty: false,
  };
}

export function createWebDavDriver(config: WebDavConfig): SyncDriver {
  const http = config.http ?? defaultHttpAdapter;
  const base = config.url.replace(/\/+$/, "");
  const dirName = (config.directory ?? "topaz-sync").replace(/^\/+|\/+$/g, "");
  const dirUrl = dirName ? `${base}/${dirName}` : base;

  const authHeader: Record<string, string> =
    config.username || config.password
      ? { Authorization: `Basic ${encodeBase64Utf8(`${config.username}:${config.password}`)}` }
      : {};

  const fileUrl = (name: string) => `${dirUrl}/${name}`;

  async function ensureDirectory() {
    if (!dirName) return;
    const res = await http({
      url: `${dirUrl}/`,
      method: "MKCOL",
      headers: { ...authHeader },
    });
    // 201 Created, 405 Method Not Allowed (already exists), 301/302/409 (some servers return 409/405 when dir exists)
    if (res.status === 401 || res.status === 403) {
      throw new Error(`WebDAV authentication failed (HTTP ${res.status}).`);
    }
    if (res.status >= 400 && res.status !== 405 && res.status !== 409) {
      throw new Error(`WebDAV MKCOL failed (HTTP ${res.status}): ${res.text.slice(0, 160)}`);
    }
  }

  async function atomicPut(filename: string, content: string, contentType: string) {
    const tmpName = `${filename}.tmp-${Date.now().toString(36)}`;
    const tmpUrl = fileUrl(tmpName);
    const finalUrl = fileUrl(filename);

    const putTmp = await http({
      url: tmpUrl,
      method: "PUT",
      headers: { ...authHeader, "Content-Type": contentType },
      body: content,
    });
    if (putTmp.status === 401 || putTmp.status === 403) {
      throw new Error(`WebDAV authentication failed (HTTP ${putTmp.status}).`);
    }
    if (putTmp.status < 200 || putTmp.status >= 300) {
      throw new Error(`WebDAV PUT failed (HTTP ${putTmp.status}): ${putTmp.text.slice(0, 160)}`);
    }

    const move = await http({
      url: tmpUrl,
      method: "MOVE",
      headers: {
        ...authHeader,
        Destination: finalUrl,
        Overwrite: "T",
      },
    });
    if (move.status >= 200 && move.status < 300) return;

    // Some WebDAV providers reject cross-scheme Destination or MOVE; fall back to direct PUT and clean up tmp
    const directPut = await http({
      url: finalUrl,
      method: "PUT",
      headers: { ...authHeader, "Content-Type": contentType },
      body: content,
    });
    void http({ url: tmpUrl, method: "DELETE", headers: { ...authHeader } }).catch(() => {});
    if (directPut.status < 200 || directPut.status >= 300) {
      throw new Error(`WebDAV PUT fallback failed (HTTP ${directPut.status}): ${directPut.text.slice(0, 160)}`);
    }
  }

  async function readManifest(): Promise<SyncManifest | null> {
    const res = await http({
      url: fileUrl("manifest.json"),
      method: "GET",
      headers: { ...authHeader },
    });
    if (res.status === 404) return null;
    if (res.status === 401 || res.status === 403) {
      throw new Error(`WebDAV authentication failed (HTTP ${res.status}).`);
    }
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Failed to read WebDAV manifest (HTTP ${res.status}).`);
    }
    return syncManifestSchema.parse(JSON.parse(res.text));
  }

  return {
    kind: "webdav",

    async testConnection() {
      const res = await http({
        url: `${base}/`,
        method: "PROPFIND",
        headers: { ...authHeader, Depth: "0" },
      });
      if (res.status === 401 || res.status === 403) {
        throw new Error(`WebDAV authentication failed (HTTP ${res.status}).`);
      }
      // Accept 207 Multi-Status, 200 OK, or 405 if server doesn't support PROPFIND on root
      if (res.status >= 400 && res.status !== 405) {
        throw new Error(`WebDAV connection failed (HTTP ${res.status}).`);
      }
      await ensureDirectory();
      const manifest = await readManifest().catch(() => null);
      return manifest ? { entryCount: manifest.entryCount } : undefined;
    },

    async readRemoteMeta() {
      const manifest = await readManifest();
      return manifest ? manifestToMeta(manifest) : null;
    },

    async readRemoteSnapshot() {
      const passphrase = config.passphrase ?? "";
      const manifest = await readManifest();
      if (!manifest) return null;
      const res = await http({
        url: fileUrl("snapshot.enc.json"),
        method: "GET",
        headers: { ...authHeader },
      });
      if (res.status === 404) {
        throw new Error("Remote manifest exists but encrypted snapshot file is missing.");
      }
      if (res.status === 401 || res.status === 403) {
        throw new Error(`WebDAV authentication failed (HTTP ${res.status}).`);
      }
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`Failed to read WebDAV snapshot (HTTP ${res.status}).`);
      }
      const parsedEnvelope = JSON.parse(res.text);
      if (!isEncryptedEnvelope(parsedEnvelope)) {
        throw new Error("Remote snapshot is not a valid Topaz encrypted envelope.");
      }
      const decrypted = await decryptSyncPayload(parsedEnvelope, passphrase);
      const snapshot = backupSnapshotSchema.parse(JSON.parse(decrypted));
      return { meta: manifestToMeta(manifest), snapshot };
    },

    async pushSnapshot(input: PushSnapshotInput): Promise<PushSnapshotResult> {
      const passphrase = config.passphrase ?? "";
      if (!input.force) {
        const latest = await readManifest();
        if (latest && latest.snapshotSha256 !== input.expectedBaseSha256) {
          return {
            ok: false,
            conflict: true,
            remoteMeta: manifestToMeta(latest),
          };
        }
      }
      const updatedAt = new Date().toISOString();
      const envelope = await encryptSyncPayload(JSON.stringify(input.snapshot), passphrase);
      const manifest: SyncManifest = {
        version: 1,
        revision: Math.max(1, input.nextRevision),
        deviceId: input.deviceId,
        updatedAt,
        snapshotSha256: input.snapshotSha256,
        entryCount: input.snapshot.entries.length,
        encrypted: true,
      };
      await ensureDirectory();
      // Always upload snapshot BEFORE manifest so readers never see a manifest pointing to a missing/stale snapshot
      await atomicPut("snapshot.enc.json", JSON.stringify(envelope), "application/json");
      await atomicPut("manifest.json", JSON.stringify(manifest, null, 2), "application/json");
      return { ok: true, meta: manifestToMeta(manifest) };
    },
  };
}
