import { describe, expect, it } from "vitest";
import React from "react";

import { readOptions, SelectGroup, SelectItem, SelectLabel, SelectSeparator } from "./SearchSelect";

/**
 * SearchSelect gets its options by reading children rather than mounting them,
 * so a shape this reader misses becomes a silently short list — an option the
 * user can no longer pick, with no error anywhere.
 */

const item = (value: string, label: React.ReactNode, props: Record<string, unknown> = {}) =>
  React.createElement(SelectItem, { key: value, value, ...props }, label);

describe("readOptions", () => {
  it("reads a plain list of items", () => {
    const options = readOptions([item("all", "All"), item("active", "Active")]);
    expect(options.map((o) => o.value)).toEqual(["all", "active"]);
    expect(options.map((o) => o.text)).toEqual(["All", "Active"]);
  });

  it("reads options built by .map() over data, the common case", () => {
    const products = [
      { id: 4, name: "Pant" },
      { id: 7, name: "Full Shirt" },
    ];
    const options = readOptions([item("all", "All products"), products.map((p) => item(String(p.id), p.name))]);
    expect(options.map((o) => o.text)).toEqual(["All products", "Pant", "Full Shirt"]);
  });

  it("looks through a wrapper element to the items inside it", () => {
    const options = readOptions(React.createElement(React.Fragment, null, item("a", "A"), item("b", "B")));
    expect(options).toHaveLength(2);
  });

  it("takes the label text out of a styled option and keeps the node", () => {
    const label = React.createElement(
      "span",
      { className: "inline-flex" },
      React.createElement("svg", null),
      " Kaaja / button work",
    );
    const [option] = readOptions([item("kaaja", label)]);
    expect(option.text).toContain("Kaaja / button work");
    expect(option.node).toBe(label);
  });

  it("skips a falsy conditional option rather than counting it", () => {
    const canVoid = false;
    const options = readOptions([item("draft", "Draft"), canVoid && item("void", "Void")]);
    expect(options.map((o) => o.value)).toEqual(["draft"]);
  });

  it("carries a group's label onto the items under it", () => {
    const options = readOptions([
      React.createElement(SelectGroup, { key: "g" }, React.createElement(SelectLabel, null, "Tailors"), item("4", "Ramasamy")),
    ]);
    expect(options[0].group).toBe("Tailors");
    expect(options[0].value).toBe("4");
  });

  it("keeps disabled and keywords, and ignores separators", () => {
    const options = readOptions([
      item("x", "Closed", { disabled: true, keywords: "done finished" }),
      React.createElement(SelectSeparator, { key: "s" }),
    ]);
    expect(options).toHaveLength(1);
    expect(options[0].disabled).toBe(true);
    expect(options[0].keywords).toBe("done finished");
  });
});
