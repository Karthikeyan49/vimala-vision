/**
 * The enterprise look (styles/enterprise.css) is switched on by `<html data-ui="enterprise">`.
 * It is for the office screens only: the technician phone app and the sign-in page keep the soft look.
 */
const SOFT = /^\/(tech|login)(\/|$)/;

export function applySkin(pathname: string): void {
  const html = document.documentElement;
  if (SOFT.test(pathname)) delete html.dataset.ui;
  else html.dataset.ui = "enterprise";
}
