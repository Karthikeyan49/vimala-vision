/**
 * Proof that a protected export is really encrypted, and really readable again.
 *
 * The reader below is deliberately NOT `officeCrypto.ts` run backwards. It
 * re-derives everything from the file's own EncryptionInfo using Node's
 * OpenSSL bindings for both the hashing and the AES — so if our SHA-512, our
 * spin loop, our IV derivation or our unpadded-CBC trick were wrong, this test
 * would disagree rather than make the same mistake twice.
 *
 * A round trip through our own code would prove nothing: two matching bugs
 * cancel out, and the file would still be one Excel refuses to open.
 */
import { createDecipheriv, createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { encryptOoxml } from "./officeCrypto";

const BLOCK_KEY = {
  verifierInput: Buffer.from([0xfe, 0xa7, 0xd2, 0x76, 0x3b, 0x4b, 0x9e, 0x79]),
  verifierValue: Buffer.from([0xd7, 0xaa, 0x0f, 0x6d, 0x30, 0x61, 0x34, 0x4e]),
  packageKey:    Buffer.from([0x14, 0x6e, 0x0b, 0xe7, 0xab, 0xac, 0xd0, 0xd6]),
  hmacKey:       Buffer.from([0x5f, 0xb2, 0xad, 0x01, 0x0c, 0xb9, 0xe1, 0xf6]),
  hmacValue:     Buffer.from([0xa0, 0x67, 0x7f, 0x02, 0xb2, 0x2c, 0x84, 0x33]),
};

/** A small workbook to protect, and its bytes as SheetJS writes them. */
function workbook(rows = 3): Uint8Array {
  const sheet = XLSX.utils.aoa_to_sheet([
    ["Operator ID", "Name", "Connections"],
    ...Array.from({ length: rows }, (_, i) => [`OP-${1000 + i}`, `Operator ${i}`, i * 7]),
  ]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Operators");
  return new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
}

function bytesOf(content: unknown): Buffer {
  return Buffer.isBuffer(content) ? content : Buffer.from(content as Uint8Array);
}

/** Pull the two streams out of the compound file. */
function streams(file: Uint8Array) {
  const container = XLSX.CFB.read(file, { type: "array" });
  const info = XLSX.CFB.find(container, "/EncryptionInfo");
  const pkg  = XLSX.CFB.find(container, "/EncryptedPackage");
  return { container, info, pkg };
}

function attributes(xml: string, tag: string): Record<string, string> {
  const open = xml.indexOf(`<${tag} `);
  expect(open, `<${tag}> in EncryptionInfo`).toBeGreaterThan(-1);
  const body = xml.slice(open, xml.indexOf(">", open));
  const out: Record<string, string> = {};
  for (const [, key, value] of body.matchAll(/([\w:]+)="([^"]*)"/g)) out[key] = value;
  return out;
}

function fit(buf: Buffer, length: number): Buffer {
  if (buf.length === length) return buf;
  if (buf.length > length) return buf.subarray(0, length);
  const out = Buffer.alloc(length, 0x36);
  buf.copy(out);
  return out;
}

const uint32le = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n, 0); return b; };
const hash = (...parts: Buffer[]) => createHash("sha512").update(Buffer.concat(parts)).digest();

function decryptCbc(key: Buffer, iv: Buffer, data: Buffer): Buffer {
  const cipher = createDecipheriv(`aes-${key.length * 8}-cbc`, key, iv);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

/** The specification's key derivation, written from the reading side. */
function derive(password: string, salt: Buffer, spinCount: number, keyBits: number, blockKey: Buffer): Buffer {
  let key = hash(salt, Buffer.from(password, "utf16le"));
  for (let i = 0; i < spinCount; i++) key = hash(uint32le(i), key);
  return fit(hash(key, blockKey), keyBits / 8);
}

/**
 * Open a protected file the way a reader would, and say what happened at each
 * step, so a failure names the part that is wrong.
 */
function open(file: Uint8Array, password: string) {
  const { info, pkg } = streams(file);
  expect(info, "EncryptionInfo stream").toBeTruthy();
  expect(pkg, "EncryptedPackage stream").toBeTruthy();

  const infoBytes = bytesOf(info!.content);
  expect([...infoBytes.subarray(0, 8)]).toEqual([0x04, 0x00, 0x04, 0x00, 0x40, 0x00, 0x00, 0x00]);
  const xml = infoBytes.subarray(8).toString("utf8");

  const keyData = attributes(xml, "keyData");
  const encKey  = attributes(xml, "p:encryptedKey");
  const dataInt = attributes(xml, "dataIntegrity");

  const spinCount = Number(encKey.spinCount);
  const keyBits   = Number(encKey.keyBits);
  const pwSalt    = Buffer.from(encKey.saltValue, "base64");
  const pkgSalt   = Buffer.from(keyData.saltValue, "base64");
  const blockSize = Number(keyData.blockSize);

  // 1. The password check the specification defines: decrypt a random value and
  //    its hash with two different keys, and see that they agree.
  const verifier = decryptCbc(
    derive(password, pwSalt, spinCount, keyBits, BLOCK_KEY.verifierInput),
    pwSalt, Buffer.from(encKey.encryptedVerifierHashInput, "base64"),
  );
  const verifierHash = decryptCbc(
    derive(password, pwSalt, spinCount, keyBits, BLOCK_KEY.verifierValue),
    pwSalt, Buffer.from(encKey.encryptedVerifierHashValue, "base64"),
  );
  const passwordAccepted = hash(verifier).equals(verifierHash.subarray(0, 64));

  // 2. Unwrap the key the workbook itself is encrypted with.
  const packageKey = decryptCbc(
    derive(password, pwSalt, spinCount, keyBits, BLOCK_KEY.packageKey),
    pwSalt, Buffer.from(encKey.encryptedKeyValue, "base64"),
  );

  // 3. Decrypt the package, segment by segment.
  const encrypted = bytesOf(pkg!.content);
  const declaredLength = encrypted.readUInt32LE(0);
  const body = encrypted.subarray(8);
  const parts: Buffer[] = [];
  for (let i = 0; i * 4096 < body.length; i++) {
    const segment = body.subarray(i * 4096, Math.min((i + 1) * 4096, body.length));
    parts.push(decryptCbc(packageKey, fit(hash(pkgSalt, uint32le(i)), blockSize), segment));
  }
  const zip = Buffer.concat(parts).subarray(0, declaredLength);

  // 4. The integrity check, which is what tells a reader the file was not
  //    tampered with after it was written.
  const hmacKey = decryptCbc(
    packageKey, fit(hash(pkgSalt, BLOCK_KEY.hmacKey), blockSize),
    Buffer.from(dataInt.encryptedHmacKey, "base64"),
  ).subarray(0, 64);
  const hmacValue = decryptCbc(
    packageKey, fit(hash(pkgSalt, BLOCK_KEY.hmacValue), blockSize),
    Buffer.from(dataInt.encryptedHmacValue, "base64"),
  ).subarray(0, 64);
  const integrityHolds = createHmac("sha512", hmacKey).update(encrypted).digest().equals(hmacValue);

  return { passwordAccepted, integrityHolds, zip, keyData, encKey, declaredLength };
}

// Each case derives Excel's 100,000-round password key, twice (encrypt, then
// the reader's check). That is ~1-3 s on an idle machine and past vitest's 5 s
// default on a busy one, which made these fail on load rather than on bugs.
describe("encryptOoxml", { timeout: 60_000 }, () => {
  const password = "Correct horse battery 4";

  it("produces a compound file, not a zip", async () => {
    const file = await encryptOoxml(workbook(), password);
    // d0cf11e0 is an OLE compound file; 504b0304 is a plain zip, which is what
    // an export that only *claimed* to be protected would look like.
    expect([...file.subarray(0, 4)]).toEqual([0xd0, 0xcf, 0x11, 0xe0]);
    expect([...file.subarray(0, 4)]).not.toEqual([0x50, 0x4b, 0x03, 0x04]);
  });

  it("holds the two streams a reader expects, and nothing of ours besides", async () => {
    const file = await encryptOoxml(workbook(), password);
    const { container } = streams(file);
    const names = (container.FullPaths as string[]).filter((p) => !p.endsWith("/"));
    expect(names).toContain("Root Entry/EncryptionInfo");
    expect(names).toContain("Root Entry/EncryptedPackage");
    // SheetJS re-seeds its own 4-byte marker on every write and gives no way to
    // stop it. Anything else appearing here would be ours, and would mean data
    // leaving the encrypted package.
    const extra = names.filter((n) => !n.endsWith("EncryptionInfo") && !n.endsWith("EncryptedPackage"));
    expect(extra).toHaveLength(1);
    const marker = XLSX.CFB.find(container, extra[0]);
    expect(bytesOf(marker!.content)).toHaveLength(4);
  });

  it("declares the parameters Excel writes itself", async () => {
    const file = await encryptOoxml(workbook(), password);
    const { keyData, encKey } = open(file, password);
    expect(keyData).toMatchObject({
      cipherAlgorithm: "AES", cipherChaining: "ChainingModeCBC",
      hashAlgorithm: "SHA512", keyBits: "256", blockSize: "16", saltSize: "16",
    });
    expect(encKey).toMatchObject({ spinCount: "100000", keyBits: "256", hashAlgorithm: "SHA512" });
  });

  it("gives back exactly the workbook that went in", async () => {
    const original = workbook(40);
    const file = await encryptOoxml(original, password);
    const opened = open(file, password);

    expect(opened.passwordAccepted).toBe(true);
    expect(opened.integrityHolds).toBe(true);
    expect(opened.declaredLength).toBe(original.length);
    expect(Buffer.from(opened.zip).equals(Buffer.from(original))).toBe(true);

    // And it is still a workbook: readable, with the rows we put in it.
    const book = XLSX.read(opened.zip, { type: "buffer" });
    const rows = XLSX.utils.sheet_to_json<string[]>(book.Sheets.Operators, { header: 1 });
    expect(rows[0]).toEqual(["Operator ID", "Name", "Connections"]);
    expect(rows).toHaveLength(41);
  });

  it("refuses the wrong password", async () => {
    const file = await encryptOoxml(workbook(), password);
    expect(open(file, password).passwordAccepted).toBe(true);
    expect(open(file, "Correct horse battery 5").passwordAccepted).toBe(false);
    expect(open(file, "").passwordAccepted).toBe(false);
  });

  it("keeps nothing of the workbook in the clear", async () => {
    // The sheet name and a cell value are in the plaintext zip's XML. If any of
    // them survives into the output, something is being written unencrypted.
    const file = await encryptOoxml(workbook(), password);
    const haystack = Buffer.from(file).toString("latin1");
    for (const needle of ["Operators", "OP-1000", "sheet1.xml", "PK"]) {
      expect(haystack.includes(needle), `"${needle}" must not appear in the encrypted file`).toBe(false);
    }
  });

  it("handles a package whose length is not a whole number of blocks", async () => {
    // The last segment is zero-padded up to the AES block size and the real
    // length is carried in the 8-byte prefix; getting that wrong appends stray
    // bytes to the zip and Excel calls the file corrupt.
    for (const rows of [1, 17, 400]) {
      const original = workbook(rows);
      const opened = open(await encryptOoxml(original, password), password);
      expect(opened.zip.length).toBe(original.length);
      expect(Buffer.from(opened.zip).equals(Buffer.from(original))).toBe(true);
    }
  });

  it("spans several segments for a workbook over 4096 bytes", async () => {
    const original = workbook(3000);
    expect(original.length).toBeGreaterThan(4096 * 3);
    const opened = open(await encryptOoxml(original, password), password);
    expect(Buffer.from(opened.zip).equals(Buffer.from(original))).toBe(true);
  });

  it("takes a password with non-ASCII characters", async () => {
    // UTF-16LE, per the specification — a byte-per-character reading of the
    // password would derive a different key here and nowhere else.
    const tamil = "கடவுச்சொல்-99";
    const opened = open(await encryptOoxml(workbook(), tamil), tamil);
    expect(opened.passwordAccepted).toBe(true);
    expect(opened.integrityHolds).toBe(true);
  });

  it("uses fresh salts every time, so two exports never match", async () => {
    const original = workbook();
    const a = await encryptOoxml(original, password);
    const b = await encryptOoxml(original, password);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
    expect(open(a, password).keyData.saltValue).not.toBe(open(b, password).keyData.saltValue);
  });

  it("will not pretend to protect a file with no password", async () => {
    await expect(encryptOoxml(workbook(), "")).rejects.toThrow(/password is required/i);
  });
});
