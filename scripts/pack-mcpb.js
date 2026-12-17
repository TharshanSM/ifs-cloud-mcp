#!/usr/bin/env node
"use strict";
// node scripts/pack-mcpb.js - builds dist/ifs-cloud-mcp-<version>.mcpb, the
// one-click Claude Desktop extension: a zip of manifest.json and what the
// server needs at run time (no tests, docs or examples). Node only - the zip
// is written here with zlib, so packing needs no npm package either.
// The archive is the same for the same files: fixed dates, sorted names.

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const HOME = path.resolve(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(HOME, "package.json"), "utf8"));
const manifest = JSON.parse(fs.readFileSync(path.join(HOME, "manifest.json"), "utf8"));
if (manifest.version !== pkg.version) {
  console.error("manifest.json is version " + manifest.version + ", package.json " + pkg.version + " - make them the same.");
  process.exit(1);
}

const FILES = ["manifest.json", "server.js", "package.json", "LICENSE", "README.md"]
  .concat(fs.readdirSync(path.join(HOME, "lib")).filter((f) => f.endsWith(".js")).map((f) => "lib/" + f))
  .concat(fs.readdirSync(path.join(HOME, "lib", "source")).filter((f) => f.endsWith(".js")).map((f) => "lib/source/" + f))
  .concat(["scripts/build-index.js"])
  .sort();

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

// 2026-01-01 00:00 in DOS form, for every entry.
const DOS_TIME = 0, DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

function zip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);          // version needed
    local.writeUInt16LE(0x0800, 6);      // names are UTF-8
    local.writeUInt16LE(8, 8);           // deflate
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, packed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);    // made by: Unix, 2.0 - so the mode below is read
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);        // extra
    central.writeUInt16LE(0, 32);        // comment
    central.writeUInt16LE(0, 34);        // disk
    central.writeUInt16LE(0, 36);        // internal attributes
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);   // a plain file, rw-r--r--
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + packed.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat(locals.concat([cd, end]));
}

// test/run.js reads FILES (every module server.js loads must be in it).
if (require.main === module) {
  const entries = FILES.map((name) => ({ name, data: fs.readFileSync(path.join(HOME, name)) }));
  const out = path.join(HOME, "dist", pkg.name + "-" + pkg.version + ".mcpb");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, zip(entries));
  console.log(out + " - " + entries.length + " files: " + FILES.join(", "));
}
module.exports = { FILES };

