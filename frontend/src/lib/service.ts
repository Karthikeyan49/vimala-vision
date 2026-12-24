import { useSyncExternalStore } from "react";

/** The providers Vimala Vision serves. "" means all of them. */
export const SERVICES = ["RailWire", "BSNL", "TIC", "TCCL"] as const;
export type Service = (typeof SERVICES)[number] | "";

const KEY = "vv.service";
const listeners = new Set<() => void>();

function read(): Service {
  try {
    const v = localStorage.getItem(KEY) ?? "";
    return (SERVICES as readonly string[]).includes(v) ? (v as Service) : "";
  } catch {
    return "";
  }
}

export function setService(service: Service): void {
  try { localStorage.setItem(KEY, service); } catch { /* private window: this page only */ }
  listeners.forEach((f) => f());
}

const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };

export const useService = () => useSyncExternalStore(subscribe, read, read);
