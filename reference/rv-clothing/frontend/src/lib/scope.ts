import { HUBS, matchLength, type HubKey } from "@/lib/hubs";

export const SCOPE_KEYS = ["location_id", "school_id"] as const;
export type ScopeKey = (typeof SCOPE_KEYS)[number];
export type WorkingScope = Record<ScopeKey, string>;
export const EMPTY_SCOPE: WorkingScope = { location_id: "", school_id: "" };
export const SCOPED_MODULES: readonly HubKey[] = ["inventory", "production", "sales"];

/** Match the owning hub, including tabs whose implementation lives in another directory. */
export function isScopedPath(pathname: string): boolean {
  const path = pathname.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
  let owner: HubKey | undefined;
  let length = -1;
  for (const hub of Object.values(HUBS)) {
    for (const url of [...(hub.paths ?? []), ...hub.tabs.flatMap((tab) => [tab.url, ...(tab.also ?? [])])]) {
      const match = matchLength(url, path);
      if (match > length) { length = match; owner = hub.key; }
    }
  }
  return owner !== undefined && SCOPED_MODULES.includes(owner);
}

export function scopeValue(value: unknown): string {
  return typeof value === "string" && /^[1-9]\d*$/.test(value) ? value : "";
}
