import { beforeEach, describe, expect, it } from "vitest";
import { applyTheme, getTheme, setTheme } from "./theme";

const dark = () => document.documentElement.classList.contains("dark");

describe("theme", () => {
  beforeEach(() => { localStorage.clear(); applyTheme("/"); });

  it("is light until someone chooses dark, and is remembered", () => {
    expect(getTheme()).toBe("light");
    expect(dark()).toBe(false);
    setTheme("dark");
    expect(getTheme()).toBe("dark");
    expect(dark()).toBe(true);
    setTheme("light");
    expect(dark()).toBe(false);
  });

  it("keeps print pages white", () => {
    setTheme("dark");
    applyTheme("/print/pos-bills/1");
    expect(dark()).toBe(false);
    applyTheme("/sales/pos");
    expect(dark()).toBe(true);
  });
});
