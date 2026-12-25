import { useSyncExternalStore } from "react";

/** The providers Vimala Vision serves. "" means all of them. */
export const SERVICES = ["RailWire", "BSNL", "TIC", "TCCL"] as const;
export type ServiceName = (typeof SERVICES)[number];
export type Service = ServiceName | "";

export const serviceOptions = SERVICES.map((s) => ({ value: s, label: s }));

/** What a connection's number is called: a landline number for BSNL, a user ID for the rest. */
export const userRefLabel = (service: string | null | undefined): string => (service === "BSNL" ? "Landline number" : "User ID");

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

/** The service chosen in the header. Lists and the dashboard ask the server for this service only. */
export const useService = () => useSyncExternalStore(subscribe, read, read);
