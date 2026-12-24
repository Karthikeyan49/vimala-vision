import { describe, expect, it } from "vitest";
import React from "react";

import {
  readOptions,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
} from "./SearchSelect";

/**
 * Every dropdown in the app now gets its options by having its children read
 * rather than mounted, so a shape this reader misses becomes a silently short
 * list — an option the user can no longer pick, with no error anywhere. These
 * cover the shapes the codebase actually writes.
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
    const hubs = [
      { id: 4, name: "Sholinghur" },
      { id: 7, name: "Arakkonam" },
    ];
    const options = readOptions([
      item("all", "All hubs"),
      hubs.map((h) => item(String(h.id), h.name)),
    ]);
    expect(options.map((o) => o.text)).toEqual(["All hubs", "Sholinghur", "Arakkonam"]);
  });

  it("looks through a wrapper element to the items inside it", () => {
    const options = readOptions(
      React.createElement(React.Fragment, null, item("a", "A"), item("b", "B")),
    );
    expect(options).toHaveLength(2);
  });

  it("takes the label text out of a styled option", () => {
    // OperatorDues writes its options as an icon plus text inside a span.
    const label = React.createElement(
      "span",
      { className: "inline-flex" },
      React.createElement("svg", null),
      " A replacement box",
    );
    const [option] = readOptions([item("swap", label)]);
    expect(option.text).toContain("A replacement box");
    // The original node is kept so the icon still renders in the list.
    expect(option.node).toBe(label);
  });

  it("skips a falsy conditional option rather than counting it", () => {
    const canVoid = false;
    const options = readOptions([item("draft", "Draft"), canVoid && item("void", "Void")]);
    expect(options.map((o) => o.value)).toEqual(["draft"]);
  });

  it("carries a group's label onto the items under it", () => {
    const options = readOptions([
      React.createElement(
        SelectGroup,
        { key: "g" },
        React.createElement(SelectLabel, null, "Hubs"),
        item("4", "Sholinghur"),
      ),
    ]);
    expect(options[0].group).toBe("Hubs");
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

  it("matches on keywords as well as the visible label", () => {
    // A hub should be findable by its code even though only the name is shown.
    const options = readOptions([item("4", "Sholinghur", { keywords: "HUB-004" })]);
    const hit = options.filter((o) =>
      `${o.text} ${o.keywords}`.toLowerCase().includes("hub-004"),
    );
    expect(hit).toHaveLength(1);
  });
});
