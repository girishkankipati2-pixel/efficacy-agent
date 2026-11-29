/* xpt.js — SAS XPORT Version 5 reader, plain JavaScript, no dependencies.
 *
 * Reads a .xpt file (ArrayBuffer / Uint8Array) and returns
 *   { name, variables: [{name, type: 'numeric'|'character', length, label, format, formatLength, formatDecimals}],
 *     rows: [ { VARNAME: value, ... }, ... ] }
 * Numeric values are IEEE doubles; SAS missing values (. / .A-.Z / ._) are NaN.
 * Character values are strings with trailing spaces trimmed (SAS pads them).
 *
 * Format handled (verified against real files):
 *   - 80-byte header records: "HEADER RECORD*******" + 8-char type + " HEADER RECORD!!!!!!!"
 *     + 30 digits. Both the SAS-written family (LIBRARY / MEMBER / DSCRPTR /
 *     NAMESTR / OBS) and the readstat-written family (LIBV8 / MEMBV8 / DSCPTV8 /
 *     NAMSTV8 / OBSV8) are accepted.
 *   - NAMESTR entries are 140 bytes each; the count is the first 10 digits of
 *     the NAMESTR header record's numeric field.
 *   - The NAMESTR section is padded with spaces to a multiple of 80 bytes
 *     before the OBS header record, so the OBS record is found by scanning,
 *     not by fixed offsets.
 *   - Data rows are contiguous, each rowLength bytes; the file is padded with
 *     spaces to a multiple of 80 bytes at the end. Trailing all-space rows
 *     are padding, not data, and are dropped.
 *   - Numerics are IBM System/360 hexadecimal floats, big-endian. A variable
 *     shorter than 8 bytes stores the leading bytes; the rest are zero.
 *
 * Works as a classic <script> in the browser (sets globalThis.XPT) and as
 * require() in Node.
 */
(function (global) {
  'use strict';

  function XPTError(message) {
    this.name = 'XPTError';
    this.message = message || 'invalid XPORT file';
    if (Error.captureStackTrace) Error.captureStackTrace(this, XPTError);
  }
  XPTError.prototype = Object.create(Error.prototype);
  XPTError.prototype.constructor = XPTError;

  var HEADER_PREFIX = 'HEADER RECORD*******';

  function ascii(bytes, start, len) {
    var s = '';
    for (var i = 0; i < len; i++) s += String.fromCharCode(bytes[start + i]);
    return s;
  }

  function u16be(bytes, off) {
    return (bytes[off] << 8) | bytes[off + 1];
  }

  /* Decode a character field: try UTF-8, fall back to Latin-1 (byte-for-byte),
   * then strip trailing spaces (SAS pads character values with spaces). */
  var utf8Decoder = null;
  var utf8Strict = null;
  var latin1Decoder = null;
  function decodeChars(bytes) {
    if (typeof TextDecoder !== 'undefined') {
      if (!utf8Strict) utf8Strict = new TextDecoder('utf-8', { fatal: true });
      if (!latin1Decoder) latin1Decoder = new TextDecoder('iso-8859-1');
      try {
        return utf8Strict.decode(bytes).replace(/ +$/, '');
      } catch (e) {
        return latin1Decoder.decode(bytes).replace(/ +$/, '');
      }
    }
    // No TextDecoder (very old engine): ASCII/Latin-1 manual decode.
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return s.replace(/ +$/, '');
  }

  /* IBM System/360 hexadecimal floating point -> IEEE double.
   *
   * Layout (big-endian, 8 bytes): byte 0 = sign bit + 7-bit exponent biased
   * by 64; bytes 1..7 = 56-bit fraction. value = sign * fraction * 16^(exp-64).
   *
   * The 56-bit fraction does not fit in a JS number, so it is built with
   * BigInt and converted once with Number() — which rounds to the nearest
   * double, exactly like readstat/pyreadstat do. Multiplying by a power of
   * two afterwards is exact, so the result is the correctly rounded double:
   *   value = sign * Number(mantissa) * 2^(4*exp - 56)
   *
   * SAS missing values: the fraction is all zero and byte 0 is 0x2E ('.')
   * or 0x41-0x5A ('A'-'Z', .A-.Z) or 0x5F ('_', ._) -> NaN. All-zero bytes
   * are plain 0. A variable shorter than 8 bytes holds the leading bytes;
   * the rest are zero.
   */
  function ibmFloat(raw, len) {
    var b = new Uint8Array(8);
    var n = Math.min(len, 8);
    for (var i = 0; i < n; i++) b[i] = raw[i];
    var restZero = true;
    for (var j = 1; j < 8; j++) {
      if (b[j] !== 0) { restZero = false; break; }
    }
    if (restZero) {
      var c = b[0];
      if (c === 0x2e || (c >= 0x41 && c <= 0x5a) || c === 0x5f) return NaN;
      return 0; // all zero, or zero fraction with any exponent
    }
    var sign = (b[0] & 0x80) ? -1 : 1;
    var exp = (b[0] & 0x7f) - 64;
    var m = 0n;
    for (var k = 1; k < 8; k++) m = (m << 8n) | BigInt(b[k]);
    if (m === 0n) return 0;
    return sign * Number(m) * Math.pow(2, 4 * exp - 56);
  }

  /* Find every header record: offsets where the 20-byte prefix occurs. */
  function headerRecords(bytes) {
    var out = [];
    var needle = HEADER_PREFIX;
    var i = 0;
    while (i + 20 <= bytes.length) {
      var found = -1;
      for (var p = i; p + 20 <= bytes.length; p++) {
        var ok = true;
        for (var q = 0; q < 20; q++) {
          if (bytes[p + q] !== needle.charCodeAt(q)) { ok = false; break; }
        }
        if (ok) { found = p; break; }
      }
      if (found < 0) break;
      var type = ascii(bytes, found + 20, 8).replace(/ +$/, '');
      out.push({ offset: found, type: type });
      i = found + 80;
    }
    return out;
  }

  function parseXPT(input) {
    var bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (bytes.length < 80) throw new XPTError('file too short to be an XPORT file');
    if (ascii(bytes, 0, 20) !== HEADER_PREFIX) {
      throw new XPTError('not a SAS XPORT file (missing HEADER RECORD)');
    }
    var headers = headerRecords(bytes);

    var namestr = null;
    var obs = null;
    var descriptor = null;
    for (var h = 0; h < headers.length; h++) {
      var t = headers[h].type;
      if (t === 'NAMESTR' || t === 'NAMSTV8') namestr = headers[h];
      else if (t === 'OBS' || t === 'OBSV8') obs = headers[h];
      else if (t === 'DSCRPTR' || t === 'DSCPTV8') descriptor = headers[h];
    }
    if (!namestr) throw new XPTError('NAMESTR header record not found');
    // The count is the first 10 digits of the numeric field (offset +48).
    var countText = ascii(bytes, namestr.offset + 48, 10);
    var count = parseInt(countText, 10);
    if (!isFinite(count) || count <= 0 || count > 10000) {
      throw new XPTError('cannot read variable count from NAMESTR header (' + countText + ')');
    }
    var entryStart = namestr.offset + 80;
    if (entryStart + count * 140 > bytes.length) {
      throw new XPTError('file truncated inside NAMESTR records');
    }

    var variables = [];
    var rowLength = 0;
    for (var v = 0; v < count; v++) {
      var e = entryStart + v * 140;
      var vtype = u16be(bytes, e);
      var vlen = u16be(bytes, e + 4);
      var vnum = u16be(bytes, e + 6);
      var vname = ascii(bytes, e + 8, 8).replace(/ +$/, '');
      var vlabel = ascii(bytes, e + 16, 40).replace(/ +$/, '');
      var vformat = ascii(bytes, e + 56, 8).replace(/ +$/, '').replace(/\0/g, '');
      if (vtype !== 1 && vtype !== 2) {
        throw new XPTError('unknown variable type ' + vtype + ' for ' + vname);
      }
      if (vlen <= 0 || vlen > 200) {
        throw new XPTError('implausible length ' + vlen + ' for variable ' + vname);
      }
      variables.push({
        name: vname,
        type: vtype === 1 ? 'numeric' : 'character',
        length: vlen,
        number: vnum,
        label: vlabel,
        format: vformat,
        formatLength: u16be(bytes, e + 64),
        formatDecimals: u16be(bytes, e + 66)
      });
      rowLength += vlen;
    }
    // Sanity: variable numbers should run 1..count (SAS writes them so).
    // Not enforced strictly — some writers number from 0.

    if (!obs) throw new XPTError('OBS header record not found');
    var dataStart = obs.offset + 80;
    if (dataStart > bytes.length) throw new XPTError('file truncated before data');
    var dataBytes = bytes.length - dataStart;
    var nRows = Math.floor(dataBytes / rowLength);

    // Drop trailing rows that are entirely spaces: the file is padded with
    // spaces to a multiple of 80 bytes, which can look like extra rows when
    // the row length is short.
    function rowIsPadding(r) {
      var base = dataStart + r * rowLength;
      for (var i = 0; i < rowLength; i++) {
        if (bytes[base + i] !== 0x20) return false;
      }
      return true;
    }
    while (nRows > 0 && rowIsPadding(nRows - 1)) nRows--;

    // Dataset name lives in the descriptor record, 8 bytes at offset +8.
    var dsName = '';
    if (descriptor) {
      dsName = ascii(bytes, descriptor.offset + 80 + 8, 8).replace(/ +$/, '');
    }

    var rows = [];
    for (var r = 0; r < nRows; r++) {
      var base = dataStart + r * rowLength;
      var pos = base;
      var row = {};
      for (var vi = 0; vi < variables.length; vi++) {
        var variable = variables[vi];
        if (variable.type === 'numeric') {
          row[variable.name] = ibmFloat(bytes.subarray(pos, pos + variable.length), variable.length);
        } else {
          row[variable.name] = decodeChars(bytes.subarray(pos, pos + variable.length));
        }
        pos += variable.length;
      }
      rows.push(row);
    }
    return { name: dsName, variables: variables, rows: rows };
  }

  global.XPT = { parseXPT: parseXPT, XPTError: XPTError, ibmFloat: ibmFloat };
})(typeof globalThis !== 'undefined' ? globalThis : this);
