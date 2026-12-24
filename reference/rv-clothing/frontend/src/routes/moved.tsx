import { lazy } from "react";
import type { RouteDef } from "./types";

const MovedPage = lazy(() => import("@/pages/MovedPage"));

/**
 * The old Master Data addresses. Those pages now sit in the module that owns them (src/lib/hubs.ts);
 * these keep bookmarks, printed guides and old links working by sending the browser on, query
 * string and all. /party?open=ID opens a contact as a customer or a vendor, whichever it is.
 */
export const routes: RouteDef[] = [
  "/masters", "/masters/items", "/masters/locations", "/masters/schools", "/masters/prices",
  "/masters/sets", "/masters/students", "/masters/staff", "/masters/contacts", "/party",
].map((path) => ({ path, element: MovedPage }));
