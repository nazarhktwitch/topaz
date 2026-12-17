(function (root) {
  "use strict";

  var FORMATS = {
    Unknown: "unknown",
    Topaz: "topaz",
    Gdr: "gdr",
    Gdr2: "gdr2",
    GdrJson: "gdrjson",
    Tcm: "tcm",
    Cml: "cml",
    Slc3: "slc3",
    Echo: "echo",
    Aml: "aml",
    Xyz: "xyz",
    Xd: "xd",
    Omega: "omega",
    Text: "text"
  };

  var FORMAT_LIST = [
    { id: "topaz", name: "Topaz", ext: "tzm", writable: true, note: "Native format" },
    { id: "gdr", name: "GDR", ext: "gdr", writable: true, note: "Binary msgpack replay" },
    { id: "gdrjson", name: "GDR JSON", ext: "gdr.json", writable: true, note: "Text replay" },
    { id: "gdr2", name: "GDR2", ext: "gdr2", writable: true, note: "Binary replay v2" },
    { id: "tcm", name: "TCM", ext: "tcm", writable: true, note: "tcBot replay" },
    { id: "cml", name: "CML", ext: "cml", writable: true, note: "xdNako replay" },
    { id: "slc3", name: "SLC3", ext: "slc", writable: true, note: "Silicate replay" },
    { id: "echo", name: "ECH2", ext: "echo", writable: true, note: "Echo JSON replay" },
    { id: "aml", name: "AML", ext: "aml", writable: true, note: "Amellia Bot replay" },
    { id: "xyz", name: "XYZ", ext: "xyz", writable: true, note: "xyzBot replay" },
    { id: "xd", name: "XD (xdBot legacy)", ext: "xd", writable: true, note: "Legacy xdBot replay" },
    { id: "omega", name: "OMEGA", ext: "omega", writable: true, note: "OMEGA binary" },
    { id: "text", name: "Plain text", ext: "txt", writable: true, note: "Uncompressed text replay" }
  ];

  var FORMAT_BY_ID = {};
  FORMAT_LIST.forEach(function (f) { FORMAT_BY_ID[f.id] = f; });

  var scratch = new ArrayBuffer(8);
  var sdv = new DataView(scratch);
  var te = new TextEncoder();
  var td = new TextDecoder("utf-8");

  function f32Bits(v) { sdv.setFloat32(0, v, false); return sdv.getUint32(0, false); }
  function f64Bits(v) { sdv.setFloat64(0, v, false); return sdv.getBigUint64(0, false); }
  function bitsF32(bits) { sdv.setUint32(0, bits >>> 0, false); return sdv.getFloat32(0, false); }
  function bitsF64(bits) { sdv.setBigUint64(0, BigInt(bits) & 0xFFFFFFFFFFFFFFFFn, false); return sdv.getFloat64(0, false); }
  function bitsToStr(bits) { sdv.setBigUint64(0, BigInt(bits) & 0xFFFFFFFFFFFFFFFFn, false); return td.decode(new Uint8Array(scratch, 0, 8)); }
  function s32(v) { return v | 0; }
  function u32(v) { return v >>> 0; }
  function lround(v) { return v < 0 ? -Math.round(-v) : Math.round(v); }
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function bytesOf(arr) { return arr instanceof Uint8Array ? arr : Uint8Array.from(arr); }
  function ByteWriter() {
    this.buf = new Uint8Array(256);
    this.len = 0;
  }
  ByteWriter.prototype = {
    ensure: function (n) {
      if (this.len + n <= this.buf.length) return;
      var cap = this.buf.length * 2;
      while (cap < this.len + n) cap *= 2;
      var next = new Uint8Array(cap);
      next.set(this.buf.subarray(0, this.len), 0);
      this.buf = next;
    },
    u8: function (v) { this.ensure(1); this.buf[this.len++] = v & 0xFF; },
    raw: function (bytes) { this.ensure(bytes.length); this.buf.set(bytes, this.len); this.len += bytes.length; },
    ascii: function (s) { for (var i = 0; i < s.length; i++) this.u8(s.charCodeAt(i)); },
    varint: function (v) {
      v = Math.floor(v);
      do {
        var b = v % 128;
        v = Math.floor(v / 128);
        if (v > 0) b |= 0x80;
        this.u8(b);
      } while (v > 0);
    },
    zigzag: function (v) { v = Math.floor(v); this.varint(v >= 0 ? v * 2 : (-v) * 2 - 1); },
    str: function (s) {
      var bytes = te.encode(s);
      this.varint(bytes.length);
      this.raw(bytes);
    },
    u16le: function (v) { this.u8(v); this.u8(v >>> 8); },
    u32le: function (v) { v = v >>> 0; this.u8(v); this.u8(v >>> 8); this.u8(v >>> 16); this.u8(v >>> 24); },
    u64le: function (v) {
      var b = BigInt.asUintN(64, BigInt(Math.trunc(v)));
      for (var i = 0; i < 8; i++) { this.u8(Number(b & 0xFFn)); b >>= 8n; }
    },
    f32le: function (v) { this.u32le(f32Bits(v)); },
    f64le: function (v) {
      sdv.setFloat64(0, v, true);
      for (var i = 0; i < 8; i++) this.u8(sdv.getUint8(i));
    },
    u32be: function (v) { v = v >>> 0; this.u8(v >>> 24); this.u8(v >>> 16); this.u8(v >>> 8); this.u8(v); },
    f32: function (v) { this.u32be(f32Bits(v)); },
    f64: function (v) {
      sdv.setFloat64(0, v, false);
      for (var i = 0; i < 8; i++) this.u8(sdv.getUint8(i));
    },
    finish: function () { return this.buf.slice(0, this.len); }
  };

  function ByteReader(bytes, start, end) {
    this.bytes = bytes;
    this.pos = start || 0;
    this.end = end === undefined ? bytes.length : end;
    this.failed = false;
  }
  ByteReader.prototype = {
    ok: function () { return !this.failed; },
    left: function () { return this.failed ? 0 : this.end - this.pos; },
    seek: function (p) {
      if (p > this.end) { this.failed = true; return; }
      this.pos = p;
    },
    need: function (n) {
      if (this.failed || n > this.end - this.pos) { this.failed = true; return false; }
      return true;
    },
    u8: function () { if (!this.need(1)) return 0; return this.bytes[this.pos++]; },
    varint: function () {
      var v = 0;
      for (var shift = 0; shift < 64; shift += 7) {
        if (!this.need(1)) return 0;
        var b = this.bytes[this.pos++];
        v += (b & 0x7F) * Math.pow(2, shift);
        if (!(b & 0x80)) return v;
      }
      this.failed = true;
      return 0;
    },
    zigzag: function () {
      var v = this.varint();
      return v % 2 === 1 ? -((v + 1) / 2) : v / 2;
    },
    str: function () {
      var n = this.varint();
      if (!this.need(n)) return "";
      var s = td.decode(this.bytes.subarray(this.pos, this.pos + n));
      this.pos += n;
      return s;
    },
    span: function (n) {
      if (!this.need(n)) return new Uint8Array(0);
      var s = this.bytes.subarray(this.pos, this.pos + n);
      this.pos += n;
      return s;
    },
    u16le: function () {
      if (!this.need(2)) return 0;
      var v = this.bytes[this.pos] | (this.bytes[this.pos + 1] << 8);
      this.pos += 2;
      return v;
    },
    u32le: function () {
      if (!this.need(4)) return 0;
      var b = this.bytes, p = this.pos;
      var v = (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0;
      this.pos += 4;
      return v;
    },
    u32be: function () {
      if (!this.need(4)) return 0;
      var b = this.bytes, p = this.pos;
      var v = ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
      this.pos += 4;
      return v;
    },
    u64le: function () {
      if (!this.need(8)) return 0;
      var b = this.bytes, p = this.pos, v = 0, mul = 1;
      for (var i = 0; i < 8; i++) { v += b[p + i] * mul; mul *= 256; }
      this.pos += 8;
      return v;
    },
    f32le: function () { return bitsF32(this.u32le()); },
    f64le: function () {
      if (!this.need(8)) return 0;
      var b = this.bytes, p = this.pos;
      for (var i = 0; i < 8; i++) sdv.setUint8(i, b[p + i]);
      this.pos += 8;
      return sdv.getFloat64(0, true);
    },
    f32: function () { return bitsF32(this.u32be()); },
    f64: function () {
      if (!this.need(8)) return 0;
      var b = this.bytes, p = this.pos;
      for (var i = 0; i < 8; i++) sdv.setUint8(i, b[p + i]);
      this.pos += 8;
      return sdv.getFloat64(0, false);
    }
  };

  var crcTable = (function () {
    var t = new Uint32Array(256);
    for (var i = 0; i < 256; i++) {
      var c = i;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();
  function crc32(data) {
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < data.length; i++) crc = (crcTable[(crc ^ data[i]) & 0xFF] ^ (crc >>> 8)) >>> 0;
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  var LEN_BASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
  var LEN_EXTRA = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
  var DIST_BASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
  var DIST_EXTRA = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
  var CL_ORDER = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

  function buildHuffman(lengths) {
    var counts = new Int32Array(16);
    var i;
    for (i = 0; i < lengths.length; i++) counts[lengths[i]]++;
    counts[0] = 0;
    var offs = new Int32Array(16);
    for (i = 1; i < 16; i++) offs[i] = offs[i - 1] + counts[i - 1];
    var symbols = new Int32Array(lengths.length);
    for (i = 0; i < lengths.length; i++) {
      var l = lengths[i];
      if (l) symbols[offs[l]++] = i;
    }
    return { counts: counts, symbols: symbols };
  }

  function inflateRaw(data, offset) {
    var pos = offset, bitBuf = 0, bitCnt = 0, out = [];
    function bits(n) {
      while (bitCnt < n) {
        if (pos >= data.length) throw new Error("compressed data is truncated");
        bitBuf |= data[pos++] << bitCnt;
        bitCnt += 8;
      }
      var v = bitBuf & ((1 << n) - 1);
      bitBuf >>>= n;
      bitCnt -= n;
      return v;
    }
    function decodeSym(h) {
      var code = 0, first = 0, index = 0;
      for (var len = 1; len <= 15; len++) {
        code |= bits(1);
        var count = h.counts[len];
        if (code - count < first) return h.symbols[index + (code - first)];
        index += count;
        first += count;
        first <<= 1;
        code <<= 1;
      }
      throw new Error("invalid compressed data");
    }
    var fixedLit = null, fixedDist = null;
    for (;;) {
      var final = bits(1);
      var type = bits(2);
      if (type === 0) {
        bitBuf = 0; bitCnt = 0;
        if (pos + 4 > data.length) throw new Error("compressed data is truncated");
        var len = data[pos] | (data[pos + 1] << 8);
        var nlen = data[pos + 2] | (data[pos + 3] << 8);
        pos += 4;
        if ((len ^ 0xFFFF) !== nlen) throw new Error("invalid stored block");
        if (pos + len > data.length) throw new Error("compressed data is truncated");
        for (var k = 0; k < len; k++) out.push(data[pos++]);
      } else if (type === 1 || type === 2) {
        var lit, dist;
        if (type === 1) {
          if (!fixedLit) {
            var fl = new Array(288);
            for (var a = 0; a < 288; a++) fl[a] = a < 144 ? 8 : a < 256 ? 9 : a < 280 ? 7 : 8;
            fixedLit = buildHuffman(fl);
            fixedDist = buildHuffman(new Array(32).fill(5));
          }
          lit = fixedLit; dist = fixedDist;
        } else {
          var hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
          var cl = new Array(19).fill(0);
          for (var c = 0; c < hclen; c++) cl[CL_ORDER[c]] = bits(3);
          var clTree = buildHuffman(cl);
          var total = hlit + hdist, lengths = new Array(total);
          var idx = 0;
          while (idx < total) {
            var sym = decodeSym(clTree);
            if (sym < 16) { lengths[idx++] = sym; }
            else {
              var rep, val = 0;
              if (sym === 16) {
                if (idx === 0) throw new Error("invalid code lengths");
                val = lengths[idx - 1]; rep = 3 + bits(2);
              } else if (sym === 17) { rep = 3 + bits(3); }
              else { rep = 11 + bits(7); }
              if (idx + rep > total) throw new Error("invalid code lengths");
              while (rep--) lengths[idx++] = val;
            }
          }
          lit = buildHuffman(lengths.slice(0, hlit));
          dist = buildHuffman(lengths.slice(hlit));
        }
        for (;;) {
          var s = decodeSym(lit);
          if (s < 256) { out.push(s); }
          else if (s === 256) { break; }
          else {
            var li = s - 257;
            if (li >= LEN_BASE.length) throw new Error("invalid length code");
            var length = LEN_BASE[li] + bits(LEN_EXTRA[li]);
            var ds = decodeSym(dist);
            if (ds >= DIST_BASE.length) throw new Error("invalid distance code");
            var distance = DIST_BASE[ds] + bits(DIST_EXTRA[ds]);
            if (distance > out.length) throw new Error("invalid distance");
            for (var m = 0; m < length; m++) out.push(out[out.length - distance]);
          }
        }
      } else {
        throw new Error("invalid block type");
      }
      if (final) break;
    }
    return Uint8Array.from(out);
  }

  function inflateAuto(data) {
    if (data.length >= 2 && data[0] === 0x1F && data[1] === 0x8B) {
      if (data.length < 10 || data[2] !== 8) throw new Error("invalid gzip data");
      var flg = data[3], p = 10;
      if (flg & 4) { p += 2 + (data[p] | (data[p + 1] << 8)); }
      if (flg & 8) { while (p < data.length && data[p] !== 0) p++; p++; }
      if (flg & 16) { while (p < data.length && data[p] !== 0) p++; p++; }
      if (flg & 2) p += 2;
      if (p > data.length) throw new Error("invalid gzip header");
      return inflateRaw(data, p);
    }
    if (data.length < 6) throw new Error("compressed data is truncated");
    if (((data[0] << 8) | data[1]) % 31 !== 0) throw new Error("invalid zlib header");
    if (data[1] & 32) throw new Error("preset dictionary is not supported");
    return inflateRaw(data, 2);
  }

  function newMacro() {
    return {
      author: "topaz", levelName: "", levelID: 0,
      botName: "Topaz Bot", botVersion: "v1.0.0",
      framerate: 240.0, tps: 240.0, seed: 0, seedSet: false,
      coins: 0, ldm: false, platformer: false, twoPlayer: false,
      duration: 0.0, lastFrame: 0,
      inputs: [], fixes: [], anchors: [], tpsChanges: [], checkpoints: []
    };
  }
  function newInput(frame, button, player2, down, subframe) {
    return { frame: frame, button: button, player2: !!player2, down: !!down, subframe: subframe || 0 };
  }
  function newFix(frame) {
    return { frame: frame || 0, hasP1X: false, hasP1Y: false, hasP1R: false, hasP2X: false, hasP2Y: false, hasP2R: false,
      p1x: 0, p1y: 0, p1r: 0, p2x: 0, p2y: 0, p2r: 0 };
  }
  function newAnchorPlayer() {
    return { x: 0, y: 0, rot: 0, yVel: 0, speed: 0, xVel: 0, slopeVel: 0, gx: 0, gy: 0, flags: 0 };
  }
  function newAnchor(frame, dual) {
    return { frame: frame || 0, dual: !!dual, p1: newAnchorPlayer(), p2: newAnchorPlayer() };
  }

  function sortInputs(m) {
    m.inputs.sort(function (a, b) {
      if (a.frame !== b.frame) return a.frame - b.frame;
      return a.subframe - b.subframe;
    });
    m.anchors.sort(function (a, b) { return a.frame - b.frame; });
    m.fixes.sort(function (a, b) { return a.frame - b.frame; });
    if (m.fixes.length > 1) {
      var deduped = [m.fixes[0]];
      for (var i = 1; i < m.fixes.length; i++) {
        var fx = m.fixes[i];
        if (deduped[deduped.length - 1].frame === fx.frame) deduped[deduped.length - 1] = fx;
        else deduped.push(fx);
      }
      m.fixes = deduped;
    }
    m.tpsChanges.sort(function (a, b) { return a.frame - b.frame; });
    m.checkpoints.sort(function (a, b) { return a.frame - b.frame; });
  }
  function recomputeLastFrame(m) {
    var last = 0;
    if (m.inputs.length) last = m.inputs[m.inputs.length - 1].frame;
    if (m.fixes.length) last = Math.max(last, m.fixes[m.fixes.length - 1].frame);
    if (m.anchors.length) last = Math.max(last, m.anchors[m.anchors.length - 1].frame);
    if (m.tpsChanges.length) last = Math.max(last, m.tpsChanges[m.tpsChanges.length - 1].frame);
    m.lastFrame = last;
  }
  function anyTwoPlayer(m) {
    for (var i = 0; i < m.inputs.length; i++) if (m.inputs[i].player2) return true;
    return false;
  }

  var LZSS_WINDOW = 4096, LZSS_MAX_LEN = 18, LZSS_MIN_LEN = 3, LZSS_MAX_CHAIN = 64;

  function hash3(data, pos) {
    var v = data[pos] | (data[pos + 1] << 8) | (data[pos + 2] << 16);
    return (Math.imul(v, 2654435761) >>> 20) & 0xFFF;
  }

  function lzssCompress(input) {
    var out = [], chains = new Map(), pos = 0, n = input.length;
    while (pos < n) {
      var groupStart = out.length;
      out.push(0);
      var flags = 0;
      for (var slot = 0; slot < 8 && pos < n; slot++) {
        var bestLen = 0, bestDist = 0;
        if (pos + LZSS_MIN_LEN <= n) {
          var h = hash3(input, pos), list = chains.get(h);
          if (list) {
            var tried = 0;
            for (var ri = list.length - 1; ri >= 0 && tried < LZSS_MAX_CHAIN; ri--, tried++) {
              var cand = list[ri], dist = pos - cand;
              if (dist > LZSS_WINDOW) break;
              var limit = Math.min(LZSS_MAX_LEN, n - pos), len = 0;
              while (len < limit && input[cand + len] === input[pos + len]) len++;
              if (len > bestLen) {
                bestLen = len; bestDist = dist;
                if (len === limit) break;
              }
            }
          }
        }
        if (bestLen >= LZSS_MIN_LEN) {
          flags |= (1 << slot);
          var v = (((bestDist - 1) & 0x0FFF) << 4) | (bestLen - LZSS_MIN_LEN);
          out.push(v & 0xFF, (v >>> 8) & 0xFF);
          for (var i = 0; i < bestLen; i++) {
            if (pos + i + LZSS_MIN_LEN <= n) {
              var hh = hash3(input, pos + i);
              var arr = chains.get(hh);
              if (!arr) { arr = []; chains.set(hh, arr); }
              arr.push(pos + i);
            }
          }
          pos += bestLen;
        } else {
          out.push(input[pos]);
          if (pos + LZSS_MIN_LEN <= n) {
            var h2 = hash3(input, pos);
            var arr2 = chains.get(h2);
            if (!arr2) { arr2 = []; chains.set(h2, arr2); }
            arr2.push(pos);
          }
          pos++;
        }
      }
      out[groupStart] = flags;
    }
    return Uint8Array.from(out);
  }

  function lzssDecompress(input, outputSize) {
    var out = new Uint8Array(outputSize), outLen = 0, pos = 0;
    while (outLen < outputSize) {
      if (pos >= input.length) return null;
      var flags = input[pos++];
      for (var slot = 0; slot < 8 && outLen < outputSize; slot++) {
        if (flags & (1 << slot)) {
          if (pos + 2 > input.length) return null;
          var v = input[pos] | (input[pos + 1] << 8);
          pos += 2;
          var len = (v & 0x0F) + LZSS_MIN_LEN;
          var dist = (v >>> 4) + 1;
          if (dist > outLen) return null;
          for (var i = 0; i < len && outLen < outputSize; i++) {
            out[outLen] = out[outLen - dist];
            outLen++;
          }
        } else {
          if (pos >= input.length) return null;
          out[outLen++] = input[pos++];
        }
      }
    }
    return out;
  }

  var LZRC_TOP = 1 << 24, LZRC_BOT = 1 << 16;

  function RangeEnc() {
    this.low = 0; this.range = 0xFFFFFFFF; this.out = [];
  }
  RangeEnc.prototype = {
    shift: function () {
      for (;;) {
        var sum = (this.low + this.range) >>> 0;
        var x = (this.low ^ sum) >>> 0;
        if (!(x < LZRC_TOP || this.range < LZRC_BOT)) break;
        if (x >= LZRC_TOP) this.range = ((0 - this.low) & (LZRC_BOT - 1)) >>> 0;
        this.out.push(this.low >>> 24);
        this.low = (this.low << 8) >>> 0;
        this.range = (this.range << 8) >>> 0;
      }
    },
    bit: function (probs, idx, b) {
      var prob = probs[idx];
      var mid = ((this.range >>> 12) * prob) >>> 0;
      if (b === 0) {
        this.range = mid;
        probs[idx] = (prob + ((4096 - prob) >>> 5)) & 0xFFFF;
      } else {
        this.low = (this.low + mid) >>> 0;
        this.range = (this.range - mid) >>> 0;
        probs[idx] = (prob - (prob >>> 5)) & 0xFFFF;
      }
      this.shift();
    },
    tree: function (probs, bits, val) {
      var ctx = 1;
      for (var i = bits - 1; i >= 0; i--) {
        var b = (val >>> i) & 1;
        this.bit(probs, ctx, b);
        ctx = (ctx << 1) | b;
      }
    },
    finish: function () {
      for (var i = 0; i < 4; i++) { this.out.push(this.low >>> 24); this.low = (this.low << 8) >>> 0; }
    }
  };

  function LzrcModels() {
    this.isMatch = new Uint16Array(2).fill(2048);
    this.lit = new Uint16Array(256).fill(2048);
    this.lenBucket = new Uint16Array(2).fill(2048);
    this.lenLo = new Uint16Array(8).fill(2048);
    this.lenMid = new Uint16Array(8).fill(2048);
    this.lenHi = new Uint16Array(256).fill(2048);
    this.distSlot = new Uint16Array(16).fill(2048);
    this.distExtra = new Uint16Array(16).fill(2048);
  }

  function lzrcCompress(input) {
    var kWin = 32768, kMaxLen = 258, kMinLen = 3, kMaxChain = 64;
    var rc = new RangeEnc(), m = new LzrcModels(), chains = new Map();
    var pos = 0, prevMatch = 0, n = input.length;
    while (pos < n) {
      var bestLen = 0, bestDist = 0;
      if (pos + kMinLen <= n) {
        var h = hash3(input, pos), list = chains.get(h);
        if (list) {
          var tried = 0;
          for (var ri = list.length - 1; ri >= 0 && tried < kMaxChain; ri--, tried++) {
            var cand = list[ri], dist = pos - cand;
            if (dist > kWin) break;
            var limit = Math.min(kMaxLen, n - pos), len = 0;
            while (len < limit && input[cand + len] === input[pos + len]) len++;
            if (len > bestLen) {
              bestLen = len; bestDist = dist;
              if (len === limit) break;
            }
          }
        }
      }
      if (bestLen >= kMinLen) {
        rc.bit(m.isMatch, prevMatch, 1);
        var l = bestLen - kMinLen;
        if (l < 8) { rc.bit(m.lenBucket, 0, 0); rc.tree(m.lenLo, 3, l); }
        else if (l < 16) { rc.bit(m.lenBucket, 0, 1); rc.bit(m.lenBucket, 1, 0); rc.tree(m.lenMid, 3, l - 8); }
        else { rc.bit(m.lenBucket, 0, 1); rc.bit(m.lenBucket, 1, 1); rc.tree(m.lenHi, 8, l); }
        var d = bestDist - 1, slot = 0, tmp = d;
        while ((tmp = Math.floor(tmp / 2)) > 0) slot++;
        if (d > 0) slot++;
        rc.tree(m.distSlot, 4, slot);
        if (slot >= 2) {
          var ebits = slot - 1, rem = d - Math.pow(2, ebits);
          for (var b = ebits - 1; b >= 0; b--) rc.bit(m.distExtra, b, Math.floor(rem / Math.pow(2, b)) & 1);
        }
        for (var i = 0; i < bestLen; i++) {
          if (pos + i + kMinLen <= n) {
            var hh = hash3(input, pos + i), arr = chains.get(hh);
            if (!arr) { arr = []; chains.set(hh, arr); }
            arr.push(pos + i);
          }
        }
        pos += bestLen; prevMatch = 1;
      } else {
        rc.bit(m.isMatch, prevMatch, 0);
        rc.tree(m.lit, 8, input[pos]);
        if (pos + kMinLen <= n) {
          var h2 = hash3(input, pos), arr2 = chains.get(h2);
          if (!arr2) { arr2 = []; chains.set(h2, arr2); }
          arr2.push(pos);
        }
        pos++; prevMatch = 0;
      }
    }
    rc.finish();
    return Uint8Array.from(rc.out);
  }

  function lzrcDecompress(input, outputSize) {
    var kMinLen = 3, out = new Uint8Array(outputSize), outLen = 0;
    if (outputSize === 0) return out;
    if (input.length < 4) return null;
    var low = 0, range = 0xFFFFFFFF, code = 0, pos = 0, overread = 0, ok = true;
    for (var i = 0; i < 4; i++) code = ((code << 8) | input[pos++]) >>> 0;
    function shift() {
      for (;;) {
        var sum = (low + range) >>> 0, x = (low ^ sum) >>> 0;
        if (!(x < LZRC_TOP || range < LZRC_BOT)) break;
        if (x >= LZRC_TOP) range = ((0 - low) & (LZRC_BOT - 1)) >>> 0;
        var b = 0;
        if (pos < input.length) b = input[pos++];
        else { overread++; if (overread > 8) { ok = false; return; } }
        code = ((code << 8) | b) >>> 0;
        low = (low << 8) >>> 0;
        range = (range << 8) >>> 0;
      }
    }
    function bit(probs, idx) {
      var prob = probs[idx], mid = ((range >>> 12) * prob) >>> 0, b;
      if (((code - low) >>> 0) < mid) {
        range = mid;
        probs[idx] = (prob + ((4096 - prob) >>> 5)) & 0xFFFF;
        b = 0;
      } else {
        low = (low + mid) >>> 0;
        range = (range - mid) >>> 0;
        probs[idx] = (prob - (prob >>> 5)) & 0xFFFF;
        b = 1;
      }
      shift();
      return b;
    }
    function tree(probs, bits) {
      var ctx = 1;
      for (var i = 0; i < bits; i++) ctx = (ctx << 1) | bit(probs, ctx);
      return (ctx - (1 << bits)) >>> 0;
    }
    var m = new LzrcModels(), prevMatch = 0;
    while (outLen < outputSize) {
      if (!ok) return null;
      if (!bit(m.isMatch, prevMatch)) {
        out[outLen++] = tree(m.lit, 8) & 0xFF;
        prevMatch = 0;
      } else {
        var l;
        if (bit(m.lenBucket, 0) === 0) l = tree(m.lenLo, 3);
        else if (bit(m.lenBucket, 1) === 0) l = 8 + tree(m.lenMid, 3);
        else l = tree(m.lenHi, 8);
        var len = l + kMinLen;
        var slot = tree(m.distSlot, 4);
        var d = slot;
        if (slot >= 2) {
          var ebits = slot - 1, rem = 0;
          for (var b = ebits - 1; b >= 0; b--) rem = (rem << 1) | bit(m.distExtra, b);
          d = Math.pow(2, ebits) + rem;
        }
        var dist = d + 1;
        if (dist > outLen) return null;
        for (var k = 0; k < len && outLen < outputSize; k++) {
          out[outLen] = out[outLen - dist];
          outLen++;
        }
        prevMatch = 1;
      }
    }
    return ok ? out : null;
  }

  function inputByte(inp, withSubframe) {
    var b = ((inp.button - 1) & 0x03);
    if (inp.player2) b |= 0x04;
    if (inp.down) b |= 0x08;
    if (withSubframe) b |= 0x80;
    return b;
  }

  function writeTopaz(macro) {
    var withSubframe = false;
    for (var i = 0; i < macro.inputs.length; i++) {
      if (macro.inputs[i].subframe !== 0) { withSubframe = true; break; }
    }
    var flags = 0;
    if (macro.seedSet) flags |= 0x02;
    if (macro.tpsChanges.length) flags |= 0x04;
    if (macro.fixes.length) flags |= 0x08;
    if (macro.checkpoints.length) flags |= 0x10;
    if (macro.platformer) flags |= 0x20;
    if (macro.twoPlayer) flags |= 0x40;
    if (macro.anchors.length) flags |= 0x80;

    var body = new ByteWriter();
    body.f32(macro.tps);
    body.f64(macro.framerate);
    body.varint(macro.levelID >>> 0);
    body.str(macro.levelName);
    body.str(macro.author);
    body.str(macro.botName);
    body.str(macro.botVersion);
    body.f32(macro.duration);
    body.varint(macro.lastFrame >>> 0);
    if (macro.seedSet) body.zigzag(macro.seed);
    body.varint(macro.coins >>> 0);

    body.varint(macro.inputs.length);
    var prev = 0, k;
    for (k = 0; k < macro.inputs.length; k++) {
      var inp = macro.inputs[k];
      body.varint(inp.frame >= prev ? (inp.frame - prev) >>> 0 : 0);
      prev = inp.frame;
      body.u8(inputByte(inp, withSubframe));
      if (withSubframe) body.u8(inp.subframe);
    }
    if (flags & 0x04) {
      body.varint(macro.tpsChanges.length);
      prev = 0;
      for (k = 0; k < macro.tpsChanges.length; k++) {
        var tc = macro.tpsChanges[k];
        body.varint((tc.frame - prev) >>> 0);
        prev = tc.frame;
        body.f32(tc.tps);
      }
    }
    if (flags & 0x08) {
      body.varint(macro.fixes.length);
      prev = 0;
      var prevQ = [0, 0, 0, 0, 0, 0];
      var putValue = function (idx, value) {
        var q = lround(Math.fround(value * 1000));
        body.zigzag(q - prevQ[idx]);
        prevQ[idx] = q;
      };
      for (k = 0; k < macro.fixes.length; k++) {
        var fx = macro.fixes[k];
        body.varint(fx.frame >= prev ? (fx.frame - prev) >>> 0 : 0);
        prev = fx.frame;
        var mask = 0;
        if (fx.hasP1X) mask |= 0x01;
        if (fx.hasP1Y) mask |= 0x02;
        if (fx.hasP1R) mask |= 0x04;
        if (fx.hasP2X) mask |= 0x08;
        if (fx.hasP2Y) mask |= 0x10;
        if (fx.hasP2R) mask |= 0x20;
        body.u8(mask);
        if (fx.hasP1X) putValue(0, fx.p1x);
        if (fx.hasP1Y) putValue(1, fx.p1y);
        if (fx.hasP1R) putValue(2, fx.p1r);
        if (fx.hasP2X) putValue(3, fx.p2x);
        if (fx.hasP2Y) putValue(4, fx.p2y);
        if (fx.hasP2R) putValue(5, fx.p2r);
      }
    }
    if (flags & 0x10) {
      body.varint(macro.checkpoints.length);
      prev = 0;
      for (k = 0; k < macro.checkpoints.length; k++) {
        var cp = macro.checkpoints[k];
        body.varint((cp.frame - prev) >>> 0);
        prev = cp.frame;
        body.f32(cp.percent);
      }
    }
    if (flags & 0x80) {
      body.varint(macro.anchors.length);
      prev = 0;
      var putPlayer = function (p) {
        body.f32(p.x); body.f32(p.y); body.f32(p.rot); body.f32(p.yVel); body.f32(p.speed);
        body.varint(p.flags >>> 0);
        body.f32(p.xVel); body.f32(p.slopeVel); body.f32(p.gx); body.f32(p.gy);
      };
      for (k = 0; k < macro.anchors.length; k++) {
        var an = macro.anchors[k];
        body.varint((an.frame - prev) >>> 0);
        prev = an.frame;
        body.u8(an.dual ? 0x01 : 0x00);
        putPlayer(an.p1);
        if (an.dual) putPlayer(an.p2);
      }
    }

    var bodyBytes = body.finish();
    var checksum = crc32(bodyBytes);
    var stored = bodyBytes, compressed = false;
    var deltaFixes = macro.fixes.length > 0;
    var version = deltaFixes ? 4 : 1;
    var lzrc = lzrcCompress(bodyBytes);
    if (lzrc.length + 4 < stored.length) {
      stored = new Uint8Array(lzrc.length + 1);
      stored[0] = 2;
      stored.set(lzrc, 1);
      compressed = true;
      version = 6;
    } else if (!compressed) {
      var candidate = lzssCompress(bodyBytes);
      if (candidate.length + 3 < stored.length) {
        stored = candidate;
        compressed = true;
        version = macro.anchors.length ? 5 : (deltaFixes ? 4 : 1);
      }
    }
    if (!compressed && macro.anchors.length) version = 5;

    flags &= ~0x01;
    if (compressed) flags |= 0x01;

    var out = new ByteWriter();
    out.u8(0x54); out.u8(0x50); out.u8(0x5A); out.u8(0x4D);
    out.u8(version);
    out.u8(flags);
    out.varint(stored.length);
    out.varint(bodyBytes.length);
    out.raw(stored);
    out.u32le(checksum);
    return out.finish();
  }

  function readTopaz(data) {
    var r = new ByteReader(data);
    if (r.u8() !== 0x54 || r.u8() !== 0x50 || r.u8() !== 0x5A || r.u8() !== 0x4D) throw new Error("not a Topaz macro");
    var version = r.u8();
    if (version < 1 || version > 6) throw new Error("unsupported Topaz version");
    var flags = r.u8();
    var storedLen = r.varint(), bodyLen = r.varint();
    if (storedLen > r.left()) throw new Error("truncated Topaz body");
    var stored = r.span(storedLen);
    if (r.left() < 4) throw new Error("missing Topaz checksum");
    var expected = r.u32le();

    var body = null;
    if (flags & 0x01) {
      try {
        if (version === 6) {
          if (!stored.length) throw new Error("corrupt Topaz body");
          var codec = stored[0], payload = stored.subarray(1);
          if (codec === 1) {
            body = inflateAuto(payload);
            if (body.length !== bodyLen) throw new Error("corrupt Topaz body");
          } else if (codec === 2) {
            body = lzrcDecompress(payload, bodyLen);
            if (!body) throw new Error("corrupt Topaz body");
          } else {
            throw new Error("unsupported Topaz codec");
          }
        } else if (version === 2 || version === 3) {
          body = inflateAuto(stored);
          if (body.length !== bodyLen) throw new Error("corrupt Topaz body");
        } else {
          body = lzssDecompress(stored, bodyLen);
          if (!body) throw new Error("corrupt Topaz body");
        }
      } catch (err) {
        if (err && err.message === "unsupported Topaz codec") throw err;
        throw new Error("corrupt Topaz body");
      }
    } else {
      body = stored;
    }
    if (crc32(body) !== expected) throw new Error("Topaz checksum mismatch");

    var br = new ByteReader(body);
    var m = newMacro();
    m.tps = Math.fround(br.f32());
    m.framerate = br.f64();
    m.levelID = br.varint() | 0;
    m.levelName = br.str();
    m.author = br.str();
    m.botName = br.str();
    m.botVersion = br.str();
    m.duration = br.f32();
    m.lastFrame = br.varint() >>> 0;
    if (flags & 0x02) { m.seed = br.zigzag(); m.seedSet = true; }
    m.coins = br.varint() | 0;
    m.platformer = (flags & 0x20) !== 0;
    m.twoPlayer = (flags & 0x40) !== 0;

    var count = br.varint();
    if (count > br.left() + 1) throw new Error("bad Topaz input count");
    var frame = 0, i;
    for (i = 0; i < count; i++) {
      frame = (frame + br.varint()) >>> 0;
      var b = br.u8();
      var inp = newInput(frame, (b & 0x03) + 1, (b & 0x04) !== 0, (b & 0x08) !== 0, 0);
      if (b & 0x80) inp.subframe = br.u8();
      m.inputs.push(inp);
      if (!br.ok()) throw new Error("truncated Topaz inputs");
    }
    if (flags & 0x04) {
      var n = br.varint(), f = 0;
      for (i = 0; i < n && br.ok(); i++) {
        f = (f + br.varint()) >>> 0;
        m.tpsChanges.push({ frame: f, tps: Math.fround(br.f32()) });
      }
    }
    if (flags & 0x08) {
      var nf = br.varint();
      f = 0;
      var deltaFixes = version >= 3;
      var prevQ = [0, 0, 0, 0, 0, 0];
      var getValue = function (idx) {
        if (!deltaFixes) return Math.fround(br.f32());
        prevQ[idx] += br.zigzag();
        return Math.fround(Math.fround(prevQ[idx]) / 1000);
      };
      for (i = 0; i < nf && br.ok(); i++) {
        f = (f + br.varint()) >>> 0;
        var mask = br.u8();
        var fx = newFix(f);
        fx.hasP1X = !!(mask & 0x01); fx.hasP1Y = !!(mask & 0x02); fx.hasP1R = !!(mask & 0x04);
        fx.hasP2X = !!(mask & 0x08); fx.hasP2Y = !!(mask & 0x10); fx.hasP2R = !!(mask & 0x20);
        if (fx.hasP1X) fx.p1x = getValue(0);
        if (fx.hasP1Y) fx.p1y = getValue(1);
        if (fx.hasP1R) fx.p1r = getValue(2);
        if (fx.hasP2X) fx.p2x = getValue(3);
        if (fx.hasP2Y) fx.p2y = getValue(4);
        if (fx.hasP2R) fx.p2r = getValue(5);
        m.fixes.push(fx);
      }
    }
    if (flags & 0x10) {
      var nc = br.varint();
      f = 0;
      for (i = 0; i < nc && br.ok(); i++) {
        f = (f + br.varint()) >>> 0;
        m.checkpoints.push({ frame: f, percent: Math.fround(br.f32()) });
      }
    }
    if (flags & 0x80) {
      var na = br.varint();
      f = 0;
      var readPlayer = function (p) {
        p.x = Math.fround(br.f32()); p.y = Math.fround(br.f32()); p.rot = Math.fround(br.f32());
        p.yVel = Math.fround(br.f32()); p.speed = Math.fround(br.f32());
        p.flags = br.varint() >>> 0;
        if (version >= 5) {
          p.xVel = Math.fround(br.f32()); p.slopeVel = Math.fround(br.f32());
          p.gx = Math.fround(br.f32()); p.gy = Math.fround(br.f32());
        }
      };
      for (i = 0; i < na && br.ok(); i++) {
        f = (f + br.varint()) >>> 0;
        var ab = br.u8();
        var an = newAnchor(f, (ab & 0x01) !== 0);
        readPlayer(an.p1);
        if (an.dual) readPlayer(an.p2);
        m.anchors.push(an);
      }
    }
    if (!br.ok()) throw new Error("truncated Topaz body");
    return m;
  }

  function propOf(flag) { return "p" + flag.slice(4).toLowerCase(); }
  function hasOwn(obj, key) { return obj !== null && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, key); }
  function asString(v) { return typeof v === "string" ? v : ""; }
  function asDouble(v) { return typeof v === "number" ? v : 0; }
  function asInt(v) { return typeof v === "number" ? Math.trunc(v) : 0; }
  function asBool(v) { return v === true; }

  function msgpackDecode(data) {
    var pos = 0, len = data.length;
    function need(n) { if (n > len - pos) throw new Error("truncated msgpack"); }
    function readU(n) {
      var v = 0;
      for (var i = 0; i < n; i++) v = v * 256 + data[pos + i];
      pos += n;
      return v;
    }
    function readBits64() {
      need(8);
      var b = 0n;
      for (var i = 0; i < 8; i++) b = (b << 8n) | BigInt(data[pos + i]);
      pos += 8;
      return b;
    }
    function readStr(n) {
      need(n);
      var s = td.decode(data.subarray(pos, pos + n));
      pos += n;
      return s;
    }
    function val(depth) {
      if (depth > 64) throw new Error("msgpack nesting too deep");
      need(1);
      var b = data[pos++];
      if (b <= 0x7F) return b;
      if (b >= 0xE0) return b - 256;
      if (b >= 0x80 && b <= 0x8F) return mapVal(b & 0x0F, depth);
      if (b >= 0x90 && b <= 0x9F) return arrVal(b & 0x0F, depth);
      if (b >= 0xA0 && b <= 0xBF) return readStr(b & 0x1F);
      switch (b) {
        case 0xC0: return null;
        case 0xC2: return false;
        case 0xC3: return true;
        case 0xC4: need(1); var n1 = data[pos++]; need(n1); pos += n1; return null;
        case 0xC5: need(2); var n2 = readU(2); need(n2); pos += n2; return null;
        case 0xC6: need(4); var n4 = readU(4); need(n4); pos += n4; return null;
        case 0xCA: return Math.fround(bitsF32(readU(4)));
        case 0xCB: return bitsF64(readBits64());
        case 0xCC: return readU(1);
        case 0xCD: return readU(2);
        case 0xCE: return readU(4);
        case 0xCF: need(8); var u64 = 0n; for (var i = 0; i < 8; i++) u64 = (u64 << 8n) | BigInt(data[pos + i]); pos += 8; return Number(u64);
        case 0xD0: need(1); var v0 = readU(1); return v0 >= 128 ? v0 - 256 : v0;
        case 0xD1: need(2); var v1 = readU(2); return v1 >= 32768 ? v1 - 65536 : v1;
        case 0xD2: need(4); var v2 = readU(4); return v2 >= 2147483648 ? v2 - 4294967296 : v2;
        case 0xD3: return Number(BigInt.asIntN(64, readBits64()));
        case 0xD9: need(1); return readStr(data[pos++]);
        case 0xDA: need(2); return readStr(readU(2));
        case 0xDB: need(4); return readStr(readU(4));
        case 0xDC: need(2); return arrVal(readU(2), depth);
        case 0xDD: need(4); return arrVal(readU(4), depth);
        case 0xDE: need(2); return mapVal(readU(2), depth);
        case 0xDF: need(4); return mapVal(readU(4), depth);
        default: throw new Error("unsupported msgpack byte");
      }
    }
    function arrVal(n, depth) {
      var a = [];
      for (var i = 0; i < n; i++) a.push(val(depth + 1));
      return a;
    }
    function mapVal(n, depth) {
      var o = {};
      for (var i = 0; i < n; i++) {
        var k = val(depth + 1);
        var v = val(depth + 1);
        o[asString(k)] = v;
      }
      return o;
    }
    need(1);
    return val(0);
  }

  function msgpackEncode(value) {
    var out = new ByteWriter();
    function putUInt(v, bytes) {
      var b = BigInt.asUintN(bytes * 8, BigInt(v));
      for (var i = bytes - 1; i >= 0; i--) out.u8(Number((b >> BigInt(i * 8)) & 0xFFn));
    }
    function enc(v) {
      if (v === null || v === undefined) { out.u8(0xC0); return; }
      if (typeof v === "boolean") { out.u8(v ? 0xC3 : 0xC2); return; }
      if (typeof v === "number") {
        if (Number.isFinite(v) && Number.isInteger(v)) {
          var n = v;
          if (n >= 0 && n <= 0x7F) out.u8(n);
          else if (n >= -32 && n < 0) out.u8(n & 0xFF);
          else if (n >= 0 && n <= 0xFF) { out.u8(0xCC); putUInt(n, 1); }
          else if (n >= 0 && n <= 0xFFFF) { out.u8(0xCD); putUInt(n, 2); }
          else if (n >= 0 && n <= 0xFFFFFFFF) { out.u8(0xCE); putUInt(n, 4); }
          else if (n >= 0) { out.u8(0xCF); putUInt(n, 8); }
          else if (n >= -128) { out.u8(0xD0); putUInt(n, 1); }
          else if (n >= -32768) { out.u8(0xD1); putUInt(n, 2); }
          else if (n >= -2147483648) { out.u8(0xD2); putUInt(n, 4); }
          else { out.u8(0xD3); putUInt(n, 8); }
        } else {
          out.u8(0xCB);
          var bits = f64Bits(v);
          for (var i = 7; i >= 0; i--) out.u8(Number((bits >> BigInt(i * 8)) & 0xFFn));
        }
        return;
      }
      if (typeof v === "string") {
        var s = te.encode(v), n = s.length;
        if (n <= 31) out.u8(0xA0 | n);
        else if (n <= 0xFF) { out.u8(0xD9); out.u8(n); }
        else if (n <= 0xFFFF) { out.u8(0xDA); putUInt(n, 2); }
        else { out.u8(0xDB); putUInt(n, 4); }
        out.raw(s);
        return;
      }
      if (Array.isArray(v)) {
        if (v.length <= 15) out.u8(0x90 | v.length);
        else if (v.length <= 0xFFFF) { out.u8(0xDC); putUInt(v.length, 2); }
        else { out.u8(0xDD); putUInt(v.length, 4); }
        for (var a = 0; a < v.length; a++) enc(v[a]);
        return;
      }
      if (typeof v === "object") {
        var keys = Object.keys(v);
        if (keys.length <= 15) out.u8(0x80 | keys.length);
        else if (keys.length <= 0xFFFF) { out.u8(0xDE); putUInt(keys.length, 2); }
        else { out.u8(0xDF); putUInt(keys.length, 4); }
        for (var k = 0; k < keys.length; k++) { enc(keys[k]); enc(v[keys[k]]); }
      }
    }
    enc(value);
    return out.finish();
  }

  function gdrToInternal(frame, extra) { return Math.max(0, frame + 1 + extra); }
  function internalToGdr(frame) { return frame > 0 ? frame - 1 : 0; }

  function legacyXdBotOffset(name, version) {
    if (name !== "xdBot") return false;
    var v = version;
    if (v.length && v[0] === "v") v = v.slice(1);
    var parts = v.split(".");
    if (parts.length > 3) return true;
    var want = [2, 3, 6];
    for (var i = 0; i < parts.length && i < 3; i++) {
      var num = 0;
      for (var c = 0; c < parts[i].length; c++) {
        var ch = parts[i][c];
        if (ch < "0" || ch > "9") break;
        num = num * 10 + (ch.charCodeAt(0) - 48);
      }
      if (num < want[i]) return true;
      if (num > want[i]) return false;
    }
    return false;
  }

  function pointObject(x, y, r) {
    var p = {}, any = false;
    if (x !== 0) { p.x = x; any = true; }
    if (y !== 0) { p.y = y; any = true; }
    if (r !== 0) { p.r = r; any = true; }
    return { obj: p, any: any };
  }

  function buildGdrValue(macro) {
    var root = {};
    root.author = macro.author;
    root.bot = { name: macro.botName, version: macro.botVersion };
    root.coins = macro.coins;
    root.description = "";
    root.duration = macro.duration;
    var fixes = [];
    for (var i = 0; i < macro.fixes.length; i++) {
      var fx = macro.fixes[i];
      var entry = { frame: internalToGdr(fx.frame) };
      var p1 = pointObject(fx.hasP1X ? fx.p1x : 0, fx.hasP1Y ? fx.p1y : 0, fx.hasP1R ? fx.p1r : 0);
      var p2 = pointObject(fx.hasP2X ? fx.p2x : 0, fx.hasP2Y ? fx.p2y : 0, fx.hasP2R ? fx.p2r : 0);
      if (!p1.any && !p2.any) continue;
      if (p1.any) entry.p1 = p1.obj;
      if (p2.any) entry.p2 = p2.obj;
      fixes.push(entry);
    }
    root.frameFixes = fixes;
    root.framerate = macro.tps;
    root.gameVersion = 2.2091;
    root.lastRecordedFrame = internalToGdr(macro.lastFrame);
    root.ldm = macro.ldm;
    root.level = { id: macro.levelID, name: macro.levelName };
    root.seed = macro.seed;
    var inputs = [];
    for (var j = 0; j < macro.inputs.length; j++) {
      var inp = macro.inputs[j];
      var ie = { "2p": inp.player2, btn: inp.button, down: inp.down, frame: internalToGdr(inp.frame) };
      if (inp.subframe !== 0) ie.subframe = inp.subframe;
      inputs.push(ie);
    }
    root.inputs = inputs;
    root.version = 1.0;
    return root;
  }

  function writeGdr(macro) { return msgpackEncode(buildGdrValue(macro)); }
  function writeGdrJson(macro) { return te.encode(JSON.stringify(buildGdrValue(macro))); }

  function readGdr(data) {
    var first = 0;
    while (first < data.length && ((data[first] >= 9 && data[first] <= 13) || data[first] === 32)) first++;
    var parsed;
    if (first < data.length && data[first] === 0x7B) {
      try { parsed = JSON.parse(td.decode(data)); } catch (e) { throw new Error("bad GDR JSON"); }
    } else {
      try { parsed = msgpackDecode(data); } catch (e) { throw new Error("not a GDR file"); }
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("GDR root is not a map");
    var m = newMacro(), i;
    if (hasOwn(parsed, "author")) m.author = asString(parsed.author);
    if (hasOwn(parsed, "bot") && parsed.bot && typeof parsed.bot === "object") {
      if (hasOwn(parsed.bot, "name")) m.botName = asString(parsed.bot.name);
      if (hasOwn(parsed.bot, "version")) m.botVersion = asString(parsed.bot.version);
    }
    if (hasOwn(parsed, "coins")) m.coins = asInt(parsed.coins) | 0;
    if (hasOwn(parsed, "duration")) m.duration = asDouble(parsed.duration);
    if (hasOwn(parsed, "framerate")) m.framerate = asDouble(parsed.framerate);
    var frameExtra = legacyXdBotOffset(m.botName, m.botVersion) ? 1 : 0;
    if (hasOwn(parsed, "seed")) m.seed = asInt(parsed.seed);
    m.seedSet = m.seed !== 0;
    if (hasOwn(parsed, "ldm")) m.ldm = asBool(parsed.ldm);
    if (hasOwn(parsed, "lastRecordedFrame")) m.lastFrame = gdrToInternal(asInt(parsed.lastRecordedFrame), frameExtra);
    if (hasOwn(parsed, "level") && parsed.level && typeof parsed.level === "object") {
      if (hasOwn(parsed.level, "id")) m.levelID = asInt(parsed.level.id) | 0;
      if (hasOwn(parsed.level, "name")) m.levelName = asString(parsed.level.name);
    }
    m.tps = Math.fround(m.framerate > 0 ? m.framerate : 240.0);
    if (hasOwn(parsed, "inputs") && Array.isArray(parsed.inputs)) {
      for (i = 0; i < parsed.inputs.length; i++) {
        var e = parsed.inputs[i];
        if (!hasOwn(e, "frame")) continue;
        var inp = newInput(gdrToInternal(asInt(e.frame), frameExtra),
          (hasOwn(e, "btn") ? asInt(e.btn) : 1) & 0xFF,
          hasOwn(e, "2p") && asBool(e["2p"]),
          hasOwn(e, "down") && asBool(e.down),
          hasOwn(e, "subframe") ? (asInt(e.subframe) & 0xFF) : 0);
        m.inputs.push(inp);
      }
    }
    if (hasOwn(parsed, "frameFixes") && Array.isArray(parsed.frameFixes)) {
      for (i = 0; i < parsed.frameFixes.length; i++) {
        var fe = parsed.frameFixes[i];
        if (!hasOwn(fe, "frame")) continue;
        var fx = newFix(gdrToInternal(asInt(fe.frame), frameExtra));
        var applyPoint = function (key, hx, hy, hr) {
          if (!hasOwn(fe, key) || !fe[key] || typeof fe[key] !== "object") return;
          var p = fe[key];
          if (hasOwn(p, "x")) { fx[hx] = true; fx[propOf(hx)] = Math.fround(asDouble(p.x)); }
          if (hasOwn(p, "y")) { fx[hy] = true; fx[propOf(hy)] = Math.fround(asDouble(p.y)); }
          if (hasOwn(p, "r")) { fx[hr] = true; fx[propOf(hr)] = Math.fround(asDouble(p.r)); }
        };
        applyPoint("p1", "hasP1X", "hasP1Y", "hasP1R");
        applyPoint("p2", "hasP2X", "hasP2Y", "hasP2R");
        var applyLegacy = function (strKey, xKey, yKey, rKey, hx, hy, hr) {
          if (hasOwn(fe, strKey)) {
            var text = asString(fe[strKey]), parts = [], start = 0;
            for (var c = 0; c <= text.length; c++) {
              if (c === text.length || text[c] === ",") {
                var num = parseFloat(text.slice(start, c));
                parts.push(isNaN(num) ? 0 : num);
                start = c + 1;
              }
            }
            if (parts.length > 0) { fx[hx] = true; fx[propOf(hx)] = Math.fround(parts[0]); }
            if (parts.length > 1) { fx[hy] = true; fx[propOf(hy)] = Math.fround(parts[1]); }
            if (parts.length > 2) { fx[hr] = true; fx[propOf(hr)] = Math.fround(parts[2]); }
          }
          if (hasOwn(fe, xKey)) { fx[hx] = true; fx[propOf(hx)] = Math.fround(asDouble(fe[xKey])); }
          if (hasOwn(fe, yKey)) { fx[hy] = true; fx[propOf(hy)] = Math.fround(asDouble(fe[yKey])); }
          if (hasOwn(fe, rKey)) { fx[hr] = true; fx[propOf(hr)] = Math.fround(asDouble(fe[rKey])); }
        };
        applyLegacy("player1", "player1X", "player1Y", "player1R", "hasP1X", "hasP1Y", "hasP1R");
        applyLegacy("player2", "player2X", "player2Y", "player2R", "hasP2X", "hasP2Y", "hasP2R");
        m.fixes.push(fx);
      }
    }
    sortInputs(m);
    recomputeLastFrame(m);
    m.twoPlayer = anyTwoPlayer(m);
    return m;
  }

  function writeGdr2(macro) {
    var w = new ByteWriter();
    w.u8(0x47); w.u8(0x44); w.u8(0x52);
    w.varint(2);
    w.str("");
    w.str(macro.author);
    w.str("");
    w.f32(macro.duration);
    w.varint(22091);
    w.f64(macro.tps);
    w.varint(macro.seed >>> 0);
    w.varint(macro.coins >>> 0);
    w.varint(macro.ldm ? 1 : 0);
    w.varint(macro.platformer ? 1 : 0);
    w.str(macro.botName);
    w.varint(1);
    w.varint(macro.levelID >>> 0);
    w.str(macro.levelName);
    w.varint(0);
    w.varint(0);
    w.varint(macro.inputs.length);
    var p1Count = 0, i;
    for (i = 0; i < macro.inputs.length; i++) if (!macro.inputs[i].player2) p1Count++;
    w.varint(p1Count);
    var sides = [false, true];
    for (var s = 0; s < 2; s++) {
      var p2 = sides[s], prev = 0;
      for (i = 0; i < macro.inputs.length; i++) {
        var inp = macro.inputs[i];
        if (inp.player2 !== p2) continue;
        var stored = inp.frame > 0 ? inp.frame - 1 : 0;
        var delta = (stored - prev) >>> 0;
        prev = stored;
        var packed = macro.platformer
          ? delta * 8 + ((inp.button & 0x03) * 2) + (inp.down ? 1 : 0)
          : delta * 2 + (inp.down ? 1 : 0);
        w.varint(packed);
      }
    }
    return w.finish();
  }

  function readGdr2(data) {
    var r = new ByteReader(data);
    if (r.u8() !== 0x47 || r.u8() !== 0x44 || r.u8() !== 0x52) throw new Error("not a GDR2 file");
    if (r.varint() !== 2) throw new Error("unsupported GDR2 version");
    var tag = r.str();
    var m = newMacro();
    m.author = r.str();
    r.str();
    m.duration = Math.fround(r.f32());
    r.varint();
    m.tps = Math.fround(r.f64());
    if (!(m.tps > 0)) m.tps = 240;
    m.framerate = m.tps;
    m.seed = (r.varint() >>> 0);
    m.seedSet = m.seed !== 0;
    m.coins = r.varint() | 0;
    m.ldm = r.varint() !== 0;
    m.platformer = r.varint() !== 0;
    m.botName = r.str();
    r.varint();
    m.levelID = r.varint() >>> 0;
    m.levelName = r.str();
    if (!r.ok()) throw new Error("truncated GDR2 header");
    var extLen = r.varint();
    if (extLen > r.left()) throw new Error("bad GDR2 extension");
    r.seek(r.pos + extLen);
    var deaths = r.varint();
    for (var d = 0; d < deaths && r.ok(); d++) r.varint();
    var total = r.varint(), p1Count = r.varint();
    if (!r.ok()) throw new Error("truncated GDR2 counts");
    if (p1Count > total) throw new Error("bad GDR2 input counts");
    var hasPhysics = tag.length > 0;
    var frame = 0, i;
    for (i = 0; i < total; i++) {
      if (i === p1Count) frame = 0;
      var packed = r.varint();
      var inp = newInput(0, 1, i >= p1Count, false, 0);
      if (m.platformer) {
        frame = (frame + Math.floor(packed / 8)) >>> 0;
        inp.button = Math.floor(packed / 2) & 0x03;
      } else {
        frame = (frame + Math.floor(packed / 2)) >>> 0;
        inp.button = 1;
      }
      inp.down = (packed % 2) === 1;
      inp.frame = (frame + 1) >>> 0;
      if (hasPhysics) {
        var blen = r.varint();
        if (blen > r.left()) throw new Error("bad GDR2 physics block");
        var blockEnd = r.pos + blen;
        if (blen >= 12) {
          var fx = newFix(inp.frame);
          var x = Math.fround(r.f32()), y = Math.fround(r.f32()), rot = Math.fround(r.f32());
          if (inp.player2) {
            fx.hasP2X = fx.hasP2Y = fx.hasP2R = true;
            fx.p2x = x; fx.p2y = y; fx.p2r = rot;
          } else {
            fx.hasP1X = fx.hasP1Y = fx.hasP1R = true;
            fx.p1x = x; fx.p1y = y; fx.p1r = rot;
          }
          m.fixes.push(fx);
        }
        r.seek(blockEnd);
      }
      m.inputs.push(inp);
      if (!r.ok()) throw new Error("truncated GDR2 inputs");
    }
    sortInputs(m);
    recomputeLastFrame(m);
    if (m.lastFrame === 0) m.lastFrame = Math.trunc(m.duration * m.tps) >>> 0;
    m.twoPlayer = p1Count !== total;
    return m;
  }

  var TCM_HEADER = [0x9f, 0x88, 0x89, 0x84, 0x9f, 0x3b, 0x1d, 0xd8, 0xcc, 0xa1, 0x86, 0x8a, 0x88, 0x99, 0x84, 0x00];

  function tcmFinish(m) {
    sortInputs(m);
    recomputeLastFrame(m);
    m.twoPlayer = anyTwoPlayer(m);
    return m;
  }

  function readTcmV1(r, m) {
    var count = r.varint(), i;
    for (i = 0; i < count && r.ok(); i++) {
      var frame = r.varint() >>> 0;
      var byte = r.u8();
      var lo = byte & 0x07;
      if (lo < 3) {
        m.inputs.push(newInput(frame, lo + 1, (byte & 0x40) !== 0, (byte & 0x80) !== 0, 0));
      } else if (lo <= 5) {
        m.checkpoints.push({ frame: frame, percent: 0 });
      }
    }
    if (!r.ok()) throw new Error("truncated TCM v1 inputs");
    return tcmFinish(m);
  }

  function readTcmV2(r, m) {
    var current = r.varint() >>> 0, lastDelta = 0, state = 0, blob = 0, hasMagic = false, i;
    while (r.ok()) {
      if (state === 0) {
        if (r.left() === 0) break;
        var byte = r.u8();
        var desc = (byte >>> 5) & 0x07;
        blob = (desc >>> 1) & 0x03;
        hasMagic = (desc & 0x01) !== 0;
        var inputData = byte & 0x03;
        if (inputData > 0) {
          m.inputs.push(newInput(current, inputData, (byte & 0x08) !== 0, (byte & 0x04) !== 0, 0));
          state = 1;
        } else {
          var custom = (byte >>> 2) & 0x03;
          var extra = (byte & 0x10) !== 0;
          if (custom === 3) state = extra ? 1 : 2;
          else { current = 0; state = extra ? 3 : 1; }
        }
      } else if (state === 1) {
        var value = 0;
        if (blob === 1) value = r.u8();
        else if (blob === 2) { var lo = r.u8(), hi = r.u8(); value = lo | (hi << 8); }
        else if (blob === 3) value = r.u32le();
        var delta = (hasMagic ? lastDelta : 0) + value;
        if (delta !== 0) lastDelta = delta;
        current = (current + (delta >>> 0)) >>> 0;
        state = 0;
      } else if (state === 2) {
        var tps = Math.fround(r.f32le());
        m.tpsChanges.push({ frame: current, tps: tps });
        state = 1;
      } else {
        r.u64le();
        state = 1;
      }
    }
    if (!r.ok()) throw new Error("truncated TCM v2 inputs");
    return tcmFinish(m);
  }

  function readTcm(data) {
    if (data.length < 16 + 64) throw new Error("TCM too small");
    for (var i = 0; i < 16; i++) if (data[i] !== TCM_HEADER[i]) throw new Error("not a TCM file");
    var meta = data.subarray(16, 80);
    var dv = new DataView(meta.buffer, meta.byteOffset, meta.byteLength);
    var version = meta[0], flags = meta[2];
    var tpsOrDt = dv.getFloat32(4, true);
    var tps = tpsOrDt;
    if (version === 2 && (flags & 0x02) === 0) tps = tpsOrDt > 0 ? 1.0 / tpsOrDt : 240;
    var seed = version === 2 ? Number(dv.getBigUint64(8, true)) : 0;
    var r = new ByteReader(data, 80, data.length);
    var m = newMacro();
    m.tps = Math.fround(tps > 0 ? tps : 240);
    m.framerate = m.tps;
    m.botName = "tcbot";
    if (version === 2 && seed !== 0) { m.seed = seed; m.seedSet = true; }
    if (version === 1) return readTcmV1(r, m);
    if (version === 2) return readTcmV2(r, m);
    throw new Error("unsupported TCM version");
  }

  function writeTcm(macro) {
    var w = new ByteWriter();
    w.raw(TCM_HEADER);
    var meta = new Uint8Array(64);
    meta[0] = 1;
    var tps = macro.tps > 0 ? macro.tps : 240;
    sdv.setFloat32(0, tps, true);
    for (var i = 0; i < 4; i++) meta[4 + i] = sdv.getUint8(i);
    w.raw(meta);
    w.varint(macro.inputs.length);
    for (i = 0; i < macro.inputs.length; i++) {
      var inp = macro.inputs[i];
      w.varint(inp.frame);
      var b = (inp.button - 1) & 0x03;
      if (inp.down) b |= 0x80;
      if (inp.player2) b |= 0x40;
      w.u8(b);
    }
    w.u8(0xCC);
    return w.finish();
  }

  function readOmega(data) {
    if (data.length < 8 || data[0] !== 0x4F || data[1] !== 0x4D || data[2] !== 0x45 || data[3] !== 0x47 || data[4] !== 0x41) throw new Error("not an OMEGA macro");
    if (data[5] !== 1) throw new Error("unsupported OMEGA version");
    var parse = function (interleaved) {
      var r = new ByteReader(data);
      r.seek(6);
      var tps = r.u16le();
      var count = r.varint();
      if (!r.ok() || count > r.left() / 2) return null;
      var deltas = [], flags = [], i;
      if (interleaved) {
        for (i = 0; i < count; i++) { deltas.push(r.varint()); flags.push(r.u8()); }
      } else {
        for (i = 0; i < count; i++) deltas.push(r.varint());
        for (i = 0; i < count; i++) flags.push(r.u8());
      }
      if (!r.ok() || r.pos !== data.length) return null;
      var m = newMacro();
      m.tps = tps ? Math.fround(tps) : 240;
      var frame = 0;
      for (i = 0; i < deltas.length; i++) {
        frame += deltas[i];
        if (frame > 0x7FFFFFFF) return null;
        var fl = flags[i];
        var btn = (fl >>> 3) & 3;
        if (btn === 0) btn = 1;
        m.inputs.push(newInput((frame + 1) >>> 0, btn, (fl & 2) !== 0, (fl & 1) !== 0, 0));
      }
      return m;
    };
    var m = parse(true) || parse(false);
    if (!m) throw new Error("corrupt OMEGA macro");
    if (!m.inputs.length) throw new Error("no inputs in OMEGA macro");
    m.framerate = m.tps;
    m.botName = "OMEGA";
    m.botVersion = "1";
    return tcmFinish(m);
  }

  function writeOmega(macro) {
    var ins = macro.inputs.slice();
    ins.sort(function (a, b) { return a.frame - b.frame; });
    var w = new ByteWriter();
    w.ascii("OMEGA");
    w.u8(1);
    w.u16le(clamp(lround(macro.tps), 1, 65535));
    w.varint(ins.length);
    var prevTick = 0;
    for (var i = 0; i < ins.length; i++) {
      var inp = ins[i];
      var tick = inp.frame > 0 ? inp.frame - 1 : 0;
      w.varint(tick - prevTick);
      prevTick = tick;
      var flags = (inp.down ? 1 : 0) | (inp.player2 ? 2 : 0) | ((inp.button & 3) << 3);
      w.u8(flags);
    }
    return w.finish();
  }

  function tryEchoPlain(s, m) {
    var lines = s.split("\n");
    if (!lines.length) return false;
    var firstLine = lines[0].replace(/\r$/, "").trim();
    if (!firstLine) return false;
    var firstTokens = firstLine.split(/\s+/);
    if (firstTokens.length !== 1) return false;
    var fps = Number(firstTokens[0]);
    if (!isFinite(fps) || fps < 1) return false;
    m = newMacro();
    m.tps = Math.fround(fps);
    var tokens = [];
    for (var i = 1; i < lines.length; i++) {
      var t = lines[i].trim();
      if (t) tokens = tokens.concat(t.split(/\s+/));
    }
    for (var k = 0; k + 2 < tokens.length; k += 3) {
      var f = Number(tokens[k]), h = Number(tokens[k + 1]), p = Number(tokens[k + 2]);
      if (!isFinite(f) || !isFinite(h) || !isFinite(p)) break;
      if (f < 0) continue;
      m.inputs.push(newInput(Math.trunc(f) + 1, 1, p !== 0, h !== 0, 0));
    }
    if (!m.inputs.length) return false;
    m.framerate = m.tps;
    m.botName = "Echo (plain text)";
    m.botVersion = "txt";
    return m;
  }

  function readText(data) {
    var s = td.decode(data), m = tryEchoPlain(s, null);
    if (m) {
      sortInputs(m); recomputeLastFrame(m); m.twoPlayer = anyTwoPlayer(m);
      return m;
    }
    m = newMacro();
    var lines = s.split("\n");
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].replace(/\r$/, "");
      if (!line || line[0] === "#") continue;
      if (line.lastIndexOf("tps=", 0) === 0) {
        var v = parseFloat(line.slice(4));
        if (v > 0) m.tps = Math.fround(v);
        continue;
      }
      var parts = line.replace(/,/g, " ").trim().split(/\s+/);
      if (parts.length < 3) continue;
      var t = parseFloat(parts[0]), b = parseFloat(parts[1]), d = parseFloat(parts[2]);
      var p = parts.length > 3 ? parseFloat(parts[3]) : 0;
      if (!isFinite(t) || !isFinite(b) || !isFinite(d)) continue;
      t = Math.trunc(t); b = Math.trunc(b); d = Math.trunc(d); p = isFinite(p) ? Math.trunc(p) : 0;
      if (b < 1 || b > 3) continue;
      m.inputs.push(newInput((t + 1) >>> 0, b, p !== 0, d !== 0, 0));
    }
    if (!m.inputs.length) throw new Error("no inputs in text macro");
    m.framerate = m.tps;
    m.botName = "Plain text";
    m.botVersion = "txt";
    return tcmFinish(m);
  }

  function fmtG(v, digits) {
    if (!isFinite(v)) return "0";
    if (Number.isInteger(v)) return String(v);
    var s = Number(v).toPrecision(digits);
    if (s.indexOf("e") >= 0) {
      var parts = s.split("e");
      var mant = parts[0];
      if (mant.indexOf(".") >= 0) mant = mant.replace(/0+$/, "").replace(/\.$/, "");
      var exp = parseInt(parts[1], 10);
      return mant + "e" + (exp >= 0 ? "+" : "-") + String(Math.abs(exp)).padStart(2, "0");
    }
    if (s.indexOf(".") >= 0) s = s.replace(/0+$/, "").replace(/\.$/, "");
    return s;
  }

  function writeText(macro) {
    var ins = macro.inputs.slice();
    ins.sort(function (a, b) { return a.frame - b.frame; });
    var out = "tps=" + fmtG(macro.tps, 6) + "\n";
    for (var i = 0; i < ins.length; i++) {
      var inp = ins[i];
      var tick = inp.frame > 0 ? inp.frame - 1 : 0;
      out += tick + " " + inp.button + " " + (inp.down ? 1 : 0) + " " + (inp.player2 ? 1 : 0) + "\n";
    }
    return te.encode(out);
  }

  function xdToF(s, d) {
    var v = parseFloat(s);
    return isNaN(v) ? (d === undefined ? 0 : d) : v;
  }
  function fmtXd(v) {
    if (Math.abs(v - lround(v)) < 1e-9) return String(lround(v));
    return fmtG(v, 6);
  }

  function readXd(data) {
    var s = td.decode(data), lines = s.split("\n"), m = newMacro();
    m.tps = 240;
    var mult = 1, i;
    for (i = 0; i < lines.length; i++) {
      var line = lines[i].replace(/\r$/, "");
      if (!line) continue;
      var a = line.split("|");
      if (a.length < 4) {
        var fps = xdToF(a[0], 240);
        if (a[0] === "android") { mult = 4; m.tps = 240; }
        else { mult = fps > 0 ? 240 / fps : 1; m.tps = fps > 0 ? fps : 240; }
        continue;
      }
      var frame = lround(xdToF(a[0]) * mult);
      var btn = lround(xdToF(a[2]));
      var posOnly = a.length > 4 && a[4] === "1";
      if (!posOnly) {
        var inp = newInput((frame + 1) >>> 0, btn & 0xFF, a[3] === "1", a[1] === "1", 0);
        if (btn >= 1 && btn <= 3 && frame >= 0) m.inputs.push(inp);
        continue;
      }
      if (a.length > 12 && frame >= 1) {
        var x1 = Math.fround(xdToF(a[5])), y1 = Math.fround(xdToF(a[6]));
        var x2 = Math.fround(xdToF(a[11])), y2 = Math.fround(xdToF(a[12]));
        if (x1 === 0 && y1 === 0 && x2 === 0 && y2 === 0) continue;
        var fx = newFix(frame >>> 0);
        if (x1 !== 0 || y1 !== 0) { fx.hasP1X = fx.hasP1Y = true; fx.p1x = x1; fx.p1y = y1; }
        if (x2 !== 0 || y2 !== 0) { fx.hasP2X = fx.hasP2Y = true; fx.p2x = x2; fx.p2y = y2; }
        if (fx.hasP1X || fx.hasP2X) m.fixes.push(fx);
      }
    }
    if (!m.inputs.length) throw new Error("no inputs in xd file");
    m.framerate = m.tps;
    m.botName = "xdBot (legacy)";
    m.botVersion = "xd";
    m.fixes.sort(function (a, b) { return a.frame - b.frame; });
    sortInputs(m);
    recomputeLastFrame(m);
    m.twoPlayer = anyTwoPlayer(m);
    return m;
  }

  function writeXd(macro) {
    var fps = macro.tps > 0 ? macro.tps : 240;
    var tFor = function (tick) { return tick * fps / 240.0; };
    var out = fmtG(fps, 6) + "\n";
    var items = [], i;
    for (i = 0; i < macro.inputs.length; i++) items.push({ frame: macro.inputs[i].frame, isFix: false, inp: macro.inputs[i], fx: null });
    for (i = 0; i < macro.fixes.length; i++) {
      var fx = macro.fixes[i];
      if (fx.hasP1X || fx.hasP1Y || fx.hasP2X || fx.hasP2Y) items.push({ frame: fx.frame, isFix: true, inp: null, fx: fx });
    }
    items.sort(function (a, b) {
      if (a.frame !== b.frame) return a.frame - b.frame;
      return (a.isFix ? 1 : 0) - (b.isFix ? 1 : 0);
    });
    for (i = 0; i < items.length; i++) {
      var it = items[i];
      if (!it.isFix) {
        var tick = it.inp.frame > 0 ? it.inp.frame - 1 : 0;
        out += fmtXd(tFor(tick)) + (it.inp.down ? "|1|" : "|0|") + it.inp.button + (it.inp.player2 ? "|1\n" : "|0\n");
      } else {
        out += fmtXd(tFor(it.fx.frame)) + "|0|1|0|1|" + fmtG(it.fx.p1x, 6) + "|" + fmtG(it.fx.p1y, 6) +
          "|0|0|0|0|" + fmtG(it.fx.p2x, 6) + "|" + fmtG(it.fx.p2y, 6) + "\n";
      }
    }
    return te.encode(out);
  }

  function cmlStringKey(index) {
    var i = BigInt(index);
    return Number((i * 0x3dn + 0xa7n + ((i >> 1n) * 0x11n)) & 0xFFn);
  }

  function CmlBitReader(data, encodedStrings) {
    this.data = data; this.pos = 0; this.buf = 0; this.bitsLeft = 0; this.ok = true; this.encodedStrings = encodedStrings;
  }
  CmlBitReader.prototype = {
    bit: function () {
      if (this.bitsLeft === 0) {
        if (this.pos >= this.data.length) { this.ok = false; return 0; }
        this.buf = this.data[this.pos++];
        this.bitsLeft = 8;
      }
      this.bitsLeft--;
      return (this.buf >>> this.bitsLeft) & 1;
    },
    bits: function (n) {
      var v = 0;
      for (var i = 0; i < n; i++) v = v * 2 + this.bit();
      return v;
    },
    byte: function () { return this.bits(8); },
    f32: function () { return bitsF32(this.bits(32) >>> 0); },
    varu: function () {
      var v = 0, shift = 0;
      for (;;) {
        var cont = this.bit();
        var chunk = this.bits(7);
        v += chunk * Math.pow(2, shift);
        shift += 7;
        if (!cont) return v;
        if (shift >= 64) { this.ok = false; return 0; }
      }
    },
    vari: function () {
      var v = this.varu();
      return v % 2 === 1 ? -((v + 1) / 2) : v / 2;
    },
    str: function () {
      var len = this.varu(), bytes = [];
      for (var i = 0; i < len; i++) {
        var b = this.byte();
        if (this.encodedStrings) b ^= cmlStringKey(i);
        bytes.push(b);
        if (!this.ok) break;
      }
      return td.decode(Uint8Array.from(bytes));
    }
  };

  function CmlByteCursor(bytes, encodedStrings) {
    this.r = new ByteReader(bytes);
    this.encodedStrings = encodedStrings;
  }
  CmlByteCursor.prototype = {
    vari: function () {
      var v = this.r.varint();
      return v % 2 === 1 ? -((v + 1) / 2) : v / 2;
    },
    varu: function () { return this.r.varint(); },
    boolean: function () { return this.r.u8() !== 0; },
    f32: function () { return this.r.f32le(); },
    str: function () {
      var len = this.r.varint();
      var bytes = this.r.span(len), out = new Uint8Array(bytes.length);
      for (var i = 0; i < bytes.length; i++) {
        var b = bytes[i];
        if (this.encodedStrings) b ^= cmlStringKey(i);
        out[i] = b;
      }
      return td.decode(out);
    },
    ok: function () { return this.r.ok(); }
  };

  function cmlApplyFix(m, frame, accum, scale, p1Valid, p2Valid, presentMask, v7) {
    var fx = newFix(frame);
    var set = function (idx, prop, hasProp) {
      fx[hasProp] = v7 ? ((presentMask & (1 << idx)) !== 0) : true;
      fx[prop] = Math.fround(accum[idx] / scale);
    };
    if (p1Valid) {
      set(0, "p1x", "hasP1X"); set(1, "p1y", "hasP1Y"); set(2, "p1r", "hasP1R");
    }
    if (p2Valid) {
      set(3, "p2x", "hasP2X"); set(4, "p2y", "hasP2Y"); set(5, "p2r", "hasP2R");
    }
    if (fx.hasP1X || fx.hasP1Y || fx.hasP1R || fx.hasP2X || fx.hasP2Y || fx.hasP2R) m.fixes.push(fx);
  }

  function readCmlV7(payload, encodedStrings) {
    var b = new CmlBitReader(payload, encodedStrings), m = newMacro();
    m.author = b.str();
    b.str();
    var duration = b.f32();
    b.f32(); b.f32();
    var fps = b.f32();
    b.vari(); b.vari(); b.bit();
    b.vari();
    m.botName = b.str();
    m.botVersion = b.str();
    var seedField = b.varu();
    m.levelName = b.str();
    if (!b.ok) throw new Error("truncated CML v7 header");
    m.duration = duration;
    m.tps = Math.fround(fps > 0 ? fps : 240);
    m.framerate = m.tps;
    if (seedField !== 0) { m.seed = seedField; m.seedSet = true; }

    var inputCount = b.varu(), subtick = 0, i, idx;
    for (i = 0; i < inputCount && b.ok; i++) {
      var delta = b.bit() ? 1000000 : b.vari();
      subtick += delta;
      var flags = b.byte();
      var inp = newInput(Math.max(0, Math.trunc(subtick / 1000000)) + 1, 1, (flags & 0x02) !== 0, (flags & 0x01) !== 0, 0);
      var btn = (flags >>> 2) & 0x0F;
      inp.button = btn === 0 ? 1 : btn;
      m.inputs.push(inp);
    }
    var fixCount = b.varu(), accum = [0, 0, 0, 0, 0, 0], p1Valid = false, p2Valid = false, base = 0;
    for (i = 0; i < fixCount && b.ok; i++) {
      var fd = b.bit() ? 1000000 : b.vari();
      base += fd;
      var frame = Math.max(0, Math.trunc(base / 1000000));
      var fb = b.byte();
      for (idx = 0; idx < 6; idx++) if (fb & (1 << idx)) accum[idx] += b.vari();
      if (fb & 0x40) p1Valid = b.bit() !== 0;
      if (fb & 0x80) p2Valid = b.bit() !== 0;
      cmlApplyFix(m, frame + 1, accum, 1000000, p1Valid, p2Valid, fb, true);
    }
    if (!b.ok) throw new Error("truncated CML v7 payload");
    sortInputs(m); recomputeLastFrame(m); m.twoPlayer = anyTwoPlayer(m);
    return m;
  }

  function readCmlBytePath(payload, encodedStrings, version) {
    var c = new CmlByteCursor(payload, encodedStrings), m = newMacro();
    m.author = c.str();
    c.str(); c.f32();
    var duration = c.f32();
    c.f32();
    var fps = c.f32();
    c.vari(); c.vari(); c.boolean(); c.vari();
    m.botName = c.str();
    m.botVersion = c.str();
    var seedField = c.varu();
    m.levelName = c.str();
    if (!c.ok()) throw new Error("truncated CML header");
    m.duration = duration;
    m.tps = Math.fround(fps > 0 ? fps : 240);
    m.framerate = m.tps;
    if (seedField !== 0) { m.seed = seedField; m.seedSet = true; }

    var scaled = version >= 5;
    var scaleDiv = scaled ? 1000000 : 1;
    var fixScale = scaled ? 1000000 : 1000;
    var flatGroups = version === 1 || (version >= 5 && version <= 6);
    var inputCount = c.varu(), frameAcc = 0, i, idx;
    for (i = 0; i < inputCount && c.ok(); i++) {
      frameAcc += c.vari();
      var flags = c.r.u8();
      var inp = newInput(Math.max(0, Math.trunc(frameAcc / scaleDiv)) + 1, 1, (flags & 0x02) !== 0, (flags & 0x01) !== 0, 0);
      var btn = (flags >>> 2) & 0x0F;
      inp.button = btn === 0 ? 1 : btn;
      m.inputs.push(inp);
    }
    var fixCount = c.varu(), accum = [0, 0, 0, 0, 0, 0], p1Valid = true, p2Valid = true, baseFrame = 0;
    for (var g = 0; g < fixCount && c.ok(); g++) {
      baseFrame += c.vari();
      var groupStart = baseFrame, groupLen = flatGroups ? 1 : c.varu();
      for (var off = 0; off < groupLen && c.ok(); off++) {
        var cur = Math.trunc((groupStart + off) / scaleDiv);
        var frame = Math.max(0, cur);
        var fb = c.r.u8();
        for (idx = 0; idx < 6; idx++) if (fb & (1 << idx)) accum[idx] += c.vari();
        if (fb & 0x40) p1Valid = c.boolean();
        if (fb & 0x80) p2Valid = c.boolean();
        cmlApplyFix(m, frame + 1, accum, fixScale, p1Valid, p2Valid, fb, false);
      }
      if (!flatGroups && groupLen > 0) baseFrame += groupLen - 1;
    }
    if (!c.ok()) throw new Error("truncated CML payload");
    sortInputs(m); recomputeLastFrame(m); m.twoPlayer = anyTwoPlayer(m);
    return m;
  }

  function readCml(data) {
    if (data.length < 6) throw new Error("CML too small");
    var encodedStrings = true;
    if (data[0] === 0x43 && data[1] === 0x4D && data[2] === 0x4C && data[3] === 0x00) {
      encodedStrings = false;
    } else if (!(data[0] === 0xD7 && data[1] === 0x8A && data[2] === 0x3E && data[3] === 0x91)) {
      throw new Error("not a CML file");
    }
    var r = new ByteReader(data.subarray(4));
    var version = r.varint();
    if (!r.ok()) throw new Error("truncated CML version");
    if (version >= 5 && version <= 7) {
      var decompressedSize = r.varint();
      if (!r.ok()) throw new Error("truncated CML header");
      var gzipData = data.subarray(4 + r.pos);
      if (decompressedSize > 512 * 1024 * 1024) throw new Error("CML payload too large");
      var payload;
      try { payload = inflateAuto(gzipData); } catch (e) { throw new Error("CML gzip decompress failed"); }
      if (version === 7) return readCmlV7(payload, encodedStrings);
      return readCmlBytePath(payload, encodedStrings, version);
    }
    if (version >= 1 && version <= 3) return readCmlBytePath(data.subarray(4 + r.pos), encodedStrings, version);
    throw new Error("unsupported CML version");
  }

  function writeCmlString(w, s) {
    var bytes = te.encode(s);
    w.varint(bytes.length);
    for (var i = 0; i < bytes.length; i++) w.u8(bytes[i] ^ cmlStringKey(i));
  }
  function cmlFixed(v) { return lround(Math.fround(v) * 1000); }

  function writeCmlFrameFix(w, row, accum, state) {
    var target = accum.slice(), i;
    for (i = 0; i < 3; i++) {
      if (row.mask1[i]) target[i] = cmlFixed(row.v1[i]);
      if (row.mask2[i]) target[3 + i] = cmlFixed(row.v2[i]);
    }
    var flags = 0;
    for (i = 0; i < 6; i++) if (target[i] !== accum[i]) flags |= (1 << i);
    if (row.hasP1 !== state.p1Valid) flags |= 0x40;
    if (row.hasP2 !== state.p2Valid) flags |= 0x80;
    w.u8(flags);
    for (i = 0; i < 6; i++) {
      if (flags & (1 << i)) {
        w.zigzag(target[i] - accum[i]);
        accum[i] = target[i];
      }
    }
    if (flags & 0x40) { w.u8(row.hasP1 ? 1 : 0); state.p1Valid = row.hasP1; }
    if (flags & 0x80) { w.u8(row.hasP2 ? 1 : 0); state.p2Valid = row.hasP2; }
  }

  function writeCml(macro) {
    var stored = function (frame) { return frame > 0 ? frame - 1 : 0; };
    var tps = macro.tps > 0 ? macro.tps : 240;
    var inputs = macro.inputs.slice();
    inputs.sort(function (a, b) { return stored(a.frame) - stored(b.frame); });
    var lastStored = 0, i;
    for (i = 0; i < inputs.length; i++) lastStored = Math.max(lastStored, stored(inputs[i].frame));

    var fixRows = new Map();
    for (i = 0; i < macro.fixes.length; i++) {
      var fx = macro.fixes[i], key = stored(fx.frame), row = fixRows.get(key);
      if (!row) {
        row = { mask1: [false, false, false], mask2: [false, false, false], v1: [0, 0, 0], v2: [0, 0, 0], hasP1: false, hasP2: false };
        fixRows.set(key, row);
      }
      if (fx.hasP1X) { row.mask1[0] = true; row.v1[0] = fx.p1x; }
      if (fx.hasP1Y) { row.mask1[1] = true; row.v1[1] = fx.p1y; }
      if (fx.hasP1R) { row.mask1[2] = true; row.v1[2] = fx.p1r; }
      if (fx.hasP2X) { row.mask2[0] = true; row.v2[0] = fx.p2x; }
      if (fx.hasP2Y) { row.mask2[1] = true; row.v2[1] = fx.p2y; }
      if (fx.hasP2R) { row.mask2[2] = true; row.v2[2] = fx.p2r; }
      row.hasP1 = row.mask1[0] || row.mask1[1] || row.mask1[2];
      row.hasP2 = row.mask2[0] || row.mask2[1] || row.mask2[2];
    }
    var keys = Array.from(fixRows.keys()).sort(function (a, b) { return a - b; });
    var groups = [];
    for (i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (groups.length && groups[groups.length - 1][groups[groups.length - 1].length - 1].frame + 1 === k) {
        groups[groups.length - 1].push({ frame: k, row: fixRows.get(k) });
      } else {
        groups.push([{ frame: k, row: fixRows.get(k) }]);
      }
    }

    var w = new ByteWriter();
    w.u8(0xD7); w.u8(0x8A); w.u8(0x3E); w.u8(0x91);
    w.varint(3);
    writeCmlString(w, macro.author);
    writeCmlString(w, "");
    w.f32le(0); w.f32le(Math.fround(macro.duration)); w.f32le(1); w.f32le(Math.fround(tps));
    w.zigzag(0); w.zigzag(0); w.u8(0); w.zigzag(lastStored);
    writeCmlString(w, macro.botName);
    writeCmlString(w, macro.botVersion);
    w.varint(macro.seedSet ? Math.trunc(macro.seed) : 0);
    writeCmlString(w, macro.levelName);

    w.varint(inputs.length);
    var prev = 0;
    for (i = 0; i < inputs.length; i++) {
      var inp = inputs[i], f = stored(inp.frame);
      w.zigzag(f - prev);
      prev = f;
      var btn = inp.button < 1 ? 1 : inp.button > 3 ? 3 : inp.button;
      w.u8((btn << 2) | (inp.player2 ? 0x02 : 0) | (inp.down ? 0x01 : 0));
    }

    w.varint(groups.length);
    var accum = [0, 0, 0, 0, 0, 0], state = { p1Valid: true, p2Valid: true }, baseFrame = 0;
    for (i = 0; i < groups.length; i++) {
      var group = groups[i], groupStart = group[0].frame;
      w.zigzag(groupStart - baseFrame);
      w.varint(group.length);
      for (var j = 0; j < group.length; j++) writeCmlFrameFix(w, group[j].row, accum, state);
      baseFrame = groupStart + group.length - 1;
    }
    return w.finish();
  }

  function readN(r, n) {
    var v = 0, mul = 1;
    for (var i = 0; i < n; i++) { v += r.u8() * mul; mul *= 256; }
    return v;
  }
  function writeN(w, v, n) {
    for (var i = 0; i < n; i++) { w.u8(Math.floor(v / Math.pow(2, i * 8)) & 0xFF); }
  }
  function slcLevelFor(state) {
    if (state < 0x100) return 0;
    if (state < 0x10000) return 1;
    if (state < 0x100000000) return 2;
    return 3;
  }
  function slcPlayerState(delta, inp) {
    return delta * 16 + ((inp.button & 0x03) << 2) + (inp.player2 ? 0x02 : 0) + (inp.down ? 0x01 : 0);
  }

  function SlcWalk(m) {
    this.m = m; this.frame = 0; this.attempt = 0;
    this.tps = 240; this.startTps = 240; this.seed = 0;
  }
  SlcWalk.prototype = {
    press: function (btn, down, p2) {
      var local = this.frame - this.attempt;
      if (local > 0x7FFFFFFF) return;
      this.m.inputs.push(newInput((local >>> 0) + 1, btn, p2, down, 0));
    },
    restart: function (newSeed, hasSeed) {
      this.m.inputs = [];
      this.m.fixes = [];
      this.m.tpsChanges = [];
      this.startTps = this.tps;
      this.attempt = this.frame + 1;
      if (hasSeed) this.seed = newSeed;
    },
    setTps: function (v) {
      if (!isFinite(v) || v < 1) return;
      this.tps = v;
      if (this.frame <= this.attempt) this.startTps = v;
      else if (this.frame - this.attempt <= 0x7FFFFFFF) {
        this.m.tpsChanges.push({ frame: ((this.frame - this.attempt) >>> 0) + 1, tps: Math.fround(v) });
      }
    },
    finishShared: function () {
      var m = this.m;
      m.tps = Math.fround(this.startTps);
      m.framerate = m.tps;
      if (this.seed !== 0) { m.seed = this.seed; m.seedSet = true; }
      m.botName = "Silicate";
      sortInputs(m); recomputeLastFrame(m); m.twoPlayer = anyTwoPlayer(m);
    }
  };

  function readSlc2Data(data) {
    var r = new ByteReader(data);
    r.seek(4);
    var m = newMacro(), w = new SlcWalk(m);
    var tps = r.f64le();
    w.tps = w.startTps = (isFinite(tps) && tps >= 1) ? tps : 240;
    var metaSize = r.u64le();
    if (!r.ok() || metaSize > r.left()) return null;
    if (metaSize >= 8) { var keep = r.pos; w.seed = r.u64le(); r.seek(keep); }
    r.seek(r.pos + metaSize);
    var length = r.u64le(), blobCount = r.u64le();
    if (!r.ok() || blobCount > r.left() / 24 || length > 200000000) return null;
    var blobs = [], i;
    for (i = 0; i < blobCount; i++) {
      var size = r.u64le(), start = r.u64le(), len = r.u64le();
      blobs.push({ size: size, start: start, len: len });
    }
    for (i = 0; i < blobs.length; i++) {
      var b = blobs[i];
      if (b.size < 1 || b.size > 8) return null;
      for (var j = 0; j < b.len && r.ok(); j++) {
        var st = readN(r, b.size);
        w.frame += Math.floor(st / 32);
        var low = st % 32;
        var type = (low >>> 2) & 7, p2 = (low & 2) !== 0, hold = (low & 1) !== 0;
        if (type === 7) w.setTps(r.f64le());
        else if (type >= 1 && type <= 3) w.press(type, hold, p2);
        else if (type === 4 || type === 5) w.restart(0, false);
      }
    }
    if (!r.ok() || !m.inputs.length) return null;
    w.finishShared();
    m.botVersion = "SLC2";
    return m;
  }

  function readSlc1Data(data) {
    if (data.length < 12) return null;
    var r = new ByteReader(data);
    var tps = r.f64le(), len = r.u32le();
    if (!(tps >= 1 && tps < 1e7) || len > Math.floor((data.length - 12) / 4)) return null;
    var m = newMacro();
    m.tps = Math.fround(tps);
    for (var k = 0; k < len; k++) {
      var st = r.u32le();
      var btn = (st & 6) >>> 1;
      if (btn < 1 || btn > 3) continue;
      m.inputs.push(newInput((st >>> 4) + 1, btn, (st & 8) !== 0, (st & 1) !== 0, 0));
    }
    var at = 12 + 4 * len;
    if (data.length >= at + 8) {
      var sr = new ByteReader(data, at);
      var seed = sr.u64le();
      if (seed !== 0) { m.seed = seed; m.seedSet = true; }
    }
    if (!m.inputs.length) return null;
    m.framerate = m.tps;
    m.botName = "Silicate";
    m.botVersion = "SLC1";
    sortInputs(m); recomputeLastFrame(m); m.twoPlayer = anyTwoPlayer(m);
    return m;
  }

  function readSlc3(data) {
    var magic = "";
    for (var mi = 0; mi < 8 && mi < data.length; mi++) magic += String.fromCharCode(data[mi]);
    if (magic !== "SLC3RPLY") {
      var mv = null;
      if (magic.slice(0, 4) === "SILL") mv = readSlc2Data(data);
      var mv1 = mv || readSlc1Data(data);
      if (!mv1) throw new Error("not an SLC3 file");
      return mv1;
    }
    var r = new ByteReader(data);
    r.seek(8);
    var metaSize = r.u16le();
    if (metaSize < 24 || metaSize > r.left()) throw new Error("bad SLC3 metadata size");
    var m = newMacro();
    m.tps = Math.fround(r.f64le());
    if (!(m.tps > 0)) m.tps = 240;
    m.framerate = m.tps;
    var seed = r.u64le();
    if (seed !== 0) { m.seed = seed; m.seedSet = true; }
    r.u32le(); r.u32le();
    r.seek(r.pos + (metaSize - 24));
    m.botName = "Silicate";
    m.botVersion = "SLC3";
    var lastFrame = 0;
    while (r.ok() && r.left() > 12) {
      var atomStart = r.pos;
      var atomId = r.u32le();
      var atomSize = r.u64le();
      if (!r.ok() || atomSize > r.left()) break;
      if (atomId !== 1) { r.seek(r.pos + atomSize); continue; }
      var count = r.u64le(), produced = 0;
      while (r.ok() && produced < count) {
        var header = r.u16le();
        var sectionId = header >>> 14;
        if (sectionId === 0 || sectionId === 1) {
          var deltaSize = (header >>> 12) & 0x03;
          var byteSize = 1 << deltaSize;
          var length = Math.pow(2, (header >>> 8) & 0x0F);
          var repeats = sectionId === 1 ? Math.pow(2, (header >>> 3) & 0x1F) : 1;
          var cluster = [], i;
          for (i = 0; i < length; i++) {
            var state = readN(r, byteSize);
            cluster.push({ delta: Math.floor(state / 16), btn: (state >>> 2) & 0x03, p2: (state & 2) !== 0, hold: (state & 1) !== 0 });
          }
          for (var rep = 0; rep < repeats; rep++) {
            for (i = 0; i < cluster.length; i++) {
              var raw = cluster[i];
              if (raw.btn === 0) {
                m.inputs.push(newInput(lastFrame, 1, raw.p2, true, 0));
                produced++;
                lastFrame = (lastFrame + raw.delta) >>> 0;
                m.inputs.push(newInput(lastFrame, 1, raw.p2, false, 0));
                produced++;
              } else {
                lastFrame = (lastFrame + raw.delta) >>> 0;
                m.inputs.push(newInput(lastFrame, raw.btn, raw.p2, raw.hold, 0));
                produced++;
              }
            }
          }
        } else if (sectionId === 2) {
          var specialType = (header >>> 10) & 0x0F;
          var dSize = (header >>> 8) & 0x03;
          var byteSize2 = 1 << dSize;
          var delta = readN(r, byteSize2);
          lastFrame = (lastFrame + delta) >>> 0;
          if (specialType === 3) {
            m.tpsChanges.push({ frame: lastFrame, tps: Math.fround(r.f64le()) });
          } else {
            r.u64le();
            m.checkpoints.push({ frame: lastFrame, percent: 0 });
          }
          produced++;
        } else {
          throw new Error("bad SLC3 section id");
        }
      }
      if (r.pos < atomStart + 12 + atomSize) r.seek(atomStart + 12 + atomSize);
    }
    if (!r.ok() && m.inputs.length) throw new Error("truncated SLC3");
    sortInputs(m); recomputeLastFrame(m); m.twoPlayer = anyTwoPlayer(m);
    return m;
  }

  function writeSlc3(macro) {
    var items = [], i;
    for (i = 0; i < macro.inputs.length; i++) items.push({ frame: macro.inputs[i].frame, isTps: false, input: macro.inputs[i], tps: 0 });
    for (i = 0; i < macro.tpsChanges.length; i++) items.push({ frame: macro.tpsChanges[i].frame, isTps: true, input: null, tps: macro.tpsChanges[i].tps });
    items.sort(function (a, b) { return a.frame - b.frame; });

    var sections = new ByteWriter(), prevFrame = 0;
    i = 0;
    while (i < items.length) {
      if (items[i].isTps) {
        var delta = items[i].frame - prevFrame;
        var level = slcLevelFor(delta);
        sections.u16le((2 << 14) | (3 << 10) | (level << 8));
        writeN(sections, delta, 1 << level);
        sections.f64le(items[i].tps);
        prevFrame = items[i].frame;
        i++;
        continue;
      }
      var run = 0;
      while (i + run < items.length && !items[i + run].isTps && run < 32768) run++;
      var chunk = 1;
      while (chunk * 2 <= run) chunk *= 2;
      var maxState = 0, runPrev = prevFrame, k;
      for (k = 0; k < chunk; k++) {
        maxState = Math.max(maxState, slcPlayerState(items[i + k].frame - runPrev, items[i + k].input));
        runPrev = items[i + k].frame;
      }
      var level2 = slcLevelFor(maxState);
      var countExp = 0;
      while (Math.pow(2, countExp + 1) <= chunk) countExp++;
      sections.u16le((level2 << 12) | (countExp << 8));
      var runPrev2 = prevFrame;
      for (k = 0; k < chunk; k++) {
        writeN(sections, slcPlayerState(items[i + k].frame - runPrev2, items[i + k].input), 1 << level2);
        runPrev2 = items[i + k].frame;
      }
      prevFrame = runPrev2;
      i += chunk;
    }

    var w = new ByteWriter(), secBytes = sections.finish();
    w.ascii("SLC3RPLY");
    w.u16le(64);
    w.f64le(macro.tps > 0 ? macro.tps : 240);
    w.u64le(macro.seedSet ? Math.trunc(macro.seed) : 0);
    w.u32le(1);
    w.u32le(0);
    for (var z = 0; z < 40; z++) w.u8(0);
    w.u32le(1);
    w.u64le(8 + secBytes.length);
    w.u64le(items.length);
    w.raw(secBytes);
    w.u8(0xCC);
    return w.finish();
  }

  function putVarNum(out, v) {
    if (typeof v === "bigint" || v > 0x1FFFFFFFFFFFFF || v < -0x1FFFFFFFFFFFFF) {
      var x = typeof v === "bigint" ? v : BigInt(Math.trunc(v));
      if (x < 0n) x = BigInt.asUintN(64, x);
      while (x >= 0x80n) { out.push(Number((x & 0x7Fn) | 0x80n)); x >>= 7n; }
      out.push(Number(x));
      return;
    }
    v = Math.trunc(v);
    if (v < 0) v = 0;
    while (v >= 0x80) { out.push((v % 128) | 0x80); v = Math.floor(v / 128); }
    out.push(v);
  }
  function zzEncNum(v) { return v >= 0 ? v * 2 : (-v) * 2 - 1; }
  function zzDecNum(v) { return v % 2 === 1 ? -((v + 1) / 2) : v / 2; }

  function XyzRd(bytes, start) {
    this.p = start || 0; this.e = bytes.length; this.ok = true; this.bytes = bytes;
  }
  XyzRd.prototype = {
    v: function () {
      var r = 0, s = 0, bytes = this.bytes;
      while (this.p < this.e) {
        var c = bytes[this.p++];
        r += (c & 0x7F) * Math.pow(2, s);
        if (!(c & 0x80)) return r;
        s += 7;
        if (s > 56) break;
      }
      this.ok = false;
      return 0;
    },
    b: function () {
      if (this.p >= this.e) { this.ok = false; return 0; }
      return this.bytes[this.p++];
    }
  };

  function xyzHash4(inp, i) {
    var x = inp[i] | (inp[i + 1] << 8) | (inp[i + 2] << 16) | (inp[i + 3] << 24);
    return (Math.imul(x, 2654435761) >>> 16) & 0xFFFF;
  }

  function xyzLz(inp) {
    var out = [], n = inp.length, i = 0, lit = 0;
    var head = new Int32Array(1 << 16).fill(-1);
    var flush = function (to, ml, off) {
      putVarNum(out, to - lit);
      for (var k = lit; k < to; k++) out.push(inp[k]);
      putVarNum(out, ml);
      if (ml) putVarNum(out, off);
    };
    while (i + 4 <= n) {
      var h = xyzHash4(inp, i);
      var c = head[h];
      head[h] = i;
      if (c >= 0) {
        var l = 0;
        while (i + l < n && inp[c + l] === inp[i + l] && l < (1 << 20)) l++;
        if (l >= 4) {
          flush(i, l, i - c);
          for (var k = 1; k < l && i + k + 4 <= n; k++) head[xyzHash4(inp, i + k)] = i + k;
          i += l;
          lit = i;
          continue;
        }
      }
      i++;
    }
    flush(n, 0, 0);
    return Uint8Array.from(out);
  }

  function xyzUnlz(packed, rawSize) {
    var r = new XyzRd(packed), out = [];
    for (;;) {
      var ll = r.v();
      if (!r.ok || ll > r.e - r.p || out.length + ll > rawSize) return null;
      for (var k = 0; k < ll; k++) out.push(packed[r.p++]);
      var ml = r.v();
      if (!r.ok) return null;
      if (ml === 0) break;
      var off = r.v();
      if (!r.ok || off === 0 || off > out.length || out.length + ml > rawSize) return null;
      var s = out.length - off;
      for (var m = 0; m < ml; m++) out.push(out[s + m]);
    }
    return out.length === rawSize ? Uint8Array.from(out) : null;
  }

  function f32Signed(v) { return f32Bits(v) | 0; }
  function xyzPredict(h, c) { return (Math.imul(h.a[c][0], 2) - h.a[c][1]) | 0; }
  function xyzPushHist(h, c, v) { h.a[c][1] = h.a[c][0]; h.a[c][0] = v; }

  function aHist() { return { q: [0, 0], t: [0, 0], n: 0 }; }
  var ANCHOR_SCALE = [1024, 1024, 256, 4096];
  function aClamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }
  function aPredictBig(h, t) {
    if (h.n === 0) return 0;
    if (h.n === 1 || h.t[0] === h.t[1]) return h.q[0];
    var q0 = BigInt(h.q[0]), q1 = BigInt(h.q[1]), t0 = BigInt(h.t[0]), t1 = BigInt(h.t[1]);
    var lim = 1n << 40n;
    var dq = q0 - q1; if (dq < -lim) dq = -lim; if (dq > lim) dq = lim;
    var dt = BigInt(t) - t0; if (dt < 0n) dt = 0n; if (dt > (1n << 20n)) dt = 1n << 20n;
    var span = t0 - t1;
    return Number(q0 + (dq * dt) / span);
  }
  function aPushBig(h, q, t) {
    h.q[1] = h.q[0]; h.t[1] = h.t[0]; h.q[0] = q; h.t[0] = t;
    if (h.n < 2) h.n++;
  }
  function xyzToQ(v, c) { return lround(v * ANCHOR_SCALE[c]); }
  function xyzFromQ(q, c) { return Math.fround(q / ANCHOR_SCALE[c]); }

  function xyzAlternates(ins) {
    var held = [false, false, false, false, false, false];
    for (var i = 0; i < ins.length; i++) {
      var inp = ins[i];
      var k = (((inp.button - 1) % 3) + 3) % 3 * 2 + (inp.p2 ? 1 : 0);
      if (inp.down === held[k]) return false;
      held[k] = inp.down;
    }
    return true;
  }

  function xyzEncodeBody(tps, ticks, seed, levelId, ins, fixes, tcs, tc, dl) {
    var b = [], i, c, k;
    putVarNum(b, tps);
    putVarNum(b, ticks);
    putVarNum(b, seed);
    putVarNum(b, zzEncNum(levelId));
    putVarNum(b, 0);
    var ex = dl && !xyzAlternates(ins);
    if (tc || dl) {
      putVarNum(b, (tc ? 2 : 0) | (dl ? 4 : 0) | (ex ? 8 : 0));
      if (tc) {
        putVarNum(b, tcs.length);
        var prevT = 0;
        for (i = 0; i < tcs.length; i++) {
          putVarNum(b, tcs[i].tick - prevT);
          putVarNum(b, tcs[i].tps);
          prevT = tcs[i].tick;
        }
      }
    }
    putVarNum(b, ins.length);
    putVarNum(b, fixes.length);
    if (dl) {
      var prev = 0, sh = ex ? 4 : 3, mul = 1 << sh;
      for (i = 0; i < ins.length; i++) {
        var xi = ins[i];
        var q = xi.tick * 16 + xi.sub;
        var st = ((((xi.button - 1) % 3) + 3) % 3 | (xi.p2 ? 4 : 0)) | (ex ? (xi.down ? 8 : 0) : 0);
        putVarNum(b, zzEncNum(q - prev) * mul + st);
        prev = q;
      }
    } else {
      var last = 0;
      for (i = 0; i < ins.length; i++) { putVarNum(b, ins[i].tick - last); last = ins[i].tick; }
      for (i = 0; i < ins.length; i++) {
        var xj = ins[i];
        b.push((((xj.button - 1) & 3)) | (xj.down ? 4 : 0) | (xj.p2 ? 8 : 0));
      }
    }
    var lastF = 0;
    for (i = 0; i < fixes.length; i++) {
      putVarNum(b, (fixes[i].tick - lastF) * 2 + (fixes[i].p2 ? 1 : 0));
      lastF = fixes[i].tick;
    }
    for (c = 0; c < 4; c++) {
      var hc = [{ a: [[0, 0], [0, 0], [0, 0], [0, 0]] }, { a: [[0, 0], [0, 0], [0, 0], [0, 0]] }];
      for (i = 0; i < fixes.length; i++) {
        var f = fixes[i];
        var val = c === 0 ? f.x : c === 1 ? f.y : c === 2 ? f.rot : f.yv;
        var bits = f32Signed(val);
        var side = f.p2 ? 1 : 0;
        putVarNum(b, zzEncNum(bits - xyzPredict(hc[side], c)));
        xyzPushHist(hc[side], c, bits);
      }
    }
    return Uint8Array.from(b);
  }

  function xyzDecodeBody(raw, ver) {
    var v3 = ver >= 3, anc = false, dl = false, ex = false;
    var r = new XyzRd(raw), i, c;
    var tps = r.v() >>> 0;
    r.v();
    var seed = r.v();
    var levelId = zzDecNum(r.v());
    if (v3) r.v();
    if (ver === 4) { var a4 = r.v(); anc = a4 > 0; }
    var tcs = [];
    if (ver >= 5) {
      var fl = r.v();
      dl = (fl & 4) !== 0;
      ex = (fl & 8) !== 0;
      if (fl & 1) { var a5 = r.v(); anc = a5 > 0; }
      if (fl & 2) {
        var nt = r.v();
        if (!r.ok || nt > raw.length) return null;
        var prevT = 0;
        for (i = 0; i < nt; i++) {
          prevT = (prevT + (r.v() >>> 0)) >>> 0;
          tcs.push({ tick: prevT, tps: r.v() >>> 0 });
        }
      }
    }
    var ni = r.v(), nf = r.v();
    if (!r.ok || ni > raw.length || nf > raw.length) return null;
    var ins = [], fixes = [], k;
    var last = 0;
    if (dl) {
      var prev = 0, sh = ex ? 4 : 3, mask = (1 << sh) - 1, mul = 1 << sh;
      var held = [false, false, false, false, false, false];
      for (i = 0; i < ni; i++) {
        var v = r.v();
        var st = v % mul;
        var z = Math.floor(v / mul);
        prev += zzDecNum(z);
        var t = Math.floor((prev + 8) / 16);
        var xi = { tick: Math.max(t, 0) >>> 0, button: (st & 3) + 1, p2: ((st >>> 2) & 1) !== 0, down: false, sub: prev - t * 16 };
        var hidx = (xi.button - 1) * 2 + (xi.p2 ? 1 : 0);
        xi.down = ex ? (((st >>> 3) & 1) !== 0) : !held[hidx];
        held[hidx] = xi.down;
        if (xi.button > 3) return null;
        ins.push(xi);
      }
    } else {
      for (i = 0; i < ni; i++) { last = (last + r.v()) >>> 0; ins.push({ tick: last, button: 1, down: false, p2: false, sub: 0 }); }
      for (i = 0; i < ni; i++) {
        var cb = r.b();
        ins[i].button = (cb & 3) + 1;
        ins[i].down = (cb & 4) !== 0;
        ins[i].p2 = (cb & 8) !== 0;
      }
    }
    last = 0;
    for (i = 0; i < nf; i++) {
      var fv = r.v();
      last = (last + Math.floor(fv / 2)) >>> 0;
      fixes.push({ tick: last, p2: (fv & 1) !== 0, x: 0, y: 0, rot: 0, yv: 0 });
    }
    if (anc) {
      for (c = 0; c < 4; c++) {
        var ah = [aHist(), aHist()];
        for (i = 0; i < fixes.length; i++) {
          var af = fixes[i], aside = af.p2 ? 1 : 0;
          var q = aPredictBig(ah[aside], af.tick) + zzDecNum(r.v());
          aPushBig(ah[aside], q, af.tick);
          var av = xyzFromQ(q, c);
          if (c === 0) af.x = av; else if (c === 1) af.y = av; else if (c === 2) af.rot = av; else af.yv = av;
        }
      }
      if (!r.ok) return null;
    } else {
      for (c = 0; c < 4; c++) {
        var hc = [{ a: [[0, 0], [0, 0], [0, 0], [0, 0]] }, { a: [[0, 0], [0, 0], [0, 0], [0, 0]] }];
        for (i = 0; i < fixes.length; i++) {
          var bf = fixes[i], bside = bf.p2 ? 1 : 0;
          var bits = (xyzPredict(hc[bside], c) + zzDecNum(r.v())) | 0;
          xyzPushHist(hc[bside], c, bits);
          var bv = bitsF32(bits >>> 0);
          if (c === 0) bf.x = bv; else if (c === 1) bf.y = bv; else if (c === 2) bf.rot = bv; else bf.yv = bv;
        }
      }
      if (!r.ok) return null;
    }
    var m = newMacro();
    m.tps = tps > 0 ? Math.fround(tps) : 240;
    m.framerate = m.tps;
    if (seed !== 0) { m.seed = seed; m.seedSet = true; }
    m.levelID = levelId | 0;
    m.botName = "Topaz";
    m.botVersion = "xyz";
    for (i = 0; i < ins.length; i++) {
      var ii = ins[i];
      m.inputs.push(newInput((ii.tick + 1) >>> 0, ii.button, ii.p2, ii.down, dl ? clamp(ii.sub + 9, 1, 16) : 0));
    }
    var byFrame = new Map();
    for (i = 0; i < fixes.length; i++) {
      var f = fixes[i], fr = (f.tick + 1) >>> 0, fx = byFrame.get(fr);
      if (!fx) { fx = newFix(fr); byFrame.set(fr, fx); }
      if (!f.p2) {
        fx.hasP1X = fx.hasP1Y = true; fx.p1x = f.x; fx.p1y = f.y;
        if (!isNaN(f.rot)) { fx.hasP1R = true; fx.p1r = f.rot; }
      } else {
        fx.hasP2X = fx.hasP2Y = true; fx.p2x = f.x; fx.p2y = f.y;
        if (!isNaN(f.rot)) { fx.hasP2R = true; fx.p2r = f.rot; }
      }
    }
    Array.from(byFrame.keys()).sort(function (a, b) { return a - b; }).forEach(function (key) { m.fixes.push(byFrame.get(key)); });
    for (i = 0; i < tcs.length; i++) m.tpsChanges.push({ frame: (tcs[i].tick + 1) >>> 0, tps: Math.fround(tcs[i].tps) });
    sortInputs(m); recomputeLastFrame(m); m.twoPlayer = anyTwoPlayer(m);
    return m;
  }

  function xyzLoadLegacy(data) {
    var at = 4;
    var dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    var need = function (n) { return at + n <= data.length; };
    var u32 = function () { var v = dv.getUint32(at, true); at += 4; return v; };
    var u64 = function () { var v = dv.getBigUint64(at, true); at += 8; return v; };
    var f32 = function () { var v = dv.getFloat32(at, true); at += 4; return v; };
    if (!need(4) || u32() !== 1) return null;
    if (!need(32)) return null;
    var tps = u32();
    u32();
    var seed = u64();
    var levelId = BigInt.asIntN(64, u64());
    var n = u32();
    var m = newMacro();
    m.tps = tps > 0 ? Math.fround(tps) : 240;
    m.framerate = m.tps;
    if (seed !== 0n) { m.seed = Number(seed); m.seedSet = true; }
    m.levelID = Number(BigInt.asIntN(32, levelId));
    m.botName = "Topaz";
    m.botVersion = "xyz-legacy";
    for (var k = 0; k < n; k++) {
      if (!need(6)) return null;
      var tick = u32();
      var btn = data[at++], fl = data[at++];
      m.inputs.push(newInput((tick + 1) >>> 0, btn, (fl & 2) !== 0, (fl & 1) !== 0, 0));
    }
    if (!need(4)) return null;
    n = u32();
    var byFrame = new Map();
    for (k = 0; k < n; k++) {
      if (!need(21)) return null;
      var ft = u32();
      var p = data[at++];
      var x = f32(), y = f32(), rot = f32();
      f32();
      var fr = (ft + 1) >>> 0, fx = byFrame.get(fr);
      if (!fx) { fx = newFix(fr); byFrame.set(fr, fx); }
      if (!p) {
        fx.hasP1X = fx.hasP1Y = true; fx.p1x = x; fx.p1y = y;
        if (!isNaN(rot)) { fx.hasP1R = true; fx.p1r = rot; }
      } else {
        fx.hasP2X = fx.hasP2Y = true; fx.p2x = x; fx.p2y = y;
        if (!isNaN(rot)) { fx.hasP2R = true; fx.p2r = rot; }
      }
    }
    Array.from(byFrame.keys()).sort(function (a, b) { return a - b; }).forEach(function (key) { m.fixes.push(byFrame.get(key)); });
    sortInputs(m); recomputeLastFrame(m); m.twoPlayer = anyTwoPlayer(m);
    return m;
  }

  function readXyz(data) {
    if (data.length < 5) throw new Error("not an xyz file");
    var magic = String.fromCharCode(data[0], data[1], data[2], data[3]);
    if (magic === "XYZM") {
      var lm = xyzLoadLegacy(data);
      if (!lm) throw new Error("corrupt legacy xyz file");
      return lm;
    }
    var ver = magic === "XYZ6" ? 6 : magic === "XYZ5" ? 5 : magic === "XYZ4" ? 4 : magic === "XYZ3" ? 3 : magic === "XYZ2" ? 2 : 0;
    if (ver === 0) throw new Error("not an xyz file");
    var r = new XyzRd(data, 4);
    var rawSize = r.v();
    if (!r.ok || rawSize > (1 << 30)) throw new Error("bad xyz size");
    var raw = xyzUnlz(data.subarray(r.p), rawSize);
    if (!raw) throw new Error("corrupt xyz data");
    var m = xyzDecodeBody(raw, ver);
    if (!m) throw new Error("corrupt xyz body");
    return m;
  }

  function writeXyz(macro) {
    var ins = [], dl = false, maxTick = 0, i;
    for (i = 0; i < macro.inputs.length; i++) {
      var inp = macro.inputs[i];
      var xi = { tick: inp.frame > 0 ? inp.frame - 1 : 0, button: inp.button, down: inp.down, p2: inp.player2, sub: 0 };
      if (inp.subframe >= 1 && inp.subframe <= 16) { xi.sub = inp.subframe - 9; dl = true; }
      maxTick = Math.max(maxTick, xi.tick);
      ins.push(xi);
    }
    var fixes = [];
    var sorted = macro.fixes.slice().sort(function (a, b) { return a.frame - b.frame; });
    for (i = 0; i < sorted.length; i++) {
      var fx = sorted[i], tick = fx.frame > 0 ? fx.frame - 1 : 0;
      if (fx.hasP1X || fx.hasP1Y || fx.hasP1R) {
        fixes.push({ tick: tick, p2: false, x: fx.hasP1X ? fx.p1x : 0, y: fx.hasP1Y ? fx.p1y : 0, rot: fx.hasP1R ? fx.p1r : NaN, yv: NaN });
      }
      if (fx.hasP2X || fx.hasP2Y || fx.hasP2R) {
        fixes.push({ tick: tick, p2: true, x: fx.hasP2X ? fx.p2x : 0, y: fx.hasP2Y ? fx.p2y : 0, rot: fx.hasP2R ? fx.p2r : NaN, yv: NaN });
      }
      maxTick = Math.max(maxTick, tick);
    }
    var tcs = [];
    for (i = 0; i < macro.tpsChanges.length; i++) {
      var c = macro.tpsChanges[i];
      tcs.push({ tick: c.frame > 0 ? c.frame - 1 : 0, tps: lround(c.tps) >>> 0 });
    }
    var tc = tcs.length > 0;
    var tps = Math.max(1, lround(macro.tps));
    var seed = macro.seedSet ? macro.seed : 0;
    var raw = xyzEncodeBody(tps, maxTick, seed, macro.levelID, ins, fixes, tcs, tc, dl);
    var packed = xyzLz(raw);
    var out = [];
    out.push(0x58, 0x59, 0x5A, dl ? 0x36 : tc ? 0x35 : 0x33);
    putVarNum(out, raw.length);
    for (i = 0; i < packed.length; i++) out.push(packed[i]);
    return Uint8Array.from(out);
  }

  function AmlState() {
    this.prob = new Uint16Array(4096);
    this.prob.fill(2048);
    this.cnt = new Uint8Array(4096);
    this.ctx0 = 0;
    this.prevKind = [0, 0];
    this.bools = [0, 0, 0, 0, 0, 0, 0, 0];
  }
  function amlUpdate(s, idx, bit) {
    var cnt = s.cnt[idx], den = cnt + 2;
    if (den > 32) den = 32;
    var p = s.prob[idx];
    if (bit) p = p - Math.floor(p / den);
    else p = p + Math.floor((4096 - p) / den);
    if (p < 31) p = 31;
    if (p > 4065) p = 4065;
    s.prob[idx] = p;
    if (cnt !== 0xFF) s.cnt[idx] = cnt + 1;
  }

  function AmlRangeDecoder(buf) {
    this.buf = buf; this.pos = 0; this.code = 0; this.range = 0xFFFFFFFF;
    if (this.pos < buf.length) this.pos++;
    for (var i = 0; i < 4; i++) this.code = ((this.code << 8) | this.next()) >>> 0;
  }
  AmlRangeDecoder.prototype = {
    next: function () {
      var b = this.pos < this.buf.length ? this.buf[this.pos] : 0;
      this.pos++;
      return b;
    },
    renorm: function () {
      while (this.range < 0x1000000) {
        this.range = (this.range << 8) >>> 0;
        this.code = ((this.code << 8) | this.next()) >>> 0;
      }
    },
    bit: function (st, idx) {
      var split = (st.prob[idx] * (this.range >>> 12)) >>> 0;
      var b;
      if (this.code >= split) {
        b = 1;
        this.code = (this.code - split) >>> 0;
        this.range = (this.range - split) >>> 0;
      } else {
        b = 0;
        this.range = split;
      }
      amlUpdate(st, idx, b);
      this.renorm();
      return b;
    },
    rawBit: function () {
      this.range = this.range >>> 1;
      if (this.code >= this.range) {
        this.code = (this.code - this.range) >>> 0;
        this.renorm();
        return 1;
      }
      this.renorm();
      return 0;
    }
  };

  function AmlRangeEncoder() {
    this.out = []; this.low = 0; this.range = 0xFFFFFFFF; this.cache = 0; this.cnt = 1;
  }
  AmlRangeEncoder.prototype = {
    shiftLow: function () {
      var low64 = this.low, hi = Math.floor(low64 / 4294967296);
      if (low64 < 0xFF000000 || hi !== 0) {
        var temp = this.cache;
        for (;;) {
          this.out.push((temp + hi) & 0xFF);
          temp = 0xFF;
          if (--this.cnt === 0) break;
        }
        this.cache = Math.floor(low64 / 16777216) & 0xFF;
      }
      this.cnt++;
      this.low = (low64 % 16777216) * 256;
    },
    renorm: function () {
      while (this.range < 0x1000000) {
        this.range = (this.range << 8) >>> 0;
        this.shiftLow();
      }
    },
    bit: function (st, idx, b) {
      var split = (st.prob[idx] * (this.range >>> 12)) >>> 0;
      if (b) {
        this.low += split;
        this.range = (this.range - split) >>> 0;
      } else {
        this.range = split;
      }
      amlUpdate(st, idx, b);
      this.renorm();
    },
    rawBit: function (b) {
      this.range = this.range >>> 1;
      if (b) this.low += this.range;
      this.renorm();
    },
    flush: function () { for (var i = 0; i < 5; i++) this.shiftLow(); }
  };

  function amlBitlen(x) {
    var n = 0;
    while (x >= 1) { n++; x = Math.floor(x / 2); }
    return n;
  }

  function amlDecodePayload(payload, count) {
    var rd = new AmlRangeDecoder(payload), st = new AmlState(), inputs = [], frame = 0;
    for (var n = 0; n < count; n++) {
      var side = rd.bit(st, st.ctx0);
      var prev = st.prevKind[side];
      var b0 = rd.bit(st, 4 * prev + 3);
      var b1 = rd.bit(st, 4 * prev + 4 + b0);
      var kind = ((b0 << 1) | b1) + 1;
      if (kind > 3) throw new Error("bad AML kind");
      var stored = st.bools[4 * side + kind];
      var base = stored === 0 ? 1 : 0;
      var t = rd.bit(st, kind + 4 * side + 18);
      var hold = t ? base : 1 - base;
      var idx = kind + (hold ? 5 : -1) + 3 * side;
      var sym = 1, j;
      for (j = 0; j < 6; j++) {
        var b = rd.bit(st, 26 + 64 * idx + sym);
        sym = (sym << 1) | b;
      }
      var x = sym - 64;
      if (x > 32) throw new Error("bad AML bitlen");
      var delta;
      if (x > 1) {
        var nCtx = Math.min(x - 1, 2), acc = 1, node = 1;
        for (j = 0; j < nCtx; j++) {
          var bb = rd.bit(st, 794 + 4 * (x + 33 * idx) + node);
          node = (node << 1) | bb;
          acc = (acc << 1) | bb;
        }
        var nUnary = (x - 1) - nCtx, uval = 0;
        for (j = 0; j < nUnary; j++) uval = uval * 2 + rd.rawBit();
        delta = uval + acc * Math.pow(2, nUnary);
      } else {
        delta = x;
      }
      frame += delta;
      st.ctx0 = side;
      st.prevKind[side] = kind;
      st.bools[4 * side + kind] = hold;
      inputs.push(newInput(frame >>> 0, kind, side !== 0, hold !== 0, 0));
    }
    return inputs;
  }

  function amlEncodePayload(inputs) {
    var enc = new AmlRangeEncoder(), st = new AmlState(), prevFrame = 0;
    for (var i = 0; i < inputs.length; i++) {
      var inp = inputs[i];
      var storedFrame = inp.frame > 0 ? inp.frame - 1 : 0;
      var delta = storedFrame - prevFrame;
      prevFrame = storedFrame;
      var side = inp.player2 ? 1 : 0, kind = inp.button, hold = inp.down ? 1 : 0;
      enc.bit(st, st.ctx0, side);
      var prev = st.prevKind[side];
      var b0 = (kind - 1) >> 1, b1 = (kind - 1) & 1;
      enc.bit(st, 4 * prev + 3, b0);
      enc.bit(st, 4 * prev + 4 + b0, b1);
      var stored = st.bools[4 * side + kind];
      var base = stored === 0 ? 1 : 0;
      var t = hold === base ? 1 : 0;
      enc.bit(st, kind + 4 * side + 18, t);
      var idx = kind + (hold ? 5 : -1) + 3 * side;
      var x = amlBitlen(delta), sym = 1, k;
      for (k = 5; k >= 0; k--) {
        var bit = Math.floor(x / Math.pow(2, k)) & 1;
        enc.bit(st, 26 + 64 * idx + sym, bit);
        sym = (sym << 1) | bit;
      }
      if (x > 1) {
        var nCtx = Math.min(x - 1, 2), node = 1, j;
        for (j = 0; j < nCtx; j++) {
          var bb = Math.floor(delta / Math.pow(2, x - 2 - j)) & 1;
          enc.bit(st, 794 + 4 * (x + 33 * idx) + node, bb);
          node = (node << 1) | bb;
        }
        var nUnary = (x - 1) - nCtx;
        for (k = nUnary - 1; k >= 0; k--) enc.rawBit(Math.floor(delta / Math.pow(2, k)) & 1);
      }
      st.ctx0 = side;
      st.prevKind[side] = kind;
      st.bools[4 * side + kind] = hold;
    }
    enc.flush();
    return Uint8Array.from(enc.out);
  }

  function readAml(data) {
    if (data.length < 9) throw new Error("AML too small");
    if (!(data[0] === 0x41 && data[1] === 0x4D && data[2] === 0x4C && data[3] === 0x03)) throw new Error("not an AML file");
    var len = data.length;
    var crcStored = (data[len - 4] | (data[len - 3] << 8) | (data[len - 2] << 16) | (data[len - 1] << 24)) >>> 0;
    if (crc32(data.subarray(0, len - 4)) !== crcStored) throw new Error("AML crc mismatch");
    var r = new ByteReader(data.subarray(0, len - 4));
    r.seek(4);
    var flags = r.u8();
    var tps = (flags & 1) ? r.varint() : r.f64le();
    var f8 = r.varint(), count = r.varint();
    if (!r.ok()) throw new Error("truncated AML header");
    var payload = data.subarray(r.pos, len - 4);
    var inputs = amlDecodePayload(payload, count);
    var m = newMacro();
    m.tps = Math.fround(tps > 0 ? tps : 240);
    m.framerate = m.tps;
    if (f8 !== 0) { m.seed = f8; m.seedSet = true; }
    for (var i = 0; i < inputs.length; i++) inputs[i].frame = (inputs[i].frame + 1) >>> 0;
    m.botName = "AmelliaBot";
    m.botVersion = "AML";
    m.inputs = inputs;
    sortInputs(m); recomputeLastFrame(m); m.twoPlayer = anyTwoPlayer(m);
    return m;
  }

  function writeAml(macro) {
    var inputs = macro.inputs.slice().sort(function (a, b) {
      if (a.frame !== b.frame) return a.frame - b.frame;
      return a.subframe - b.subframe;
    });
    var w = new ByteWriter();
    w.raw([0x41, 0x4D, 0x4C, 0x03]);
    var tps = macro.tps > 0 ? macro.tps : 240;
    var intTps = tps >= 1 && tps <= 1e9 && Math.trunc(tps) === tps;
    w.u8(intTps ? 1 : 0);
    if (intTps) w.varint(tps); else w.f64le(tps);
    w.varint(macro.seedSet ? macro.seed : 0);
    w.varint(inputs.length);
    w.raw(amlEncodePayload(inputs));
    w.u32le(crc32(w.buf.subarray(0, w.len)));
    return w.finish();
  }

  var ECHO_SCORE_CURVE = [1,2,3,6,10,16,27,45,73,120,194,310,488,747,1101,1546,2047,2549,2994,3348,3607,3785,3901,3975,4022,4050,4068,4079,4085,4089,4092,4093,4094];

  function echoScoreToChance(d) {
    if (d > 2047) return 4095;
    if (d < -2047) return 1;
    var w = d & 127;
    var i = Math.floor(d / 128) + 16;
    return Math.floor((ECHO_SCORE_CURVE[i] * (128 - w) + ECHO_SCORE_CURVE[i + 1] * w + 64) / 128);
  }
  var ECHO_CHANCE_TABLE = (function () {
    var table = new Int32Array(4096), at = 0;
    for (var x = -2047; x <= 2047; x++) {
      var v = echoScoreToChance(x);
      for (var i = at; i <= v; i++) table[i] = x;
      at = v + 1;
    }
    for (var j = at; j <= 4095; j++) table[j] = 2047;
    return table;
  })();
  function echoChanceToScore(p) {
    if (p > 4095) p = 4095;
    return ECHO_CHANCE_TABLE[p];
  }

  function echoBitWidth(x) { var n = 0; while (x >= 1) { n++; x = Math.floor(x / 2); } return n; }
  function echoNewGuess() { return { one: 2147483648, seen: 0 }; }
  function echoGuessAt(arr, idx) {
    var g = arr[idx];
    if (g === undefined) { g = echoNewGuess(); arr[idx] = g; }
    return g;
  }
  function echoMixAt(arr, idx) {
    var m = arr[idx];
    if (m === undefined) { m = { weight: [21845, 21845, 21845, 0] }; arr[idx] = m; }
    return m;
  }
  function echoLearn(g, bit, cap) {
    var target = bit ? 4294967295 : 0;
    var q = Math.trunc((target - g.one) / (g.seen + 2));
    g.one = (g.one + q) >>> 0;
    if (g.seen < cap) g.seen++;
  }
  function echoZeroChance(g) {
    var o = g.one >>> 16;
    if (o < 1) o = 1; else if (o > 65535) o = 65535;
    return 65536 - o;
  }

  function EchoDecompressor(buf) {
    this.buf = buf; this.size = buf.length; this.index = 0;
    this.range = 0xFFFFFFFF; this.value = 0; this.failed = false;
    for (var i = 0; i < 4; i++) this.value = ((this.value << 8) | this.nextByte()) >>> 0;
  }
  EchoDecompressor.prototype = {
    nextByte: function () {
      if (this.index >= this.size) {
        this.index++;
        if (this.index > this.size + 64) this.failed = true;
        return 0;
      }
      return this.buf[this.index++];
    },
    bit: function (zero) {
      var bound = ((this.range >>> 16) * zero) >>> 0;
      var res = this.value >= bound ? 1 : 0;
      if (res) {
        this.value = (this.value - bound) >>> 0;
        this.range = (this.range - bound) >>> 0;
      } else {
        this.range = bound;
      }
      while (this.range < 0x1000000) {
        this.range = (this.range << 8) >>> 0;
        this.value = ((this.value << 8) | this.nextByte()) >>> 0;
      }
      return res;
    },
    code: function (g, cap) {
      var res = this.bit(echoZeroChance(g));
      echoLearn(g, res, cap === undefined ? 30 : cap);
      return res;
    }
  };

  function echoMixChance(parts, mix, scores) {
    var dot = 0, i;
    for (i = 0; i < 3; i++) {
      scores[i] = echoChanceToScore(parts[i].one >>> 20);
      dot += mix.weight[i] * scores[i];
    }
    scores[3] = 256;
    dot += mix.weight[3] * 256;
    var c = echoScoreToChance(Math.floor(dot / 65536));
    if (c < 1) c = 1; else if (c > 4095) c = 4095;
    return c;
  }
  function echoMixLearn(parts, mix, scores, one, bit, rate) {
    var error = ((bit << 12) - one) * rate, i;
    for (i = 0; i < 4; i++) mix.weight[i] = (mix.weight[i] + Math.floor(scores[i] * error / 1024)) | 0;
    for (i = 0; i < 3; i++) echoLearn(parts[i], bit, 30);
  }
  function echoCodeMixed(coder, parts, mix, rate) {
    var scores = [0, 0, 0, 0];
    var one = echoMixChance(parts, mix, scores);
    var bit = coder.bit(65536 - one * 16);
    echoMixLearn(parts, mix, scores, one, bit, rate);
    return bit;
  }
  function echoCodePlain(coder, width) {
    var res = 0;
    for (var i = width - 1; i >= 0; i--) res = res * 2 + coder.bit(32768);
    return res;
  }
  function echoCodePlainBig(coder, width) {
    var res = 0n;
    for (var i = width - 1; i >= 0; i--) res = (res << 1n) | BigInt(coder.bit(32768));
    return res;
  }
  function echoCodeCount(coder) {
    var ln = echoCodePlain(coder, 7);
    if (ln > 64) { coder.failed = true; return 0; }
    if (ln <= 1) return ln;
    var rest = echoCodePlainBig(coder, ln - 1);
    var v = (1n << BigInt(ln - 1)) | rest;
    return v > 9007199254740991n ? Infinity : Number(v);
  }
  function echoCodeBits32(coder, width) {
    var zeros = echoCodePlain(coder, 6);
    if (zeros >= width) {
      if (zeros > width) coder.failed = true;
      return 0;
    }
    var rest = echoCodePlain(coder, width - zeros - 1);
    return (rest * 2 + 1) * Math.pow(2, zeros);
  }
  function echoCodeBits64(coder) {
    var zeros = echoCodePlain(coder, 7);
    if (zeros >= 64) {
      if (zeros > 64) coder.failed = true;
      return 0n;
    }
    var rest = echoCodePlainBig(coder, 63 - zeros);
    return (((rest << 1n) | 1n) << BigInt(zeros));
  }

  function EchoNumberGuesses() {
    this.slot = new Array(128);
    this.high = new Array(65 * 16);
    this.low = new Array(65 * 64);
  }
  function echoCodeNumber(coder, ng) {
    var node = 1, i;
    for (i = 6; i >= 0; i--) node = (node << 1) | coder.code(echoGuessAt(ng.slot, node));
    var ln = node - 128;
    if (ln > 64) { coder.failed = true; return 0; }
    if (ln <= 1) return ln;
    var res = 1, tree = 1;
    for (i = ln - 2; i >= 0; i--) {
      var depth = ln - 2 - i, bit;
      if (depth < 4) {
        bit = coder.code(echoGuessAt(ng.high, ln * 16 + tree));
        tree = (tree << 1) | bit;
      } else {
        bit = coder.code(echoGuessAt(ng.low, ln * 64 + i));
      }
      res = res * 2 + bit;
    }
    return res;
  }
  function echoUnzigzag(value) {
    var hi = Math.floor(value / 2);
    return (value % 2 === 1) ? -(hi + 1) : hi;
  }

  function EchoClickGuesses() {
    this.match = new Array(40 * 6);
    this.channelPair = new Array(256 * 5);
    this.channelLast = new Array(16 * 5);
    this.channelHeld = new Array(81 * 12 * 5);
    this.channelMix = new Array(5);
    this.holdShort = new Array(12 * 6);
    this.holdState = new Array(12);
    this.holdGap = new Array(2 * 40);
    this.holdMix = new Array(2);
    this.gapBase = new Array(4 * 1648);
    this.gapSame = new Array(4 * 40 * 1648);
    this.gapLast = new Array(4 * 40 * 1648);
    this.gapMix = new Array(4 * 3);
    this.pose = [];
    for (var i = 0; i < 10; i++) this.pose.push(new EchoNumberGuesses());
    this.recent = new Int32Array(1 << 18);
    this.recent.fill(-1);
  }

  function echoLengthBucket(length) {
    if (length < 4) return length;
    var w = echoBitWidth(length);
    var v = 4 + (w - 3) * 2 + (Math.floor(length / Math.pow(2, w - 2)) % 2);
    return Math.min(v, 39);
  }
  function echoSavedBits(gap, channel, hold) { return gap * 16 + ((channel << 1) | hold); }
  function echoUnpackClick(raw) {
    return { gap: Math.floor(raw / 16), channel: Math.floor(raw / 2) % 8, hold: raw % 2 };
  }

  function EchoPastClicks() {
    this.history = []; this.ahead = 0; this.matched = 0; this.misses = 0;
    this.state = [0, 0, 0, 0, 0, 0];
    this.lastGapOf = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    this.lastFrame = 0;
  }
  EchoPastClicks.prototype = {
    clickAt: function (back) {
      if (this.history.length > back) return this.history[this.history.length - 1 - back] % 16;
      return 0;
    },
    matchGuess: function (guesses) {
      var guessGap = Math.floor(this.history[this.ahead] / 16);
      var shape = guessGap === 0 ? 0 : (guessGap === 1 ? 1 : 2);
      var missesCapped = Math.min(this.misses, 1);
      return echoGuessAt(guesses.match, echoLengthBucket(this.matched) * 6 + shape * 2 + missesCapped);
    },
    matchSlot: function (history) {
      var MASK = 0xFFFFFFFFFFFFFFFFn;
      var h = (4n * 2685821657736338717n) & MASK;
      for (var k = history.length - 4; k < history.length; k++) {
        h = (((h ^ BigInt(history[k])) * 11400714819323198485n) + 7146057691288625177n) & MASK;
      }
      return Number(h >> 46n);
    },
    remember: function (guesses, got, click, frame) {
      if (this.matched > 0 && this.history[this.ahead] === got) { this.matched++; this.ahead++; }
      else this.matched = 0;
      this.history.push(got);
      if (this.history.length >= 4) {
        var slot = this.matchSlot(this.history);
        var at = guesses.recent[slot];
        if (this.matched === 0 && at >= 0) {
          var ln = 0;
          while (ln < at && ln < 64) {
            var here = this.history.length - 1 - ln, there = at - 1 - ln;
            if (there < 0 || this.history[there] !== this.history[here]) break;
            ln++;
          }
          if (ln >= 4) { this.matched = ln; this.ahead = at; }
        }
        guesses.recent[slot] = this.history.length;
      }
      this.state[click.channel] = click.hold ? 1 : 2;
      this.lastGapOf[click.channel * 2 + click.hold] = click.gap;
      this.lastFrame = frame;
    }
  };

  function EchoClickHints(past) {
    this.last = past.clickAt(0);
    this.prev = past.clickAt(1);
    this.lastGap = past.history.length === 0 ? 0 : Math.floor(past.history[past.history.length - 1] / 16);
    this.held = past.state[0] + past.state[1] * 3 + past.state[3] * 9 + past.state[4] * 27;
  }
  EchoClickHints.prototype = {
    channelGuesses: function (guesses, node) {
      return [
        echoGuessAt(guesses.channelPair, (this.last * 12 + this.prev) * 5 + node),
        echoGuessAt(guesses.channelLast, this.last * 5 + node),
        echoGuessAt(guesses.channelHeld, (this.held * 12 + this.last) * 5 + node)
      ];
    },
    holdBase: function (past, channel) {
      var same = channel === Math.floor(this.last / 2) ? 1 : 0;
      return (past.state[channel] * 2 + (this.last % 2)) * 2 + same;
    },
    holdGuesses: function (guesses, past, channel) {
      var base = this.holdBase(past, channel);
      var shortGap = Math.min(this.lastGap, 5);
      var gapBand = (past.state[channel] === 1 ? 40 : 0) + echoLengthBucket(this.lastGap);
      return [
        echoGuessAt(guesses.holdShort, base * 6 + shortGap),
        echoGuessAt(guesses.holdState, base),
        echoGuessAt(guesses.holdGap, gapBand)
      ];
    }
  };

  function echoGapParts(guesses, base, sameBucket, lastBucket, node) {
    return [
      echoGuessAt(guesses.gapBase, base * 1648 + node),
      echoGuessAt(guesses.gapSame, (base * 40 + sameBucket) * 1648 + node),
      echoGuessAt(guesses.gapLast, (base * 40 + lastBucket) * 1648 + node)
    ];
  }
  function echoCodeGap(coder, guesses, base, sameBucket, lastBucket) {
    var node = 1, i;
    for (i = 5; i >= 0; i--) {
      var parts = echoGapParts(guesses, base, sameBucket, lastBucket, node);
      node = (node << 1) | echoCodeMixed(coder, parts, echoMixAt(guesses.gapMix, base * 3), 1);
    }
    var ln = node - 64;
    if (ln > 32) { coder.failed = true; return 0; }
    if (ln <= 1) return ln;
    var res = 1, tree = 1;
    for (i = ln - 2; i >= 0; i--) {
      var depth = ln - 2 - i, bit;
      if (depth < 4) {
        var nodeIdx = 64 + ln * 16 + tree;
        var p1 = echoGapParts(guesses, base, sameBucket, lastBucket, nodeIdx);
        bit = echoCodeMixed(coder, p1, echoMixAt(guesses.gapMix, base * 3 + 1), 1);
        tree = (tree << 1) | bit;
      } else {
        var nodeIdx2 = 64 + 528 + ln * 32 + i;
        var p2 = echoGapParts(guesses, base, sameBucket, lastBucket, nodeIdx2);
        bit = echoCodeMixed(coder, p2, echoMixAt(guesses.gapMix, base * 3 + 2), 1);
      }
      res = res * 2 + bit;
    }
    return res;
  }

  function echoCodeClick(coder, guesses, past) {
    var ctx = new EchoClickHints(past), parts;
    parts = ctx.channelGuesses(guesses, 0);
    var player2 = echoCodeMixed(coder, parts, echoMixAt(guesses.channelMix, 0), 2);
    parts = ctx.channelGuesses(guesses, 1 + player2);
    var high = echoCodeMixed(coder, parts, echoMixAt(guesses.channelMix, 1 + player2), 2);
    var low = 0;
    if (!high) {
      parts = ctx.channelGuesses(guesses, 3 + player2);
      low = echoCodeMixed(coder, parts, echoMixAt(guesses.channelMix, 3 + player2), 2);
    }
    var channel = player2 * 3 + ((high << 1) | low);
    var same = channel === Math.floor(ctx.last / 2) ? 1 : 0;
    parts = ctx.holdGuesses(guesses, past, channel);
    var hold = echoCodeMixed(coder, parts, echoMixAt(guesses.holdMix, same), 2);
    var gap = echoCodeGap(coder, guesses, hold * 2 + same,
      echoLengthBucket(past.lastGapOf[channel * 2 + hold]),
      echoLengthBucket(ctx.lastGap));
    return echoSavedBits(gap, channel, hold);
  }

  function echoCodeClicks(coder, guesses, inputs, count) {
    var past = new EchoPastClicks();
    for (var i = 0; i < count; i++) {
      if (coder.failed) break;
      var got = 0, guessed = false;
      if (past.matched > 0) {
        guessed = coder.code(past.matchGuess(guesses), 4000) !== 0;
        if (guessed) got = past.history[past.ahead];
        past.misses = guessed ? 0 : past.misses + 1;
      }
      if (!guessed) got = echoCodeClick(coder, guesses, past);
      var click = echoUnpackClick(got);
      if (click.gap > 2147483647 - past.lastFrame || click.channel >= 6) { coder.failed = true; break; }
      var frame = past.lastFrame + click.gap;
      inputs.push({ frame: frame, button: click.channel % 3, player2: click.channel >= 3, holding: click.hold !== 0 });
      past.remember(guesses, got, click, frame);
    }
  }

  function echoCodePoses(coder, inputs, poses, guesses) {
    var prev = [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0]];
    for (var i = 0; i < inputs.length; i++) {
      if (coder.failed) break;
      var player = inputs[i].player2 ? 1 : 0, pose = [0, 0, 0, 0, 0];
      for (var field = 0; field < 5; field++) {
        var got = echoCodeNumber(coder, guesses.pose[player * 5 + field]);
        var change = echoUnzigzag(got), val;
        if (field >= 3) val = prev[player][field] + change;
        else val = (prev[player][field] + (change >>> 0)) >>> 0;
        pose[field] = val;
        prev[player][field] = val;
      }
      poses.push(pose);
    }
  }

  function echoCodeRates(coder, rates, count) {
    var last = 0, prev = 0;
    for (var i = 0; i < count; i++) {
      if (coder.failed) break;
      var gap = echoCodeCount(coder);
      var bits = (echoCodeBits32(coder, 32) ^ prev) >>> 0;
      if (gap > 2147483647 - last) { coder.failed = true; break; }
      last += gap;
      var fps = bitsF32(bits);
      if (!(fps >= 1) || isNaN(fps) || !isFinite(fps)) { coder.failed = true; break; }
      rates.push({ frame: last >>> 0, tps: Math.fround(fps) });
      prev = bits;
    }
  }

  function echoFix(frame, player2, x, y, rot) {
    var fx = newFix(frame);
    if (player2) {
      fx.hasP2X = fx.hasP2Y = fx.hasP2R = true;
      fx.p2x = x; fx.p2y = y; fx.p2r = rot;
    } else {
      fx.hasP1X = fx.hasP1Y = fx.hasP1R = true;
      fx.p1x = x; fx.p1y = y; fx.p1r = rot;
    }
    return fx;
  }
  function echoButtonToTopaz(code) {
    if (code === 1) return 2;
    if (code === 2) return 3;
    return 1;
  }

  function readEch2(data) {
    if (data.length < 6 || !(data[0] === 0x45 && data[1] === 0x43 && data[2] === 0x48 && data[3] === 0x32)) throw new Error("not an ECH2 file");
    var version = data[4], flags = data[5];
    if (version !== 3 && version !== 4) throw new Error("unsupported ECH2 version " + version + " (only 3/4 decoded)");
    var reader = new EchoDecompressor(data.subarray(6));
    var guesses = new EchoClickGuesses();
    var fps = bitsF32(echoCodeBits32(reader, 32));
    echoCodeBits32(reader, 32);
    var seconds = bitsF64(echoCodeBits64(reader));
    var attempts = echoCodeCount(reader), amt = echoCodeCount(reader);
    if (reader.failed || amt > 1073741824 || attempts > 2147483647) throw new Error("bad ECH2 header");
    var clicks = [];
    echoCodeClicks(reader, guesses, clicks, amt);
    var poses = [];
    if (!reader.failed && (flags & 1)) echoCodePoses(reader, clicks, poses, guesses);
    var rates = [];
    if (version === 4 && !reader.failed) {
      var rateCount = echoCodeCount(reader);
      if (reader.failed || rateCount > 65536) throw new Error("bad ECH2 rate count");
      echoCodeRates(reader, rates, rateCount);
      if (reader.failed || rates.length !== rateCount) throw new Error("bad ECH2 rates");
    }
    var seedKnown = false, seed = 0n;
    if (!reader.failed && (flags & 4)) {
      seed = echoCodeBits64(reader);
      seedKnown = !reader.failed;
    }
    if (reader.failed || clicks.length !== amt) throw new Error("ECH2 payload failed to decode");
    var m = newMacro();
    m.botName = "Echo";
    m.botVersion = version === 4 ? "ECH2 v4" : "ECH2 v3";
    m.tps = (fps >= 1 && isFinite(fps)) ? Math.fround(fps) : 240;
    m.framerate = m.tps;
    m.duration = seconds;
    if (seedKnown) { m.seed = Number(BigInt.asIntN(64, seed)); m.seedSet = true; }
    m.tpsChanges = rates;
    for (var i = 0; i < clicks.length; i++) {
      var c = clicks[i];
      var inp = newInput(c.frame > 0 ? c.frame : 0, echoButtonToTopaz(c.button), c.player2, c.holding, 0);
      m.inputs.push(inp);
      if (poses.length && i < poses.length) {
        var p = poses[i];
        var x = bitsF32(p[0] >>> 0), y = bitsF32(p[1] >>> 0), rot = bitsF32(p[2] >>> 0);
        if (isFinite(x) && isFinite(y) && isFinite(rot)) m.fixes.push(echoFix(inp.frame, inp.player2, x, y, rot));
      }
    }
    sortInputs(m); recomputeLastFrame(m); m.twoPlayer = anyTwoPlayer(m);
    return m;
  }

  function echoParseLegacy(data, stringBytes, withMeta, strict) {
    if (stringBytes !== 24 && stringBytes !== 32) return null;
    if (data.length < stringBytes + 8) return null;
    var rawName = "";
    var ln, cap, k;
    if (stringBytes === 32) {
      var rn = new ByteReader(data, 16);
      ln = rn.u64le(); cap = rn.u64le();
      if (strict) {
        if (ln < 4 || ln > 7 || cap < ln || cap > 15) return null;
        for (k = 0; k < ln; k++) rawName += String.fromCharCode(data[k]);
      } else {
        var m16 = Math.min(16, data.length);
        for (k = 0; k < m16; k++) rawName += String.fromCharCode(data[k]);
      }
    } else {
      var rn2 = new ByteReader(data, 16);
      ln = rn2.u32le(); cap = rn2.u32le();
      if (strict) {
        if (ln < 4 || ln > 7 || cap < ln || cap > 15) return null;
        for (k = 0; k < ln; k++) rawName += String.fromCharCode(data[k]);
      } else {
        var m16b = Math.min(16, data.length);
        for (k = 0; k < m16b; k++) rawName += String.fromCharCode(data[k]);
      }
    }
    if (!strict) {
      var nul = rawName.indexOf("\0");
      if (nul >= 0) rawName = rawName.slice(0, nul);
      if (!rawName) return null;
    }
    if (rawName !== "SIMPLE" && rawName !== "DEBUG" && rawName !== "META" && rawName !== "METADBG") return null;
    var r = new ByteReader(data);
    r.seek(stringBytes);
    var fps = r.f32le();
    r.f32le();
    var seconds = 0, clicks = 0, attempts = 1;
    if (withMeta) {
      seconds = r.f64le();
      clicks = r.u32le() | 0;
      attempts = r.u32le() | 0;
    }
    if (!isFinite(fps) || fps < 1 || fps > 100000) return null;
    if (!isFinite(seconds)) return null;
    if (attempts < 0 || attempts > 100000000 || clicks < 0) return null;
    var debug = rawName === "DEBUG" || rawName === "METADBG";
    var m = newMacro();
    m.botName = "Echo";
    m.botVersion = rawName;
    m.tps = Math.fround(fps);
    m.framerate = m.tps;
    m.duration = seconds;
    var prev = -1;
    while (r.left() > 0) {
      if (r.left() < 6) return null;
      var number = r.u32le() | 0;
      var holding = r.u8(), player2 = r.u8();
      if (holding > 1 || player2 > 1 || number < 0 || number > 100000000 || prev > number) return null;
      prev = number;
      var inp = newInput(number >>> 0, 1, player2 !== 0, holding !== 0, 0);
      m.inputs.push(inp);
      if (debug) {
        if (r.left() < 20) return null;
        var x = r.f32le(); r.f32le(); r.f32le();
        var y = r.f32le(), rot = r.f32le();
        if (!isFinite(x) || !isFinite(y) || !isFinite(rot)) return null;
        m.fixes.push(echoFix(inp.frame, inp.player2, x, y, rot));
      }
    }
    if (r.left() !== 0 || !r.ok()) return null;
    sortInputs(m); recomputeLastFrame(m); m.twoPlayer = anyTwoPlayer(m);
    return m;
  }

  function readLegacyEcho(data) {
    var looses = [false, true], widths = [32, 24], metas = [true, false];
    for (var a = 0; a < 2; a++) for (var b = 0; b < 2; b++) for (var c = 0; c < 2; c++) {
      var m = echoParseLegacy(data, widths[b], metas[c], !looses[a]);
      if (m) return m;
    }
    throw new Error("unrecognized legacy Echo replay");
  }

  function readEchoJson(root) {
    var m = newMacro();
    m.botName = "Echo";
    m.botVersion = "json";
    var i, action;
    if (hasOwn(root, "Echo Replay")) {
      var fps = hasOwn(root, "FPS") ? asDouble(root.FPS) : 240;
      var startFrame = hasOwn(root, "Starting Frame") ? asInt(root["Starting Frame"]) : 0;
      m.tps = Math.fround(fps > 0 ? fps : 240);
      m.framerate = m.tps;
      var list = Array.isArray(root["Echo Replay"]) ? root["Echo Replay"] : [];
      for (i = 0; i < list.length; i++) {
        action = list[i];
        if (!action || typeof action !== "object" || !hasOwn(action, "Frame")) continue;
        var frame = (asInt(action.Frame) + startFrame) >>> 0;
        var inp = newInput(frame, 1, hasOwn(action, "Player 2") && asBool(action["Player 2"]), hasOwn(action, "Hold") && asBool(action.Hold), 0);
        m.inputs.push(inp);
        var x = hasOwn(action, "X Position") ? asDouble(action["X Position"]) : 0;
        var y = hasOwn(action, "Y Position") ? asDouble(action["Y Position"]) : 0;
        var rot = hasOwn(action, "Rotation") ? asDouble(action.Rotation) : 0;
        if (x !== 0 || y !== 0 || rot !== 0) m.fixes.push(echoFix(inp.frame, inp.player2, Math.fround(x), Math.fround(y), Math.fround(rot)));
      }
    } else if (hasOwn(root, "inputs")) {
      var fps2 = hasOwn(root, "fps") ? asDouble(root.fps) : 240;
      m.tps = Math.fround(fps2 > 0 ? fps2 : 240);
      m.framerate = m.tps;
      var list2 = Array.isArray(root.inputs) ? root.inputs : [];
      for (i = 0; i < list2.length; i++) {
        action = list2[i];
        if (!action || typeof action !== "object" || !hasOwn(action, "frame")) continue;
        var frame2 = asInt(action.frame) >>> 0;
        var inp2 = newInput(frame2, 1, hasOwn(action, "player_2") && asBool(action.player_2), hasOwn(action, "holding") && asBool(action.holding), 0);
        m.inputs.push(inp2);
        var x2 = hasOwn(action, "x_position") ? asDouble(action.x_position) : 0;
        var rot2 = hasOwn(action, "rotation") ? asDouble(action.rotation) : 0;
        if (x2 !== 0 || rot2 !== 0) m.fixes.push(echoFix(inp2.frame, inp2.player2, Math.fround(x2), 0, Math.fround(rot2)));
      }
    } else {
      throw new Error("unknown Echo JSON layout");
    }
    sortInputs(m); recomputeLastFrame(m); m.twoPlayer = anyTwoPlayer(m);
    return m;
  }

  function readEcho(data) {
    var m;
    if (data.length >= 4 && data[0] === 0x45 && data[1] === 0x43 && data[2] === 0x48 && data[3] === 0x32) {
      m = readEch2(data);
    } else if (data.length >= 4 &&
      ((data[0] === 0x4D && data[1] === 0x45 && data[2] === 0x54 && data[3] === 0x41) ||
       (data[0] === 0x53 && data[1] === 0x49 && data[2] === 0x4D && data[3] === 0x50) ||
       (data[0] === 0x44 && data[1] === 0x45 && data[2] === 0x42 && data[3] === 0x55))) {
      m = readLegacyEcho(data);
    } else {
      var parsed;
      try { parsed = JSON.parse(td.decode(data)); } catch (e) { throw new Error("not an Echo file"); }
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an Echo file");
      m = readEchoJson(parsed);
    }
    var i;
    for (i = 0; i < m.inputs.length; i++) m.inputs[i].frame = (m.inputs[i].frame + 1) >>> 0;
    for (i = 0; i < m.fixes.length; i++) m.fixes[i].frame = (m.fixes[i].frame + 1) >>> 0;
    for (i = 0; i < m.tpsChanges.length; i++) m.tpsChanges[i].frame = (m.tpsChanges[i].frame + 1) >>> 0;
    for (i = 0; i < m.anchors.length; i++) m.anchors[i].frame = (m.anchors[i].frame + 1) >>> 0;
    if (m.lastFrame > 0) m.lastFrame = (m.lastFrame + 1) >>> 0;
    return m;
  }

  function fmtEchoNum(v) {
    if (v === 0) return "0";
    if (!isFinite(v)) return String(v);
    var neg = v < 0, av = Math.abs(v);
    var parts = av.toExponential(8).split("e");
    var exp = parseInt(parts[1], 10);
    var digits = parts[0].replace(".", "").replace(/0+$/, "");
    if (digits === "") digits = "0";
    var out;
    if (exp < -4 || exp >= 9) {
      var rest = digits.slice(1);
      out = digits[0] + (rest ? "." + rest : "") + "e" + (exp >= 0 ? "+" : "-") + String(Math.abs(exp)).padStart(2, "0");
    } else if (exp >= 0) {
      if (digits.length <= exp + 1) out = digits + "0".repeat(exp + 1 - digits.length);
      else out = digits.slice(0, exp + 1) + "." + digits.slice(exp + 1);
    } else {
      out = "0." + "0".repeat(-exp - 1) + digits;
    }
    return (neg ? "-" : "") + out;
  }

  function writeEcho(macro) {
    var fixesByFrame = new Map();
    for (var fi = 0; fi < macro.fixes.length; fi++) fixesByFrame.set(macro.fixes[fi].frame, macro.fixes[fi]);
    var inputs = macro.inputs.slice().sort(function (a, b) { return a.frame - b.frame; });
    var fps = macro.tps > 0 ? macro.tps : 240;
    var out = "{\n  \"fps\": " + fmtEchoNum(fps) + ",\n  \"inputs\": [";
    var first = true;
    for (var i = 0; i < inputs.length; i++) {
      var inp = inputs[i];
      out += first ? "\n" : ",\n";
      first = false;
      var storedFrame = inp.frame > 0 ? inp.frame - 1 : 0;
      out += "    {\n      \"frame\": " + storedFrame + ",\n      \"holding\": " + (inp.down ? "true" : "false");
      if (inp.player2) out += ",\n      \"player_2\": true";
      var fx = fixesByFrame.get(inp.frame);
      if (fx) {
        var hasX = inp.player2 ? fx.hasP2X : fx.hasP1X;
        var hasR = inp.player2 ? fx.hasP2R : fx.hasP1R;
        var x = inp.player2 ? fx.p2x : fx.p1x;
        var r = inp.player2 ? fx.p2r : fx.p1r;
        if (hasX && x !== 0) out += ",\n      \"x_position\": " + fmtEchoNum(x);
        if (hasR && r !== 0) out += ",\n      \"rotation\": " + fmtEchoNum(r);
      }
      out += "\n    }";
    }
    out += inputs.length ? "\n  ]\n}\n" : "]\n}\n";
    return te.encode(out);
  }

  function formatFromExtension(name) {
    var n = String(name || "").toLowerCase();
    if (n.endsWith(".gdr.json")) return FORMATS.GdrJson;
    if (n.endsWith(".tzm")) return FORMATS.Topaz;
    if (n.endsWith(".gdr2")) return FORMATS.Gdr2;
    if (n.endsWith(".gdr")) return FORMATS.Gdr;
    if (n.endsWith(".tcm")) return FORMATS.Tcm;
    if (n.endsWith(".cml")) return FORMATS.Cml;
    if (n.endsWith(".slc") || n.endsWith(".slc3")) return FORMATS.Slc3;
    if (n.endsWith(".echo") || n.endsWith(".ech2")) return FORMATS.Echo;
    if (n.endsWith(".aml")) return FORMATS.Aml;
    if (n.endsWith(".xyz")) return FORMATS.Xyz;
    if (n.endsWith(".xd")) return FORMATS.Xd;
    if (n.endsWith(".omega")) return FORMATS.Omega;
    if (n.endsWith(".txt") || n.endsWith(".csv")) return FORMATS.Text;
    return FORMATS.Unknown;
  }

  function detectFormat(filename, data) {
    var len = data.length;
    function starts(a, b, c, d) {
      return len >= arguments.length && data[0] === a && (arguments.length < 2 || data[1] === b) &&
        (arguments.length < 3 || data[2] === c) && (arguments.length < 4 || data[3] === d);
    }
    if (len >= 4 && data[0] === 0x54 && data[1] === 0x50 && data[2] === 0x5A && data[3] === 0x4D) return FORMATS.Topaz;
    if (len >= 4 && data[0] === 0x47 && data[1] === 0x44 && data[2] === 0x52 && data[3] === 0x02) return FORMATS.Gdr2;
    if (len >= 8 && data[0] === 0x53 && data[1] === 0x4C && data[2] === 0x43 && data[3] === 0x33 && data[4] === 0x52 && data[5] === 0x50 && data[6] === 0x4C && data[7] === 0x59) return FORMATS.Slc3;
    if (len >= 4 && data[0] === 0x45 && data[1] === 0x43 && data[2] === 0x48 && data[3] === 0x32) return FORMATS.Echo;
    if (len >= 4 && data[0] === 0xD7 && data[1] === 0x8A && data[2] === 0x3E && data[3] === 0x91) return FORMATS.Cml;
    if (len >= 16 && data[0] === 0x9f && data[1] === 0x88 && data[2] === 0x89 && data[3] === 0x84 && data[4] === 0x9f && data[5] === 0x3b && data[6] === 0x1d && data[7] === 0xd8) return FORMATS.Tcm;
    if (len >= 4 && data[0] === 0x41 && data[1] === 0x4D && data[2] === 0x4C && data[3] === 0x03) return FORMATS.Aml;
    if (len >= 4 && data[0] === 0x58 && data[1] === 0x59 && data[2] === 0x5A) {
      var v = data[3];
      if ((v >= 0x32 && v <= 0x36) || v === 0x4D) return FORMATS.Xyz;
    }
    if (len >= 5 && data[0] === 0x4F && data[1] === 0x4D && data[2] === 0x45 && data[3] === 0x47 && data[4] === 0x41) return FORMATS.Omega;
    if (len >= 4 && data[0] === 0x4D && data[1] === 0x45 && data[2] === 0x54 && data[3] === 0x41) return FORMATS.Echo;
    if (len >= 4 && data[0] === 0x43 && data[1] === 0x4D && data[2] === 0x4C && data[3] === 0x00) return FORMATS.Cml;

    var first = 0;
    while (first < len && (data[first] === 32 || (data[first] >= 9 && data[first] <= 13))) first++;
    if (first < len && (data[first] === 0x7B || data[first] === 0x5B)) {
      var lowerName = String(filename || "").toLowerCase();
      if (lowerName.endsWith(".echo") || lowerName.endsWith(".ech2")) return FORMATS.Echo;
      return FORMATS.GdrJson;
    }
    if (first < len) {
      var b = data[first];
      if ((b >= 0x80 && b <= 0x8F) || b === 0xDE || b === 0xDF) return FORMATS.Gdr;
    }
    return formatFromExtension(filename);
  }

  function formatName(f) {
    var info = FORMAT_BY_ID[f];
    return info ? info.name : "Unknown";
  }
  function formatExtension(f) {
    var info = FORMAT_BY_ID[f];
    return info ? info.ext : "";
  }

  function conversionLosses(target, macro) {
    var losses = [];
    var hasSubframe = false, i;
    for (i = 0; i < macro.inputs.length; i++) if (macro.inputs[i].subframe !== 0) { hasSubframe = true; break; }
    switch (target) {
      case "topaz":
        break;
      case "gdr":
      case "gdrjson":
        if (macro.tpsChanges.length) losses.push("mid-level TPS changes");
        if (macro.checkpoints.length) losses.push("checkpoints");
        break;
      case "gdr2":
        if (macro.tpsChanges.length) losses.push("mid-level TPS changes");
        if (macro.checkpoints.length) losses.push("checkpoints");
        if (hasSubframe) losses.push("subframe timing");
        break;
      case "tcm":
        if (macro.fixes.length) losses.push("frame fixes");
        if (macro.tpsChanges.length) losses.push("mid-level TPS changes");
        if (macro.checkpoints.length) losses.push("checkpoints");
        if (hasSubframe) losses.push("subframe timing");
        break;
      case "slc3":
        if (macro.fixes.length) losses.push("frame fixes");
        if (macro.checkpoints.length) losses.push("checkpoints");
        if (hasSubframe) losses.push("subframe timing");
        break;
      case "aml":
        if (macro.fixes.length) losses.push("frame fixes");
        if (macro.tpsChanges.length) losses.push("mid-level TPS changes");
        if (macro.checkpoints.length) losses.push("checkpoints");
        if (hasSubframe) losses.push("subframe timing");
        break;
      case "cml":
        if (macro.tpsChanges.length) losses.push("mid-level TPS changes");
        if (macro.checkpoints.length) losses.push("checkpoints");
        if (hasSubframe) losses.push("subframe timing");
        break;
      case "echo":
        if (macro.fixes.length) losses.push("frame fix Y position and velocity");
        for (i = 0; i < macro.inputs.length; i++) if (macro.inputs[i].button !== 1) { losses.push("left/right buttons"); break; }
        if (macro.tpsChanges.length) losses.push("mid-level TPS changes");
        if (macro.checkpoints.length) losses.push("checkpoints");
        if (hasSubframe) losses.push("subframe timing");
        break;
      case "xyz":
        if (macro.checkpoints.length) losses.push("checkpoints");
        break;
      case "xd":
        for (i = 0; i < macro.fixes.length; i++) if (macro.fixes[i].hasP1R || macro.fixes[i].hasP2R) { losses.push("frame fix rotation"); break; }
        if (macro.tpsChanges.length) losses.push("mid-level TPS changes");
        if (macro.checkpoints.length) losses.push("checkpoints");
        if (hasSubframe) losses.push("subframe timing");
        break;
      case "omega":
      case "text":
        if (macro.fixes.length) losses.push("frame fixes");
        if (macro.tpsChanges.length) losses.push("mid-level TPS changes");
        if (macro.checkpoints.length) losses.push("checkpoints");
        if (hasSubframe) losses.push("subframe timing");
        break;
      default:
        losses.push("format is not writable");
        break;
    }
    if (target !== "topaz" && macro.anchors.length) losses.push("azurite anchors");
    return losses;
  }

  function readMacro(format, data) {
    var bytes = bytesOf(data);
    switch (format) {
      case "topaz": return readTopaz(bytes);
      case "gdr": return readGdr(bytes);
      case "gdr2": return readGdr2(bytes);
      case "gdrjson": return readGdr(bytes);
      case "tcm": return readTcm(bytes);
      case "cml": return readCml(bytes);
      case "slc3": return readSlc3(bytes);
      case "echo": return readEcho(bytes);
      case "aml": return readAml(bytes);
      case "xyz": return readXyz(bytes);
      case "xd": return readXd(bytes);
      case "omega": return readOmega(bytes);
      case "text": return readText(bytes);
      default: throw new Error("unknown macro format");
    }
  }

  function writeMacro(format, macro) {
    switch (format) {
      case "topaz": return writeTopaz(macro);
      case "gdr": return writeGdr(macro);
      case "gdr2": return writeGdr2(macro);
      case "gdrjson": return writeGdrJson(macro);
      case "tcm": return writeTcm(macro);
      case "slc3": return writeSlc3(macro);
      case "aml": return writeAml(macro);
      case "cml": return writeCml(macro);
      case "echo": return writeEcho(macro);
      case "xyz": return writeXyz(macro);
      case "xd": return writeXd(macro);
      case "omega": return writeOmega(macro);
      case "text": return writeText(macro);
      default: throw new Error("format is not writable");
    }
  }

  function readMacroFile(filename, data) {
    var bytes = bytesOf(data);
    var format = detectFormat(filename, bytes);
    if (format === FORMATS.Unknown) throw new Error("unrecognized macro format");
    return { format: format, macro: readMacro(format, bytes) };
  }

  function writeMacroFile(format, macro) {
    return { format: format, data: writeMacro(format, macro) };
  }

  function summarizeMacro(m) {
    return {
      inputs: m.inputs.length,
      fixes: m.fixes.length,
      tpsChanges: m.tpsChanges.length,
      checkpoints: m.checkpoints.length,
      anchors: m.anchors.length,
      lastFrame: m.lastFrame,
      tps: m.tps,
      duration: m.duration,
      twoPlayer: m.twoPlayer || anyTwoPlayer(m),
      seed: m.seedSet ? m.seed : null,
      author: m.author,
      botName: m.botName,
      botVersion: m.botVersion,
      levelName: m.levelName,
      levelID: m.levelID
    };
  }

  root.TopazFormats = {
    FORMATS: FORMATS,
    FORMAT_LIST: FORMAT_LIST,
    FORMAT_BY_ID: FORMAT_BY_ID,
    formatFromExtension: formatFromExtension,
    detectFormat: detectFormat,
    formatName: formatName,
    formatExtension: formatExtension,
    conversionLosses: conversionLosses,
    readMacro: readMacro,
    writeMacro: writeMacro,
    readMacroFile: readMacroFile,
    writeMacroFile: writeMacroFile,
    summarizeMacro: summarizeMacro
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
