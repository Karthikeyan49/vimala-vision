/**
 * The edit lock (backend helpers/EditVersion.php): a form sends back the `version` of the record it loaded, and a
 * save made after someone else saved is refused with "changed by someone else — reload". This reads the version from
 * whatever row the form was opened with, so a form state that copies only some fields can still carry it.
 */
export function versionOf(record: unknown): number | undefined {
  const v = (record as { version?: unknown } | null | undefined)?.version;
  if (typeof v === "number") return v;
  if (typeof v === "string" && /^\d+$/.test(v)) return Number(v);
  return undefined;
}

/** Per-key versions for a keyed set (Tally ledger names, settings): { key: version }. */
export type VersionMap = Record<string, number>;
