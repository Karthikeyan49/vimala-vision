// @vitest-environment node
import { createHash, createHmac, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hmacSha512, sha512, Sha512 } from "./sha512";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

describe("sha512", () => {
  it("matches the published test vectors", () => {
    expect(hex(sha512(new Uint8Array(0)))).toBe(
      "cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce"
      + "47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e",
    );
    expect(hex(sha512(new TextEncoder().encode("abc")))).toBe(
      "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a"
      + "2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f",
    );
  });

  it("agrees with OpenSSL at every length that crosses a block boundary", () => {
    // 0..300 covers an empty input, a short one, the 112-byte point where the
    // length no longer fits beside the padding and a second block is needed,
    // and several whole blocks.
    for (let n = 0; n <= 300; n++) {
      const data = randomBytes(n);
      expect(hex(sha512(new Uint8Array(data)))).toBe(createHash("sha512").update(data).digest("hex"));
    }
  });

  it("agrees with OpenSSL on long inputs", () => {
    for (const n of [1000, 4096, 65_536, 1_000_003]) {
      const data = randomBytes(n);
      expect(hex(sha512(new Uint8Array(data)))).toBe(createHash("sha512").update(data).digest("hex"));
    }
  });

  it("gives the same answer fed in arbitrary pieces as in one go", () => {
    const data = randomBytes(5000);
    const expected = createHash("sha512").update(data).digest("hex");
    for (const size of [1, 7, 64, 127, 128, 129, 999]) {
      const hasher = new Sha512();
      for (let off = 0; off < data.length; off += size) {
        hasher.update(new Uint8Array(data.subarray(off, Math.min(off + size, data.length))));
      }
      expect(hex(hasher.digest())).toBe(expected);
    }
  });

  it("hashes the parts as their concatenation", () => {
    const a = randomBytes(37), b = randomBytes(200), c = randomBytes(1);
    expect(hex(sha512(new Uint8Array(a), new Uint8Array(b), new Uint8Array(c))))
      .toBe(createHash("sha512").update(Buffer.concat([a, b, c])).digest("hex"));
  });

  it("is reusable after reset()", () => {
    const hasher = new Sha512();
    const first = randomBytes(300);
    hasher.update(new Uint8Array(first)).digest();
    hasher.reset();
    const second = randomBytes(150);
    expect(hex(hasher.update(new Uint8Array(second)).digest()))
      .toBe(createHash("sha512").update(second).digest("hex"));
  });
});

describe("hmacSha512", () => {
  it("matches RFC 4231 case 1", () => {
    expect(hex(hmacSha512(new Uint8Array(20).fill(0x0b), new TextEncoder().encode("Hi There")))).toBe(
      "87aa7cdea5ef619d4ff0b4241a1d6cb02379f4e2ce4ec2787ad0b30545e17cde"
      + "daa833b7d6b8a702038b274eaea3f4e4be9d914eeb61f1702e696c203a126854",
    );
  });

  it("agrees with OpenSSL for keys shorter than, equal to and longer than a block", () => {
    for (const keyLen of [1, 16, 64, 127, 128, 129, 300]) {
      for (const dataLen of [0, 1, 128, 4096]) {
        const key = randomBytes(keyLen);
        const data = randomBytes(dataLen);
        expect(hex(hmacSha512(new Uint8Array(key), new Uint8Array(data))))
          .toBe(createHmac("sha512", key).update(data).digest("hex"));
      }
    }
  });
});
