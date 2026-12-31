import { useLayoutEffect } from "react";
import { BUILD_MODE } from "./runtime";

export const USE_HASH_ROUTING = BUILD_MODE === "demo";

export function currentRoute(): string {
  if (USE_HASH_ROUTING) {
    const hash = location.hash.replace(/^#/, "");
    return hash.startsWith("/") ? hash : "/";
  }
  return location.pathname + location.search;
}

export type ScrollMode = "top" | "preserve" | "sticky";
export type NavigateOptions = {
  replace?: boolean;
  scroll?: ScrollMode;
  stickyTop?: number;
};

type NavState = {
  navId: string;
  internal?: boolean;
};

const SCROLL_PREFIX = "topaz.scroll.";
const SCROLL_KEYS_KEY = "topaz.scroll.keys";
const MAX_SCROLL_ENTRIES = 60;

let counter = 0;
function nextNavId() {
  counter += 1;
  return `${Date.now().toString(36)}-${counter.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function initScrollRestoration() {
  if (typeof window === "undefined") return;
  if ("scrollRestoration" in history) {
    history.scrollRestoration = "manual";
  }
  const state = history.state as Partial<NavState> | null;
  if (!state || typeof state.navId !== "string") {
    history.replaceState({ ...(state ?? {}), navId: nextNavId() } satisfies NavState, "");
  }
}

export function currentNavId(): string {
  const state = history.state as Partial<NavState> | null;
  if (state && typeof state.navId === "string") return state.navId;
  const id = nextNavId();
  history.replaceState({ ...(state ?? {}), navId: id } satisfies NavState, "");
  return id;
}

export function isInternalEntry(): boolean {
  const state = history.state as Partial<NavState> | null;
  return Boolean(state?.internal);
}

export function saveScrollPosition(navId: string, y: number) {
  try {
    sessionStorage.setItem(SCROLL_PREFIX + navId, String(Math.max(0, Math.round(y))));
    const raw = sessionStorage.getItem(SCROLL_KEYS_KEY);
    const list: string[] = raw ? JSON.parse(raw) : [];
    const filtered = list.filter((k) => k !== navId);
    filtered.push(navId);
    while (filtered.length > MAX_SCROLL_ENTRIES) {
      const oldest = filtered.shift();
      if (oldest) sessionStorage.removeItem(SCROLL_PREFIX + oldest);
    }
    sessionStorage.setItem(SCROLL_KEYS_KEY, JSON.stringify(filtered));
  } catch {
    // Ignore storage errors in private browsing modes.
  }
}

export function readScrollPosition(navId: string): number | undefined {
  try {
    const raw = sessionStorage.getItem(SCROLL_PREFIX + navId);
    if (raw === null) return undefined;
    const val = Number(raw);
    return Number.isFinite(val) && val >= 0 ? val : undefined;
  } catch {
    return undefined;
  }
}

export type PendingScroll =
  | { kind: "top" }
  | { kind: "sticky"; stickyTop: number }
  | { kind: "restore"; navId: string }
  | null;

export function applyNavigation(url: string, opts: NavigateOptions = {}): { navId: string; pending: PendingScroll } {
  const { replace = false, scroll = "top", stickyTop = 0 } = opts;
  const prevId = currentNavId();
  saveScrollPosition(prevId, window.scrollY);

  const targetUrl = USE_HASH_ROUTING ? `#${url.startsWith("/") ? url : "/" + url}` : url;
  let navId = prevId;
  if (replace) {
    const state = (history.state as Partial<NavState> | null) ?? {};
    history.replaceState({ ...state, navId: prevId } satisfies NavState, "", targetUrl);
  } else {
    navId = nextNavId();
    history.pushState({ navId, internal: true } satisfies NavState, "", targetUrl);
  }

  let pending: PendingScroll = null;
  if (scroll === "top") pending = { kind: "top" };
  else if (scroll === "sticky") pending = { kind: "sticky", stickyTop };
  return { navId, pending };
}

export function usePendingScroll(
  pending: PendingScroll,
  ready: boolean,
  onApplied: () => void,
) {
  useLayoutEffect(() => {
    if (!pending || !ready) return;
    if (pending.kind === "top") {
      window.scrollTo(0, 0);
      onApplied();
      return;
    }
    if (pending.kind === "sticky") {
      if (window.scrollY > pending.stickyTop) {
        window.scrollTo(0, Math.max(0, pending.stickyTop));
      }
      onApplied();
      return;
    }
    if (pending.kind === "restore") {
      const saved = readScrollPosition(pending.navId);
      if (saved !== undefined) {
        const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        window.scrollTo(0, Math.min(saved, maxY));
      }
      onApplied();
    }
  }, [pending, ready, onApplied]);
}
