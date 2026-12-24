/**
 * Password-protected Office files: ECMA-376 agile encryption, in the browser.
 *
 * ## What this is
 *
 * A protected .xlsx is not a zip with a flag set. The whole workbook zip is
 * encrypted with AES-256 and wrapped in an OLE compound file holding two
 * streams: `EncryptionInfo`, which describes how, and `EncryptedPackage`, which
 * is the ciphertext. Excel, LibreOffice and Numbers all ask for the password
 * before they can read a byte of it, and without the password there is nothing
 * to read — this is real encryption, not a sheet-protection checkbox that any
 * unzip tool walks straight past.
 *
 * ## Why it is written out here
 *
 * SheetJS accepts a `password` option when writing and the community build
 * SILENTLY IGNORES IT: the call succeeds and returns an ordinary zip. That is
 * the worst possible failure — the dialog would promise protection, the file
 * would open with no password, and nobody would find out until it had already
 * been forwarded to someone who should not have it. So the workbook is written
 * by SheetJS and then encrypted here, and the promise the dialog makes is one
 * the file actually keeps.
 *
 * Everything below follows MS-OFFCRYPTO 2.3.4.7-2.3.4.15, with the parameters
 * Excel itself uses: AES-256-CBC, SHA-512, a 16-byte salt, 4096-byte segments
 * and a 100,000-round key derivation. AES stays with WebCrypto — only the hash
 * is ours, and only because the derivation chains 100,000 of them (see
 * `sha512.ts`).
 *
 * `officeCrypto.test.ts` checks the output by decrypting it with an independent
 * implementation, not by re-reading it with this one.
 */
import { CFB } from "xlsx";
import { Sha512, hmacSha512, sha512 } from "./sha512";

/**
 * Bytes backed by a plain ArrayBuffer.
 *
 * WebCrypto's `BufferSource` will not accept the wider `Uint8Array<ArrayBufferLike>`
 * that TypeScript infers by default, because a SharedArrayBuffer could be
 * written to mid-operation.
 */
type Bytes = Uint8Array<ArrayBuffer>;

/** Excel's own defaults. Written into the file and honoured when reading it. */
const SPIN_COUNT = 100_000;
const KEY_BYTES  = 32;   // AES-256
const BLOCK_SIZE = 16;   // AES block, and the IV length
const SALT_SIZE  = 16;
const HASH_SIZE  = 64;   // SHA-512
const SEGMENT    = 4096; // the package is encrypted in segments this size

/**
 * Fixed block keys from the specification. Each one turns the single derived
 * key into a different key, so the verifier cannot be used to decrypt the
 * package and vice versa.
 */
const BLOCK_KEY: Record<string, Bytes> = {
  verifierInput: new Uint8Array([0xfe, 0xa7, 0xd2, 0x76, 0x3b, 0x4b, 0x9e, 0x79]),
  verifierValue: new Uint8Array([0xd7, 0xaa, 0x0f, 0x6d, 0x30, 0x61, 0x34, 0x4e]),
  packageKey:    new Uint8Array([0x14, 0x6e, 0x0b, 0xe7, 0xab, 0xac, 0xd0, 0xd6]),
  hmacKey:       new Uint8Array([0x5f, 0xb2, 0xad, 0x01, 0x0c, 0xb9, 0xe1, 0xf6]),
  hmacValue:     new Uint8Array([0xa0, 0x67, 0x7f, 0x02, 0xb2, 0x2c, 0x84, 0x33]),
};

/** 04 00 04 00 — version 4.4 — then the flags word with fAgile set. */
const INFO_PREFIX: Bytes = new Uint8Array([0x04, 0x00, 0x04, 0x00, 0x40, 0x00, 0x00, 0x00]);

function subtle(): SubtleCrypto {
  const api = globalThis.crypto?.subtle;
  if (!api) {
    // Only ever seen on a plain-http origin: browsers withhold WebCrypto
    // outside a secure context. Said plainly rather than falling back to an
    // unencrypted file, which is the one outcome that must not happen quietly.
    throw new Error(
      "This browser will not encrypt files on an insecure connection. Open the site over https and try again.",
    );
  }
  return api;
}

function randomBytes(length: number): Bytes {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

function uint32le(value: number): Bytes {
  const out = new Uint8Array(4);
  out[0] = value & 0xff;
  out[1] = (value >>> 8) & 0xff;
  out[2] = (value >>> 16) & 0xff;
  out[3] = (value >>> 24) & 0xff;
  return out;
}

/** Truncate to `length`, or pad with 0x36 as the specification requires. */
function fit(bytes: Bytes, length: number): Bytes {
  if (bytes.length === length) return bytes;
  if (bytes.length > length) return bytes.subarray(0, length);
  const out = new Uint8Array(length).fill(0x36);
  out.set(bytes);
  return out;
}

/** Zero-pad up to a whole number of AES blocks. */
function padToBlock(bytes: Bytes): Bytes {
  const remainder = bytes.length % BLOCK_SIZE;
  if (remainder === 0) return bytes;
  const out = new Uint8Array(bytes.length + BLOCK_SIZE - remainder);
  out.set(bytes);
  return out;
}

/** The password as UTF-16LE, which is what the specification hashes. */
function utf16le(text: string): Bytes {
  const out = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out[i * 2] = code & 0xff;
    out[i * 2 + 1] = code >>> 8;
  }
  return out;
}

function base64(bytes: Bytes): string {
  let binary = "";
  // In chunks: String.fromCharCode(...bytes) blows the argument limit on
  // anything large, and one of these is the whole HMAC key.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/**
 * The 100,000-round part of the key derivation, which depends only on the
 * password and the salt.
 *
 * Three different keys come out of one password — one to check it, one to check
 * the hash of that check, and one to unwrap the package key — and the reference
 * implementations run the whole spin three times over. It is the same 100,000
 * hashes each time; only the single final hash differs. Spinning once and
 * finishing three ways is identical arithmetic for a third of the work, which
 * is the difference between an export that feels instant and one that does not.
 */
function spin(password: string, salt: Bytes): Bytes {
  const hasher = new Sha512();
  let key = sha512(salt, utf16le(password));
  for (let i = 0; i < SPIN_COUNT; i++) {
    key = hasher.reset().update(uint32le(i)).update(key).digest();
  }
  return key;
}

/** Finish the derivation for one purpose. */
function keyFor(spun: Bytes, blockKey: Bytes): Bytes {
  return fit(sha512(spun, blockKey), KEY_BYTES);
}

/** The IV for one segment, or for one fixed block key: the salt hashed with it. */
function iv(salt: Bytes, blockKey: Bytes): Bytes {
  return fit(sha512(salt, blockKey), BLOCK_SIZE);
}

async function aesKey(raw: Bytes): Promise<CryptoKey> {
  return subtle().importKey("raw", raw, "AES-CBC", false, ["encrypt"]);
}

/**
 * AES-CBC with no padding, which is what the format uses.
 *
 * WebCrypto always appends a PKCS#7 block and gives no way to turn that off.
 * CBC encrypts block by block, so the first `data.length` bytes of the result
 * are exactly the unpadded ciphertext and the extra block is discarded. `data`
 * must already be a whole number of blocks.
 */
async function encryptCbc(key: CryptoKey, ivBytes: Bytes, data: Bytes): Promise<Bytes> {
  const out = new Uint8Array(await subtle().encrypt({ name: "AES-CBC", iv: ivBytes }, key, data));
  return out.subarray(0, data.length);
}

/**
 * Encrypt an OOXML package (the .xlsx/.docx zip) with a password.
 *
 * Returns the bytes of the compound file to save — still named .xlsx, because
 * that is what Excel expects a protected workbook to be called.
 */
export async function encryptOoxml(zip: Bytes, password: string): Promise<Bytes> {
  if (!password) throw new Error("A password is required to protect the file");
  subtle(); // fail before doing 100,000 hashes if this browser cannot finish

  const packageSalt = randomBytes(SALT_SIZE);
  const passwordSalt = randomBytes(SALT_SIZE);
  // The key the workbook is actually encrypted with. Random, and never derived
  // from the password — the password only ever unwraps it.
  const packageKeyBytes = randomBytes(KEY_BYTES);
  const packageKey = await aesKey(packageKeyBytes);

  /* -- The package itself, in 4096-byte segments, each with its own IV -- */

  const encryptedPackage = new Uint8Array(8 + Math.ceil(zip.length / BLOCK_SIZE) * BLOCK_SIZE);
  // The first 8 bytes are the unencrypted length, so the reader knows where the
  // zip ends and the padding of the last segment begins.
  encryptedPackage.set(uint32le(zip.length), 0);
  let offset = 8;
  for (let index = 0; index * SEGMENT < zip.length; index++) {
    const segment = padToBlock(zip.subarray(index * SEGMENT, Math.min((index + 1) * SEGMENT, zip.length)));
    const encrypted = await encryptCbc(packageKey, iv(packageSalt, uint32le(index)), segment);
    encryptedPackage.set(encrypted, offset);
    offset += encrypted.length;
  }

  /* -- Data integrity: an HMAC over the ciphertext, itself encrypted -- */

  const hmacKeyBytes = randomBytes(HASH_SIZE);
  const encryptedHmacKey = await encryptCbc(
    packageKey, iv(packageSalt, BLOCK_KEY.hmacKey), padToBlock(hmacKeyBytes),
  );
  const encryptedHmacValue = await encryptCbc(
    packageKey, iv(packageSalt, BLOCK_KEY.hmacValue),
    padToBlock(hmacSha512(hmacKeyBytes, encryptedPackage)),
  );

  /* -- The password: one spin, three keys -- */

  const spun = spin(password, passwordSalt);

  // A random value and its hash, both encrypted. A reader that can decrypt the
  // first and get the second back has the right password — and can tell so
  // without any of the workbook being readable.
  const verifier = randomBytes(SALT_SIZE);
  const encryptedVerifierHashInput = await encryptCbc(
    await aesKey(keyFor(spun, BLOCK_KEY.verifierInput)), passwordSalt, verifier,
  );
  const encryptedVerifierHashValue = await encryptCbc(
    await aesKey(keyFor(spun, BLOCK_KEY.verifierValue)), passwordSalt, padToBlock(sha512(verifier)),
  );
  const encryptedKeyValue = await encryptCbc(
    await aesKey(keyFor(spun, BLOCK_KEY.packageKey)), passwordSalt, packageKeyBytes,
  );

  /* -- EncryptionInfo, and the compound file around both streams -- */

  const common = `blockSize="${BLOCK_SIZE}" keyBits="${KEY_BYTES * 8}" hashSize="${HASH_SIZE}"`
    + ' cipherAlgorithm="AES" cipherChaining="ChainingModeCBC" hashAlgorithm="SHA512"';
  const xml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'
    + '<encryption xmlns="http://schemas.microsoft.com/office/2006/encryption"'
    + ' xmlns:p="http://schemas.microsoft.com/office/2006/keyEncryptor/password"'
    + ' xmlns:c="http://schemas.microsoft.com/office/2006/keyEncryptor/certificate">'
    + `<keyData saltSize="${SALT_SIZE}" ${common} saltValue="${base64(packageSalt)}"/>`
    + `<dataIntegrity encryptedHmacKey="${base64(encryptedHmacKey)}"`
    + ` encryptedHmacValue="${base64(encryptedHmacValue)}"/>`
    + '<keyEncryptors>'
    + '<keyEncryptor uri="http://schemas.microsoft.com/office/2006/keyEncryptor/password">'
    + `<p:encryptedKey spinCount="${SPIN_COUNT}" saltSize="${SALT_SIZE}" ${common}`
    + ` saltValue="${base64(passwordSalt)}"`
    + ` encryptedVerifierHashInput="${base64(encryptedVerifierHashInput)}"`
    + ` encryptedVerifierHashValue="${base64(encryptedVerifierHashValue)}"`
    + ` encryptedKeyValue="${base64(encryptedKeyValue)}"/>`
    + '</keyEncryptor></keyEncryptors></encryption>';

  const info = new Uint8Array(INFO_PREFIX.length + xml.length);
  info.set(INFO_PREFIX);
  // The XML is ASCII throughout — every value in it is base64 or a number — so
  // a byte per character is exact.
  for (let i = 0; i < xml.length; i++) info[INFO_PREFIX.length + i] = xml.charCodeAt(i);

  const container = CFB.utils.cfb_new();
  CFB.utils.cfb_add(container, "EncryptionInfo", info);
  CFB.utils.cfb_add(container, "EncryptedPackage", encryptedPackage);
  // SheetJS seeds every container it writes with a 4-byte marker stream of its
  // own and puts it back on write, so there is no removing it through the
  // public API. It is inert: readers go to the two streams they are looking for
  // by name, and it holds nothing of the workbook. Left alone deliberately
  // rather than deleted in a way that only looks like it worked.

  // CFB is untyped. With type "array" it hands back a Uint8Array — a Node
  // Buffer under the tests, which is one as well — but check rather than
  // assume: everything downstream treats this as a finished file.
  const written: unknown = CFB.write(container, { type: "array" });
  if (!(written instanceof Uint8Array)) throw new Error("The protected file could not be written");
  return written as Bytes;
}
