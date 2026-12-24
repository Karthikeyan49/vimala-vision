/**
 * "just now", "5 min ago", "3 hrs ago", "2 days ago" — the bell's clock.
 * Server times are shop-local "YYYY-MM-DD HH:MM:SS" or
 * "YYYY-MM-DDTHH:MM:SS"; the space form is not parsed by every browser, so it is
 * normalised first. A time in the future (an expected date) reads "just now".
 */
export function timeAgo(value: string, now: number = Date.now()): string {
  const t = new Date(value.includes("T") ? value : value.replace(" ", "T")).getTime();
  if (Number.isNaN(t)) return "";
  const mins = Math.max(0, Math.floor((now - t) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hr${hrs > 1 ? "s" : ""} ago`;
  const days = Math.floor(hrs / 24);
  return `${days} day${days > 1 ? "s" : ""} ago`;
}
