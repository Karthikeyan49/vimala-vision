/**
 * SHA-512, and HMAC-SHA-512, in plain TypeScript.
 *
 * ## Why this exists when the browser already has SHA-512
 *
 * `crypto.subtle.digest` is asynchronous, and the one place we need SHA-512 —
 * the key derivation for a password-protected .xlsx (see `officeCrypto.ts`) —
 * hashes 100,000 times in a chain, each round feeding the next. Through
 * WebCrypto that is 100,000 awaits: measured at ~2s on this machine and worse
 * in a browser, all of it on the main thread's microtask queue. The same loop
 * here runs in about a fifth of a second, synchronously.
 *
 * The spin count is not ours to lower — Excel's own default is 100,000 and it
 * is what makes a weak password expensive to guess. So the hash gets faster
 * instead of the protection getting weaker.
 *
 * ## Why it is safe to hand-write this one
 *
 * A hash is a fixed, published function with no secrets and no choices in it:
 * it is either byte-for-byte FIPS 180-4 or it is visibly wrong. `sha512.test.ts`
 * checks it against Node's own OpenSSL over hundreds of random inputs at every
 * length that exercises the padding and buffering paths, plus the published
 * test vectors and RFC 4231's HMAC cases. AES is NOT hand-written — that stays
 * with WebCrypto, where the key material can be non-extractable.
 *
 * 64-bit words are held as two 32-bit halves, `hi` and `lo`, because JavaScript
 * bitwise operators are 32-bit. Sums are done on the low halves as ordinary
 * numbers (exact well past 2^32) and the carry is taken off the top.
 */

/** Round constants: the fractional parts of the cube roots of the first 80 primes. */
const K = new Int32Array([
  0x428a2f98|0, 0xd728ae22|0, 0x71374491|0, 0x23ef65cd|0,
  0xb5c0fbcf|0, 0xec4d3b2f|0, 0xe9b5dba5|0, 0x8189dbbc|0,
  0x3956c25b|0, 0xf348b538|0, 0x59f111f1|0, 0xb605d019|0,
  0x923f82a4|0, 0xaf194f9b|0, 0xab1c5ed5|0, 0xda6d8118|0,
  0xd807aa98|0, 0xa3030242|0, 0x12835b01|0, 0x45706fbe|0,
  0x243185be|0, 0x4ee4b28c|0, 0x550c7dc3|0, 0xd5ffb4e2|0,
  0x72be5d74|0, 0xf27b896f|0, 0x80deb1fe|0, 0x3b1696b1|0,
  0x9bdc06a7|0, 0x25c71235|0, 0xc19bf174|0, 0xcf692694|0,
  0xe49b69c1|0, 0x9ef14ad2|0, 0xefbe4786|0, 0x384f25e3|0,
  0x0fc19dc6|0, 0x8b8cd5b5|0, 0x240ca1cc|0, 0x77ac9c65|0,
  0x2de92c6f|0, 0x592b0275|0, 0x4a7484aa|0, 0x6ea6e483|0,
  0x5cb0a9dc|0, 0xbd41fbd4|0, 0x76f988da|0, 0x831153b5|0,
  0x983e5152|0, 0xee66dfab|0, 0xa831c66d|0, 0x2db43210|0,
  0xb00327c8|0, 0x98fb213f|0, 0xbf597fc7|0, 0xbeef0ee4|0,
  0xc6e00bf3|0, 0x3da88fc2|0, 0xd5a79147|0, 0x930aa725|0,
  0x06ca6351|0, 0xe003826f|0, 0x14292967|0, 0x0a0e6e70|0,
  0x27b70a85|0, 0x46d22ffc|0, 0x2e1b2138|0, 0x5c26c926|0,
  0x4d2c6dfc|0, 0x5ac42aed|0, 0x53380d13|0, 0x9d95b3df|0,
  0x650a7354|0, 0x8baf63de|0, 0x766a0abb|0, 0x3c77b2a8|0,
  0x81c2c92e|0, 0x47edaee6|0, 0x92722c85|0, 0x1482353b|0,
  0xa2bfe8a1|0, 0x4cf10364|0, 0xa81a664b|0, 0xbc423001|0,
  0xc24b8b70|0, 0xd0f89791|0, 0xc76c51a3|0, 0x0654be30|0,
  0xd192e819|0, 0xd6ef5218|0, 0xd6990624|0, 0x5565a910|0,
  0xf40e3585|0, 0x5771202a|0, 0x106aa070|0, 0x32bbd1b8|0,
  0x19a4c116|0, 0xb8d2d0c8|0, 0x1e376c08|0, 0x5141ab53|0,
  0x2748774c|0, 0xdf8eeb99|0, 0x34b0bcb5|0, 0xe19b48a8|0,
  0x391c0cb3|0, 0xc5c95a63|0, 0x4ed8aa4a|0, 0xe3418acb|0,
  0x5b9cca4f|0, 0x7763e373|0, 0x682e6ff3|0, 0xd6b2b8a3|0,
  0x748f82ee|0, 0x5defb2fc|0, 0x78a5636f|0, 0x43172f60|0,
  0x84c87814|0, 0xa1f0ab72|0, 0x8cc70208|0, 0x1a6439ec|0,
  0x90befffa|0, 0x23631e28|0, 0xa4506ceb|0, 0xde82bde9|0,
  0xbef9a3f7|0, 0xb2c67915|0, 0xc67178f2|0, 0xe372532b|0,
  0xca273ece|0, 0xea26619c|0, 0xd186b8c7|0, 0x21c0c207|0,
  0xeada7dd6|0, 0xcde0eb1e|0, 0xf57d4f7f|0, 0xee6ed178|0,
  0x06f067aa|0, 0x72176fba|0, 0x0a637dc5|0, 0xa2c898a6|0,
  0x113f9804|0, 0xbef90dae|0, 0x1b710b35|0, 0x131c471b|0,
  0x28db77f5|0, 0x23047d84|0, 0x32caab7b|0, 0x40c72493|0,
  0x3c9ebe0a|0, 0x15c9bebc|0, 0x431d67c4|0, 0x9c100d4c|0,
  0x4cc5d4be|0, 0xcb3e42b6|0, 0x597f299c|0, 0xfc657e2a|0,
  0x5fcb6fab|0, 0x3ad6faec|0, 0x6c44198c|0, 0x4a475817|0,
]);

/** Initial state: the fractional parts of the square roots of the first 8 primes. */
const IV = new Int32Array([
  0x6a09e667|0, 0xf3bcc908|0,
  0xbb67ae85|0, 0x84caa73b|0,
  0x3c6ef372|0, 0xfe94f82b|0,
  0xa54ff53a|0, 0x5f1d36f1|0,
  0x510e527f|0, 0xade682d1|0,
  0x9b05688c|0, 0x2b3e6c1f|0,
  0x1f83d9ab|0, 0xfb41bd6b|0,
  0x5be0cd19|0, 0x137e2179|0,
]);

const BLOCK = 128;

/**
 * A reusable hasher. `reset()` rather than a new instance, so the spin loop
 * does not allocate 100,000 message schedules.
 */
export class Sha512 {
  /** State, as 8 words of hi/lo. */
  private readonly h = new Int32Array(16);
  /** Message schedule, 80 words of hi/lo. Kept across blocks and reused. */
  private readonly w = new Int32Array(160);
  /** The tail of the input that has not filled a block yet. */
  private readonly tail = new Uint8Array(BLOCK);
  private tailLen = 0;
  private total = 0;

  constructor() { this.reset(); }

  reset(): this {
    this.h.set(IV);
    this.tailLen = 0;
    this.total = 0;
    return this;
  }

  update(data: Uint8Array): this {
    this.total += data.length;
    let off = 0;

    if (this.tailLen > 0) {
      const take = Math.min(BLOCK - this.tailLen, data.length);
      this.tail.set(data.subarray(0, take), this.tailLen);
      this.tailLen += take;
      off = take;
      if (this.tailLen === BLOCK) { this.compress(this.tail, 0); this.tailLen = 0; }
    }

    while (off + BLOCK <= data.length) { this.compress(data, off); off += BLOCK; }

    if (off < data.length) {
      this.tail.set(data.subarray(off), 0);
      this.tailLen = data.length - off;
    }
    return this;
  }

  /** The 64-byte digest. The hasher is spent afterwards until `reset()`. */
  digest(): Uint8Array<ArrayBuffer> {
    const bits = this.total * 8;
    const tail = this.tail;

    tail[this.tailLen++] = 0x80;
    if (this.tailLen > BLOCK - 16) {
      tail.fill(0, this.tailLen);
      this.compress(tail, 0);
      this.tailLen = 0;
    }
    tail.fill(0, this.tailLen, BLOCK);

    // The length is a 128-bit big-endian bit count. Everything above 2^53 is
    // out of reach of a JS number anyway, so only the low 64 bits are written
    // and the high half stays zero.
    const hi = Math.floor(bits / 4294967296);
    const lo = bits >>> 0;
    tail[120] = (hi >>> 24) & 0xff; tail[121] = (hi >>> 16) & 0xff;
    tail[122] = (hi >>> 8)  & 0xff; tail[123] =  hi         & 0xff;
    tail[124] = (lo >>> 24) & 0xff; tail[125] = (lo >>> 16) & 0xff;
    tail[126] = (lo >>> 8)  & 0xff; tail[127] =  lo         & 0xff;
    this.compress(tail, 0);

    const out = new Uint8Array(64);
    for (let i = 0; i < 16; i++) {
      const v = this.h[i];
      out[i * 4]     = (v >>> 24) & 0xff;
      out[i * 4 + 1] = (v >>> 16) & 0xff;
      out[i * 4 + 2] = (v >>> 8)  & 0xff;
      out[i * 4 + 3] =  v         & 0xff;
    }
    return out;
  }

  /** One 128-byte block. FIPS 180-4 §6.4.2. */
  private compress(data: Uint8Array, off: number): void {
    const w = this.w;
    const h = this.h;

    for (let i = 0; i < 16; i++) {
      const j = off + i * 8;
      w[i * 2]     = (data[j]     << 24) | (data[j + 1] << 16) | (data[j + 2] << 8) | data[j + 3];
      w[i * 2 + 1] = (data[j + 4] << 24) | (data[j + 5] << 16) | (data[j + 6] << 8) | data[j + 7];
    }

    for (let i = 16; i < 80; i++) {
      // σ1(w[i-2]) = ROTR19 ^ ROTR61 ^ SHR6
      const ah = w[(i - 2) * 2], al = w[(i - 2) * 2 + 1];
      const s1h = ((ah >>> 19) | (al << 13)) ^ ((al >>> 29) | (ah << 3)) ^ (ah >>> 6);
      const s1l = ((al >>> 19) | (ah << 13)) ^ ((ah >>> 29) | (al << 3)) ^ ((al >>> 6) | (ah << 26));
      // σ0(w[i-15]) = ROTR1 ^ ROTR8 ^ SHR7
      const bh = w[(i - 15) * 2], bl = w[(i - 15) * 2 + 1];
      const s0h = ((bh >>> 1) | (bl << 31)) ^ ((bh >>> 8) | (bl << 24)) ^ (bh >>> 7);
      const s0l = ((bl >>> 1) | (bh << 31)) ^ ((bl >>> 8) | (bh << 24)) ^ ((bl >>> 7) | (bh << 25));

      const ch = w[(i - 7) * 2],  cl = w[(i - 7) * 2 + 1];
      const dh = w[(i - 16) * 2], dl = w[(i - 16) * 2 + 1];

      const lo = (s1l >>> 0) + (cl >>> 0) + (s0l >>> 0) + (dl >>> 0);
      w[i * 2 + 1] = lo | 0;
      w[i * 2] = (s1h + ch + s0h + dh + ((lo / 4294967296) | 0)) | 0;
    }

    let ah = h[0],  al = h[1],  bh = h[2],  bl = h[3];
    let ch = h[4],  cl = h[5],  dh = h[6],  dl = h[7];
    let eh = h[8],  el = h[9],  fh = h[10], fl = h[11];
    let gh = h[12], gl = h[13], hh = h[14], hl = h[15];

    for (let i = 0; i < 80; i++) {
      // Σ1(e) = ROTR14 ^ ROTR18 ^ ROTR41
      const S1h = ((eh >>> 14) | (el << 18)) ^ ((eh >>> 18) | (el << 14)) ^ ((el >>> 9) | (eh << 23));
      const S1l = ((el >>> 14) | (eh << 18)) ^ ((el >>> 18) | (eh << 14)) ^ ((eh >>> 9) | (el << 23));
      // Ch(e,f,g)
      const chh = (eh & fh) ^ (~eh & gh);
      const chl = (el & fl) ^ (~el & gl);

      let lo = (hl >>> 0) + (S1l >>> 0) + (chl >>> 0) + (K[i * 2 + 1] >>> 0) + (w[i * 2 + 1] >>> 0);
      const t1h = (hh + S1h + chh + K[i * 2] + w[i * 2] + ((lo / 4294967296) | 0)) | 0;
      const t1l = lo | 0;

      // Σ0(a) = ROTR28 ^ ROTR34 ^ ROTR39
      const S0h = ((ah >>> 28) | (al << 4)) ^ ((al >>> 2) | (ah << 30)) ^ ((al >>> 7) | (ah << 25));
      const S0l = ((al >>> 28) | (ah << 4)) ^ ((ah >>> 2) | (al << 30)) ^ ((ah >>> 7) | (al << 25));
      // Maj(a,b,c)
      const mjh = (ah & bh) ^ (ah & ch) ^ (bh & ch);
      const mjl = (al & bl) ^ (al & cl) ^ (bl & cl);

      lo = (S0l >>> 0) + (mjl >>> 0);
      const t2h = (S0h + mjh + ((lo / 4294967296) | 0)) | 0;
      const t2l = lo | 0;

      hh = gh; hl = gl;
      gh = fh; gl = fl;
      fh = eh; fl = el;

      lo = (dl >>> 0) + (t1l >>> 0);
      eh = (dh + t1h + ((lo / 4294967296) | 0)) | 0;
      el = lo | 0;

      dh = ch; dl = cl;
      ch = bh; cl = bl;
      bh = ah; bl = al;

      lo = (t1l >>> 0) + (t2l >>> 0);
      ah = (t1h + t2h + ((lo / 4294967296) | 0)) | 0;
      al = lo | 0;
    }

    let lo = (h[1] >>> 0)  + (al >>> 0); h[0]  = (h[0]  + ah + ((lo / 4294967296) | 0)) | 0; h[1]  = lo | 0;
    lo     = (h[3] >>> 0)  + (bl >>> 0); h[2]  = (h[2]  + bh + ((lo / 4294967296) | 0)) | 0; h[3]  = lo | 0;
    lo     = (h[5] >>> 0)  + (cl >>> 0); h[4]  = (h[4]  + ch + ((lo / 4294967296) | 0)) | 0; h[5]  = lo | 0;
    lo     = (h[7] >>> 0)  + (dl >>> 0); h[6]  = (h[6]  + dh + ((lo / 4294967296) | 0)) | 0; h[7]  = lo | 0;
    lo     = (h[9] >>> 0)  + (el >>> 0); h[8]  = (h[8]  + eh + ((lo / 4294967296) | 0)) | 0; h[9]  = lo | 0;
    lo     = (h[11] >>> 0) + (fl >>> 0); h[10] = (h[10] + fh + ((lo / 4294967296) | 0)) | 0; h[11] = lo | 0;
    lo     = (h[13] >>> 0) + (gl >>> 0); h[12] = (h[12] + gh + ((lo / 4294967296) | 0)) | 0; h[13] = lo | 0;
    lo     = (h[15] >>> 0) + (hl >>> 0); h[14] = (h[14] + hh + ((lo / 4294967296) | 0)) | 0; h[15] = lo | 0;
  }
}

/** SHA-512 of the parts, concatenated — without concatenating them. */
export function sha512(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const hasher = new Sha512();
  for (const part of parts) hasher.update(part);
  return hasher.digest();
}

/** HMAC-SHA-512, RFC 2104. */
export function hmacSha512(key: Uint8Array, ...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const shortened = key.length > BLOCK ? sha512(key) : key;
  const inner = new Uint8Array(BLOCK);
  const outer = new Uint8Array(BLOCK);
  for (let i = 0; i < BLOCK; i++) {
    const byte = i < shortened.length ? shortened[i] : 0;
    inner[i] = byte ^ 0x36;
    outer[i] = byte ^ 0x5c;
  }
  const hasher = new Sha512().update(inner);
  for (const part of parts) hasher.update(part);
  return new Sha512().update(outer).update(hasher.digest()).digest();
}
