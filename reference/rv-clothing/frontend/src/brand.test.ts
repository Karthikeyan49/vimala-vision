// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BRAND } from "@/brand";

/** The RV Clothing identity: names, and every icon the page, the manifest and the tab point at exists. */

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (file: string) => readFileSync(`${root}/${file}`, "utf8");
const inPublic = (src: string) => existsSync(`${root}/public${src}`);

describe("branding", () => {
  it("names the app RV Clothing and nothing of the projects it came from", () => {
    expect(BRAND.name).toBe("RV Clothing");
    expect(BRAND.product).toBe("RV Clothing");
    const shown = JSON.stringify(BRAND) + read("index.html") + read("public/manifest.webmanifest");
    expect(shown).not.toMatch(/Raymond|Chennis|KYK|Tailor|Diamond|mpTV|Lovable|powered by/i);
  });

  it("has the logo, the mark and the sign-in picture", () => {
    for (const src of [BRAND.logoSrc, BRAND.logoOnDarkSrc, BRAND.markSrc, BRAND.loginPicture]) expect(inPublic(src), src).toBe(true);
  });

  it("keeps for offline use only files that exist (one missing file stops the update)", () => {
    const list = /const PRECACHE = (\[[^\]]+\])/.exec(read("public/sw.js"))![1];
    const files = JSON.parse(list) as string[];
    expect(files).toContain("/index.html");
    // "/" and index.html are made by the build.
    for (const file of files.filter((f) => f !== "/" && f !== "/index.html")) expect(inPublic(file), file).toBe(true);
  });

  it("installs as RV Clothing with icons that exist, opening at / in its own window", () => {
    const manifest = JSON.parse(read("public/manifest.webmanifest"));
    expect(manifest.short_name).toBe("RV Clothing");
    expect([manifest.start_url, manifest.display]).toEqual(["/", "standalone"]);
    const icons = manifest.icons as { src: string; sizes: string; purpose: string }[];
    expect(icons.map((i) => `${i.sizes} ${i.purpose}`)).toEqual(["192x192 any", "512x512 any", "192x192 maskable", "512x512 maskable"]);
    for (const icon of icons) expect(inPublic(icon.src), icon.src).toBe(true);
  });

  it("points the browser tab and the home-screen icon at files that exist", () => {
    const html = read("index.html");
    expect(html).toContain("<title>RV Clothing</title>");
    const hrefs = [...html.matchAll(/<link[^>]+rel="(?:icon|alternate icon|apple-touch-icon|manifest)"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs.length).toBeGreaterThanOrEqual(3);
    for (const href of hrefs) expect(inPublic(href), href).toBe(true);
  });
});
