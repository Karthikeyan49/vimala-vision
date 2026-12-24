import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toggleCare } from "@/pages/catalog/ItemForm";
import { seasonChoices } from "@/pages/catalog/itemSuggestions";
import { SuggestSelect, type Suggestion } from "./SuggestSelect";

afterEach(cleanup);
beforeEach(() => { Element.prototype.scrollIntoView = vi.fn(); });

const SEARCH = "Search, or type a new one…";

function Field({ start = "", used = [], suggestions = [], ...rest }: { what?: string; start?: string; used?: string[]; suggestions?: Suggestion[]; clearable?: boolean; maxLength?: number; clean?: (v: string) => string }) {
  const [value, setValue] = useState(start);
  return (
    <>
      <SuggestSelect aria-label="Category" value={value} onChange={setValue} used={used} suggestions={suggestions} {...rest} />
      <output data-testid="value">{value}</output>
    </>
  );
}
const open = () => fireEvent.click(screen.getByRole("combobox", { name: "Category" }));
const type = (text: string) => fireEvent.change(screen.getByPlaceholderText(SEARCH), { target: { value: text } });
const names = () => screen.queryAllByRole("option").map((o) => o.textContent?.trim());
const value = () => screen.getByTestId("value").textContent;

describe("SuggestSelect — the app's own dropdown for free text with suggestions", () => {
  it("lists saved values first, then suggestions, without repeating one", () => {
    render(<Field used={["Twill", "Shirt"]} suggestions={["shirt", "Blazer"]} />);
    open();
    expect(names()).toEqual(["Twill", "Shirt", "Blazer"]);
    expect(screen.getByText("Used before")).toBeTruthy();
    expect(screen.getByText("Suggestions")).toBeTruthy();
  });

  it("narrows as you type and takes the one picked", () => {
    render(<Field used={["Shirt", "Shirting", "Trouser"]} />);
    open();
    type("shirt");
    expect(names()).toEqual(["Shirt", "Shirting"]);
    fireEvent.click(screen.getByRole("option", { name: "Shirting" }));
    expect(value()).toBe("Shirting");
  });

  it("lets a value that is not listed be used", () => {
    render(<Field what="category" used={["Shirt"]} />);
    open();
    type("Lab coat");
    fireEvent.click(screen.getByRole("button", { name: "New category “Lab coat”" }));
    expect(value()).toBe("Lab coat");
    expect(screen.getByRole("combobox", { name: "Category" }).textContent).toContain("Lab coat");
  });

  it("offers no second spelling of a value that exists, and cuts a new one to the limit", () => {
    render(<Field what="colour" used={["Shirt"]} maxLength={5} />);
    open();
    type("SHIRT");
    expect(names()).toEqual(["Shirt"]);
    type("Pinafore");
    fireEvent.click(screen.getByRole("button", { name: "New colour “Pinaf”" }));
    expect(value()).toBe("Pinaf");
  });

  it("empties an optional field, but not a required one", () => {
    render(<Field start="Shirt" used={["Shirt"]} />);
    open();
    fireEvent.click(screen.getByRole("option", { name: "Clear — leave empty" }));
    expect(value()).toBe("");
    cleanup();
    render(<Field start="Shirt" used={["Shirt"]} clearable={false} />);
    open();
    expect(screen.queryByRole("option", { name: "Clear — leave empty" })).toBeNull();
  });

  it("finds a code by what it covers, and keeps a typed code to digits", () => {
    const digits = (v: string) => (/^[\d\s]*$/.test(v) ? v.replace(/\D/g, "") : "");
    render(<Field suggestions={[{ value: "6205", hint: "Men's shirts" }, { value: "9404", hint: "Mattresses" }]} clean={digits} />);
    open();
    type("shirt");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByRole("option").textContent).toContain("6205");
    type("61 09");
    fireEvent.click(screen.getByRole("button", { name: "New value “6109”" }));
    expect(value()).toBe("6109");
  });
});

describe("Item form helpers", () => {
  it("adds a wash-care phrase once and takes it out again", () => {
    expect(toggleCare("", "Do not bleach")).toBe("Do not bleach");
    expect(toggleCare("Hand wash, Do not bleach", "do not bleach")).toBe("Hand wash");
    expect(toggleCare("Keep away from fire", "Warm iron")).toBe("Keep away from fire, Warm iron");
  });

  it("offers the school year under way and the two after it", () => {
    expect(seasonChoices(new Date(2026, 11, 3)).slice(0, 3)).toEqual(["2026-27", "2027-28", "2028-29"]);
    expect(seasonChoices(new Date(2027, 1, 1))[0]).toBe("2026-27");
    expect(seasonChoices(new Date(2027, 3, 1))[0]).toBe("2027-28");
  });
});

describe("No browser suggestion lists", () => {
  it("no screen uses <datalist>, which draws its own box away from the field", () => {
    const sources = import.meta.glob("/src/**/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    const offenders = Object.entries(sources)
      .filter(([path]) => !path.includes(".test.") && !path.endsWith("/SuggestSelect.tsx"))
      .filter(([, text]) => /<datalist/.test(text))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });
});
