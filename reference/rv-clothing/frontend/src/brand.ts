/**
 * Product identity for the app shell (sidebar, login, browser tab).
 *
 * The business's own name, address, GSTIN and receipt wording are data, not
 * code: they come from `useReference().business` (Settings), and every print
 * uses those.
 */
export const BRAND = {
  name: "RV Clothing",
  product: "RV Clothing",
  legalName: "RV Clothing, Karur",
  tagline: "Fabric, uniforms, shops and orders, in one place.",
  subtitle: "Purchase, stitching, stock and sales work from the same records, so what one shop does shows everywhere at once.",
  /** The logo with the name, for light and for dark backgrounds. */
  logoSrc: "/rv-logo.svg",
  logoOnDarkSrc: "/rv-logo-white.svg",
  /** The square alone: the folded sidebar, and prints when no logo is uploaded in Business Settings. */
  markSrc: "/rv-mark.svg",
  loginPicture: "/login-side.svg",
  currency: "INR",
  year: new Date().getFullYear(),
} as const;
