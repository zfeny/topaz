import { z } from "zod";
import { backupSnapshotSchema } from "../api";
import {
  remoteSyncMetaSchema,
  type PushSnapshotInput,
  type PushSnapshotResult,
  type RemoteSyncMeta,
  type SyncDriver,
} from "./protocol";
import type { HttpAdapter } from "./webdav";

export type TopazServerConfig = {
  url: string;
  token?: string;
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
  http?: HttpAdapter;
};

const snapshotResponseSchema = z.object({
  meta: remoteSyncMetaSchema,
  snapshot: backupSnapshotSchema,
});

const pushSuccessSchema = z.object({
  meta: remoteSyncMetaSchema,
});

const pushConflictSchema = z.object({
  error: z.string().optional(),
  remoteMeta: remoteSyncMetaSchema,
  remoteSnapshot: backupSnapshotSchema.optional(),
});

const defaultHttpAdapter: HttpAdapter = async ({ url, method, headers, body }) => {
  const res = await fetch(url, { method, headers, body });
  const text = await res.text();
  return { status: res.status, text };
};

function parseJsonOrExplain(text: string, status: number): unknown {
  const trimmed = text.trimStart();
  if (trimmed.startsWith("<!") || trimmed.toLowerCase().startsWith("<html")) {
    throw new Error(
      `Server returned HTML (HTTP ${status}) instead of JSON. If protected by Cloudflare Zero Trust or a login gateway, provide CF Access Service Token headers.`,
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Invalid JSON response from Topaz server (HTTP ${status}).`);
  }
}

export function createTopazServerDriver(config: TopazServerConfig): SyncDriver {
  const http = config.http ?? defaultHttpAdapter;
  const base = config.url.trim().replace(/\/+$/, "");

  if (!/^https?:\/\//i.test(base)) {
    throw new Error("Server URL must start with http:// or https://");
  }

  const baseHeaders: Record<string, string> = {};
  if (config.token?.trim()) {
    baseHeaders["Authorization"] = `Bearer ${config.token.trim()}`;
  }
  if (config.cfAccessClientId?.trim() && config.cfAccessClientSecret?.trim()) {
    baseHeaders["CF-Access-Client-Id"] = config.cfAccessClientId.trim();
    baseHeaders["CF-Access-Client-Secret"] = config.cfAccessClientSecret.trim();
  }

  function handleAuthAndHttpErrors(status: number, text: string, context: string): never {
    if (status === 401 || status === 403) {
      throw new Error(`Authentication failed (HTTP ${status}). Check your Topaz access token.`);
    }
    if (status === 404) {
      throw new Error(
        `Sync endpoint not found (HTTP 404). Update your Docker / Bun Topaz server to the latest version that supports /api/sync/*.`,
      );
    }
    const parsed = (() => {
      try {
        return JSON.parse(text) as { error?: string };
      } catch {
        return null;
      }
    })();
    throw new Error(parsed?.error || `${context} failed (HTTP ${status}).`);
  }

  async function fetchMeta(): Promise<RemoteSyncMeta> {
    const res = await http({
      url: `${base}/api/sync/meta`,
      method: "GET",
      headers: { ...baseHeaders },
    });
    if (res.status < 200 || res.status >= 300) {
      handleAuthAndHttpErrors(res.status, res.text, "Reading server sync status");
    }
    return remoteSyncMetaSchema.parse(parseJsonOrExplain(res.text, res.status));
  }

  return {
    kind: "topaz-server",

    async testConnection() {
      const meta = await fetchMeta();
      return {
        serverVersion: meta.serverVersion,
        entryCount: meta.entryCount,
      };
    },

    async readRemoteMeta() {
      return fetchMeta();
    },

    async readRemoteSnapshot() {
      const res = await http({
        url: `${base}/api/sync/snapshot`,
        method: "GET",
        headers: { ...baseHeaders },
      });
      if (res.status < 200 || res.status >= 300) {
        handleAuthAndHttpErrors(res.status, res.text, "Downloading server ledger");
      }
      const parsed = snapshotResponseSchema.parse(parseJsonOrExplain(res.text, res.status));
      return { meta: parsed.meta, snapshot: parsed.snapshot };
    },

    async pushSnapshot(input: PushSnapshotInput): Promise<PushSnapshotResult> {
      const res = await http({
        url: `${base}/api/sync/push`,
        method: "POST",
        headers: {
          ...baseHeaders,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          expectedBaseSha256: input.expectedBaseSha256,
          force: input.force,
          deviceId: input.deviceId,
          snapshot: input.snapshot,
        }),
      });
      if (res.status === 409) {
        const conflictBody = pushConflictSchema.parse(parseJsonOrExplain(res.text, res.status));
        return {
          ok: false,
          conflict: true,
          remoteMeta: conflictBody.remoteMeta,
          remoteSnapshot: conflictBody.remoteSnapshot,
        };
      }
      if (res.status < 200 || res.status >= 300) {
        handleAuthAndHttpErrors(res.status, res.text, "Pushing ledger to server");
      }
      const okBody = pushSuccessSchema.parse(parseJsonOrExplain(res.text, res.status));
      return { ok: true, meta: okBody.meta };
    },
  };
}
