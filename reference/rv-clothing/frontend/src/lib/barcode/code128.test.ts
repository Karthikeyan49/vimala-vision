import { describe, expect, it } from "vitest";
import {
  CODE_C, PATTERNS, START_B, START_C, STOP,
  bars, canEncode, checksum, code128Svg, decode128, ean13CheckDigit, encode128, isValidEan13, modules,
} from "@/lib/barcode/code128";

const sum = (s: string) => [...s].reduce((a, c) => a + Number(c), 0);

describe("Code 128 symbol table", () => {
  it("has 106 symbols and a stop, each the right width", () => {
    expect(PATTERNS).toHaveLength(107);
    PATTERNS.slice(0, 106).forEach((p, v) => {
      expect(p, `symbol ${v}`).toHaveLength(6);
      expect(sum(p), `symbol ${v} is 11 modules`).toBe(11);
    });
    expect(PATTERNS[106]).toBe("2331112");
    expect(sum(PATTERNS[106])).toBe(13);
  });

  it("keeps the bar parity every symbol has (bars even, spaces odd) and no two symbols alike", () => {
    PATTERNS.slice(0, 106).forEach((p, v) => {
      const bar = Number(p[0]) + Number(p[2]) + Number(p[4]);
      const space = Number(p[1]) + Number(p[3]) + Number(p[5]);
      expect(bar % 2, `bars of symbol ${v}`).toBe(0);
      expect(space % 2, `spaces of symbol ${v}`).toBe(1);
    });
    expect(new Set(PATTERNS).size).toBe(107);
  });

  it("knows the start symbols", () => {
    expect(PATTERNS[0]).toBe("212222"); // space
    expect(PATTERNS[START_B]).toBe("211214");
    expect(PATTERNS[START_C]).toBe("211232");
  });
});

describe("encode128", () => {
  it("packs digit pairs into set C", () => {
    // 105 + 12·1 + 34·2 = 185 → 185 mod 103 = 82
    expect(encode128("1234")).toEqual([START_C, 12, 34, 82, STOP]);
  });

  it("encodes text in set B with the check symbol", () => {
    // "A" is symbol 33: (104 + 33) mod 103 = 34
    expect(encode128("A")).toEqual([START_B, 33, 34, STOP]);
    // H e l l o = 40 69 76 76 79 → 104 + 40 + 138 + 228 + 304 + 395 = 1209 → mod 103 = 76
    expect(encode128("Hello")).toEqual([START_B, 40, 69, 76, 76, 79, 76, STOP]);
  });

  it("starts in set C for an even run of digits and in B for a single digit", () => {
    expect(encode128("00")[0]).toBe(START_C);
    expect(encode128("7")[0]).toBe(START_B);
  });

  it("puts an odd digit string in B for one digit and C for the rest", () => {
    // 104 + 17·1 + 99·2 + 23·3 + 45·4 = 568 → 568 mod 103 = 53
    expect(encode128("12345")).toEqual([START_B, 17, CODE_C, 23, 45, 53, STOP]);
  });

  it("encodes the shop's 13-digit codes in eleven symbols", () => {
    const body = "200000000042";
    const code = body + ean13CheckDigit(body);
    const v = encode128(code);
    expect(v).toHaveLength(1 + 1 + 1 + 6 + 1 + 1); // start, digit, switch, six pairs, check, stop
    expect(v).toContain(CODE_C);
    expect(decode128(v)).toBe(code);
    expect(bars(code).width).toBe(10 * 11 + 13);
  });

  it("switches into C for a long run of digits inside text", () => {
    const v = encode128("ABC123456789DEF");
    expect(v).toContain(CODE_C);
    expect(decode128(v)).toBe("ABC123456789DEF");
  });

  it("round-trips every printable character and mixed text", () => {
    const all = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join("");
    for (const t of [all, "RL-00042", "SVM-SHIRT-WHT-30", "2000000000017", "12", "007", "9a9", "  ", "~", "A1B22C333D4444E55555"]) {
      expect(decode128(encode128(t)), t).toBe(t);
    }
  });

  it("never needs more symbols than plain set B", () => {
    for (const t of ["123456", "1", "12", "a1234b", "0000000000000", "SKU-2026-0001"]) {
      expect(encode128(t).length, t).toBeLessThanOrEqual(t.length + 3);
    }
  });

  it("refuses what it cannot draw", () => {
    expect(() => encode128("")).toThrow();
    expect(() => encode128("नमस्ते")).toThrow();
    expect(() => encode128("tab\there")).toThrow();
    expect(canEncode("RL-1")).toBe(true);
    expect(canEncode("")).toBe(false);
    expect(canEncode("₹")).toBe(false);
  });

  it("detects a wrong check symbol", () => {
    const v = encode128("Hello");
    v[v.length - 2] = (v[v.length - 2] + 1) % 103;
    expect(() => decode128(v)).toThrow();
  });
});

describe("checksum", () => {
  it("weights each symbol by its position", () => {
    expect(checksum([START_B, 33])).toBe(34);
    expect(checksum([START_C, 12, 34])).toBe(82);
  });
});

describe("bars and svg", () => {
  it("draws bars first, ending with the stop's two-module bar", () => {
    const b = bars("Hello");
    expect(b.runs[0]).toEqual([0, 2]); // start B opens with a 2-module bar
    const last = b.runs[b.runs.length - 1];
    expect(last[1]).toBe(2);
    expect(last[0] + last[1]).toBe(b.width);
    expect(b.width).toBe(modules(encode128("Hello")).split("").reduce((a, c) => a + Number(c), 0));
    // runs never overlap and stay in order
    for (let i = 1; i < b.runs.length; i++) expect(b.runs[i][0]).toBeGreaterThanOrEqual(b.runs[i - 1][0] + b.runs[i - 1][1]);
  });

  it("makes a scalable svg with quiet zones", () => {
    const svg = code128Svg("1234", { height: "8mm" });
    const w = bars("1234").width;
    expect(svg).toContain(`viewBox="0 0 ${w + 20} 1"`);
    expect(svg).toContain("height:8mm");
    expect(svg).toContain("M10 0h2v1h-2z"); // first bar after a 10-module quiet zone
    expect(svg.startsWith("<svg")).toBe(true);
  });

  it("does not let text out into the markup", () => {
    expect(code128Svg('A"><script>')).not.toContain("<script>");
  });
});

describe("EAN-13 helpers", () => {
  it("computes the check digit", () => {
    expect(ean13CheckDigit("400638133393")).toBe(1);
    expect(isValidEan13("4006381333931")).toBe(true);
    expect(isValidEan13("4006381333932")).toBe(false);
    expect(isValidEan13("400638133393")).toBe(false);
  });
});
