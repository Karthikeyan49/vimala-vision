import { describe, expect, it } from "vitest";
import { SHEET_CAPACITY, chunk, counterSheetDocument, encodeCostCode, esc, expandCopies, labelHtml, labelsDocument, type LabelData } from "@/lib/barcode/labels";

const label = (over: Partial<LabelData> = {}): LabelData => ({ business: "RV Clothing", title: "Vidya Vikas shirt", detail: "Size 30", school: "Vidya Vikas", price: 450, barcode: "2000000000017", ...over });
const count = (html: string, needle: string) => html.split(needle).length - 1;

describe("cost code encoding", () => {
  it("encodes rounded whole-rupee costs positionally using 10 unique letters", () => {
    expect(encodeCostCode(348, "ABCDEFGHIJ")).toBe("DEI");
    expect(encodeCostCode(348.6, "abcdefghij")).toBe("DEJ");
    expect(encodeCostCode(0, "RVCLOTHING")).toBe("R");
    expect(encodeCostCode(240, "RVCLOTHING")).toBe("COR");
  });

  it("drops empty, invalid, duplicate-letter, negative, or missing inputs cleanly", () => {
    expect(encodeCostCode(348, "")).toBeNull();
    expect(encodeCostCode(348, "SHORT")).toBeNull();
    expect(encodeCostCode(348, "AABCDEFGHJ")).toBeNull();
    expect(encodeCostCode(348, "1234567890")).toBeNull();
    expect(encodeCostCode(-10, "ABCDEFGHIJ")).toBeNull();
    expect(encodeCostCode(null, "ABCDEFGHIJ")).toBeNull();
    expect(encodeCostCode(undefined, "ABCDEFGHIJ")).toBeNull();
  });
});

describe("copies and pages", () => {
  it("repeats each row by its copies and drops zero", () => {
    const out = expandCopies([{ copies: 2, id: "a" }, { copies: 0, id: "b" }, { copies: 3.9, id: "c" }, { copies: -1, id: "d" }]);
    expect(out.map((e) => e.id)).toEqual(["a", "a", "c", "c", "c"]);
  });

  it("cuts a list into sheets", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 3)).toEqual([]);
    expect(SHEET_CAPACITY).toBe(65);
  });
});

describe("label markup", () => {
  it("shows business, item, size, school, price, the barcode and its digits", () => {
    const html = labelHtml(label(), "38x25");
    for (const t of ["RV Clothing", "Vidya Vikas shirt", "Size 30", "₹450", "2000000000017"]) expect(html).toContain(t);
    expect(html).toContain("<svg");
  });

  it("leaves out the price when there is none and does not draw a barcode it cannot", () => {
    expect(labelHtml(label({ price: null }), "38x25")).not.toContain("class=\"price\"");
    expect(labelHtml(label({ barcode: "बारकोड" }), "38x25")).not.toContain("<svg");
  });

  it("shows receipt design no, supplier code and encoded cost code without dropping the barcode across layouts", () => {
    const htmlSingle = labelHtml(label({ title: "White Formal Shirt", designNo: "DN-402", supplierCode: "KMR", costCode: "DEI" }), "38x25");
    expect(htmlSingle).toContain("White Formal Shirt");
    expect(htmlSingle).toContain("D:DN-402");
    expect(htmlSingle).toContain("KMR");
    expect(htmlSingle).toContain("DEI");
    expect(htmlSingle).toContain("class=\"extras\"");
    expect(htmlSingle).toContain("<svg");

    const plain = labelHtml(label(), "38x25");
    expect(plain).not.toContain("class=\"extras\"");

    const twoUp38 = labelsDocument([
      label({ designNo: "D1", supplierCode: "SUP1", costCode: "DEI" }),
      label({ designNo: "D2", supplierCode: "SUP2", costCode: "EFJ" }),
    ], "2x38x25");
    expect(count(twoUp38, "class=\"extras\"")).toBe(2);
    expect(count(twoUp38, "<svg")).toBe(2);

    const twoUp50 = labelsDocument([
      label({ designNo: "<A&B>", supplierCode: "SUP", costCode: "ABC" }),
    ], "2x50x25");
    expect(twoUp50).toContain("D:&lt;A&amp;B&gt;");
    expect(twoUp50).toContain("class=\"extras\"");
  });

  it("escapes what was typed", () => {
    const html = labelHtml(label({ title: "<img src=x onerror=alert(1)>" }), "50x25");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(esc("a&b\"c")).toBe("a&amp;b&quot;c");
  });

  it("renders roll Lot, Shade and Width when present without shrinking the barcode, and omits blank ones", () => {
    const rollAll = label({
      title: "Raymond PV Suiting",
      detail: "Roll RL-00042 · 50 m",
      school: null,
      price: null,
      barcode: "RL-00042",
      lot: "MILL-88",
      shade: "Navy",
      width: "58 in",
    });

    const html38 = labelHtml(rollAll, "38x25");
    expect(html38).toContain("class=\"specs\"");
    expect(html38).toContain("<span>Lot: MILL-88</span>");
    expect(html38).toContain("<span>Shade: Navy</span>");
    expect(html38).toContain("<span>Width: 58 in</span>");
    expect(html38).toContain("height:7.5mm");
    expect(html38).toContain("Roll RL-00042 · 50 m");

    const html50 = labelHtml(rollAll, "50x25");
    expect(html50).toContain("height:8.5mm");
    expect(html50).toContain("<span>Lot: MILL-88</span>");

    const htmlA4 = labelHtml(rollAll, "a4-65");
    expect(htmlA4).toContain("height:6.5mm");
    expect(htmlA4).toContain("<span>Width: 58 in</span>");

    const rollSome = labelHtml({ ...rollAll, lot: "  ", shade: "Sky <Blue>", width: null }, "38x25");
    expect(rollSome).toContain("class=\"specs\"");
    expect(rollSome).not.toContain("Lot:");
    expect(rollSome).toContain("<span>Shade: Sky &lt;Blue&gt;</span>");
    expect(rollSome).not.toContain("Width:");
    expect(rollSome).toContain("height:7.5mm");

    const rollNone = labelHtml({ ...rollAll, lot: null, shade: "", width: undefined }, "38x25");
    expect(rollNone).not.toContain("class=\"specs\"");
    expect(rollNone).not.toContain("Lot:");
    expect(rollNone).not.toContain("Shade:");
    expect(rollNone).not.toContain("Width:");
    expect(rollNone).toContain("height:7.5mm");
  });
});

describe("documents", () => {
  it("makes one page per label on a roll printer, sized to the label", () => {
    const html = labelsDocument([label(), label(), label()], "38x25");
    expect(count(html, "<div class=\"lb\">")).toBe(3);
    expect(html).toContain("@page { size: 38mm 25mm; margin: 0; }");
    expect(labelsDocument([label()], "50x25")).toContain("size: 50mm 25mm");
  });

  it("builds two-across roll rows with gap, page size and empty slot for odd counts", () => {
    const html38 = labelsDocument([label(), label(), label()], "2x38x25");
    expect(html38).toContain("@page { size: 78mm 25mm; margin: 0; }");
    expect(html38).toContain("grid-template-columns: 38mm 38mm; column-gap: 2mm;");
    expect(count(html38, "<div class=\"row2\">")).toBe(2);
    expect(count(html38, "<div class=\"lb\">")).toBe(3);
    expect(count(html38, "<div class=\"lb lb-empty\"")).toBe(1);

    const html50 = labelsDocument([label(), label(), label(), label()], "2x50x25");
    expect(html50).toContain("@page { size: 102mm 25mm; margin: 0; }");
    expect(count(html50, "<div class=\"row2\">")).toBe(2);
    expect(count(html50, "<div class=\"lb\">")).toBe(4);
    expect(html50).not.toContain("<div class=\"lb lb-empty\"");
  });

  it("puts 65 labels on an A4 sheet and starts another after that", () => {
    const sixtyFive = Array.from({ length: 65 }, () => label());
    expect(count(labelsDocument(sixtyFive, "a4-65"), "<section class=\"sheet\">")).toBe(1);
    expect(count(labelsDocument([...sixtyFive, label()], "a4-65"), "<section class=\"sheet\">")).toBe(2);
    expect(labelsDocument([label()], "a4-65")).toContain("size: A4");
  });

  it("builds the counter sheet with every tier and its rate", () => {
    const html = counterSheetDocument([
      { name: "Bed", cells: [{ caption: "Basic", price: 1800, barcode: "2000000000017" }, { caption: "Premium", price: 3900, barcode: null }] },
    ], "RV Clothing");
    expect(html).toContain("Bed");
    expect(html).toContain("₹1,800");
    expect(html).toContain("₹3,900");
    expect(html).toContain("2000000000017");
    expect(html).toContain("No barcode yet");
    expect(count(html, "<svg")).toBe(1);
  });
});
