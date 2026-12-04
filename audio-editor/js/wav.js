/* WAV encoder / decoder (PCM 8/16/24/32, IEEE float 32/64). Works in browsers and Node. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WavIO = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function writeStr(view, off, s) {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  }

  /**
   * @param {Float32Array[]} channels
   * @param {number} sampleRate
   * @param {{bitDepth?:16|24|32, dither?:boolean}} opts  bitDepth 32 = IEEE float
   * @returns {ArrayBuffer}
   */
  function encode(channels, sampleRate, opts) {
    opts = opts || {};
    const bits = opts.bitDepth || 16;
    if (![16, 24, 32].includes(bits)) throw new Error('Unsupported bit depth: ' + bits);
    const dither = opts.dither !== false && bits < 32;
    const nch = channels.length;
    const n = nch ? channels[0].length : 0;
    const isFloat = bits === 32;
    const bytes = bits / 8;
    const dataSize = n * nch * bytes;
    const fmtSize = isFloat ? 18 : 16;
    const factSize = isFloat ? 12 : 0;
    const total = 12 + 8 + fmtSize + factSize + 8 + dataSize;
    const buf = new ArrayBuffer(total + (dataSize & 1));
    const v = new DataView(buf);
    let o = 0;
    writeStr(v, o, 'RIFF'); v.setUint32(o + 4, buf.byteLength - 8, true); writeStr(v, o + 8, 'WAVE'); o += 12;
    writeStr(v, o, 'fmt '); v.setUint32(o + 4, fmtSize, true);
    v.setUint16(o + 8, isFloat ? 3 : 1, true);
    v.setUint16(o + 10, nch, true);
    v.setUint32(o + 12, sampleRate, true);
    v.setUint32(o + 16, sampleRate * nch * bytes, true);
    v.setUint16(o + 20, nch * bytes, true);
    v.setUint16(o + 22, bits, true);
    if (isFloat) v.setUint16(o + 24, 0, true);
    o += 8 + fmtSize;
    if (isFloat) { writeStr(v, o, 'fact'); v.setUint32(o + 4, 4, true); v.setUint32(o + 8, n, true); o += 12; }
    writeStr(v, o, 'data'); v.setUint32(o + 4, dataSize, true); o += 8;

    for (let i = 0; i < n; i++) {
      for (let c = 0; c < nch; c++) {
        const x = channels[c][i];
        if (isFloat) { v.setFloat32(o, x, true); o += 4; continue; }
        const scale = bits === 16 ? 32768 : 8388608;
        let s = (x < -1 ? -1 : x > 1 ? 1 : x) * (x < 0 ? scale : scale - 1);
        if (dither) s += Math.random() - Math.random(); // TPDF, +-1 LSB
        s = Math.round(s);
        const lim = scale - 1;
        s = s < -scale ? -scale : s > lim ? lim : s;
        if (bits === 16) { v.setInt16(o, s, true); o += 2; }
        else { v.setUint8(o, s & 255); v.setUint8(o + 1, (s >> 8) & 255); v.setUint8(o + 2, (s >> 16) & 255); o += 3; }
      }
    }
    return buf;
  }

  /** @returns {{sampleRate:number, channels:Float32Array[], bitDepth:number, isFloat:boolean}} */
  function decode(arrayBuffer) {
    const v = new DataView(arrayBuffer);
    const tag = (off) => String.fromCharCode(v.getUint8(off), v.getUint8(off + 1), v.getUint8(off + 2), v.getUint8(off + 3));
    if (arrayBuffer.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file');
    let off = 12, fmt = null, dataOff = -1, dataLen = 0;
    while (off + 8 <= arrayBuffer.byteLength) {
      const id = tag(off);
      let size = v.getUint32(off + 4, true);
      const body = off + 8;
      if (id === 'fmt ') {
        fmt = {
          format: v.getUint16(body, true), channels: v.getUint16(body + 2, true),
          sampleRate: v.getUint32(body + 4, true), bits: v.getUint16(body + 14, true),
        };
        if (fmt.format === 0xFFFE && size >= 26) fmt.format = v.getUint16(body + 24, true);
      } else if (id === 'data') {
        dataOff = body;
        if (body + size > arrayBuffer.byteLength) size = arrayBuffer.byteLength - body;
        dataLen = size;
        break;
      }
      off = body + size + (size & 1);
    }
    if (!fmt || dataOff < 0) throw new Error('Invalid WAV: missing fmt/data chunk');
    const { format, channels: nch, bits, sampleRate } = fmt;
    const isFloat = format === 3;
    if (!(format === 1 || format === 3)) throw new Error('Unsupported WAV format tag ' + format);
    if (!nch) throw new Error('Invalid WAV: zero channels');
    const bytes = bits / 8;
    if (![1, 2, 3, 4, 8].includes(bytes) || (isFloat && bytes !== 4 && bytes !== 8)) throw new Error('Unsupported bit depth ' + bits);
    const n = Math.floor(dataLen / (nch * bytes));
    const out = Array.from({ length: nch }, () => new Float32Array(n));
    let p = dataOff;
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < nch; c++) {
        let x;
        if (isFloat) x = bytes === 4 ? v.getFloat32(p, true) : v.getFloat64(p, true);
        else if (bytes === 1) x = (v.getUint8(p) - 128) / 128;
        else if (bytes === 2) x = v.getInt16(p, true) / 32768;
        else if (bytes === 3) {
          let s = v.getUint8(p) | (v.getUint8(p + 1) << 8) | (v.getUint8(p + 2) << 16);
          if (s & 0x800000) s |= ~0xFFFFFF;
          x = s / 8388608;
        } else x = v.getInt32(p, true) / 2147483648;
        out[c][i] = x;
        p += bytes;
      }
    }
    return { sampleRate, channels: out, bitDepth: bits, isFloat };
  }

  return { encode, decode };
});
