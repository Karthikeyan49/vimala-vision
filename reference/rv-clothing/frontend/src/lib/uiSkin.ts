/**
 * The enterprise look (styles/enterprise.css) is switched on by `<html data-ui="enterprise">`
 * — the diamond-fencing switch.
 *
 * It is for the ERP screens only: the phone apps (lib/phoneApps.ts) and the sign-in page keep
 * the soft phone look, so the attribute is taken off there.
 */
const PHONE_APPS = /^\/(staff-app|unit-app|stall-app|login)(\/|$)/;

export function applySkin(pathname: string): void {
  const html = document.documentElement;
  if (PHONE_APPS.test(pathname)) delete html.dataset.ui;
  else html.dataset.ui = "enterprise";
}
