// Shared helpers: config, game discovery, VPK reading.
// Game discovery and VPK reading adapted from deadlock-build-bubble (Apache-2.0, see THIRD_PARTY_LICENSE.txt).
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out');
const CACHE = path.join(ROOT, 'cache');
const CONFIG_PATH = path.join(ROOT, 'config.json');

const DEFAULT_CONFIG = {
  storeUrl: '',                    // https address of docs/index.html on GitHub Pages (see BUILDING.md)
  gamePath: '',                    // blank: found through Steam
  pakNumber: 88,                   // addons/pakNN_dir.vpk
};

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) return { ...DEFAULT_CONFIG };
  const user = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  return { ...DEFAULT_CONFIG, ...user };
}

function steamLibraries() {
  const roots = ['C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam',
    path.join(process.env.HOME || '', '.steam', 'steam'), path.join(process.env.HOME || '', '.local', 'share', 'Steam')];
  const libs = new Set();
  for (const r of roots) {
    const vdf = path.join(r, 'steamapps', 'libraryfolders.vdf');
    if (!fs.existsSync(vdf)) continue;
    libs.add(r);
    for (const m of fs.readFileSync(vdf, 'utf8').matchAll(/"path"\s+"([^"]+)"/g)) libs.add(m[1].replace(/\\\\/g, '\\'));
  }
  return [...libs];
}

function findGamePath(cfg) {
  if (cfg && cfg.gamePath && fs.existsSync(path.join(cfg.gamePath, 'game', 'citadel'))) return cfg.gamePath;
  for (const lib of steamLibraries()) {
    const p = path.join(lib, 'steamapps', 'common', 'Deadlock');
    if (fs.existsSync(path.join(p, 'game', 'citadel', 'gameinfo.gi'))) return p;
  }
  return '';
}

function walkVpk(dirVpkPath, onEntry) {
  const buf = fs.readFileSync(dirVpkPath);
  if (buf.readUInt32LE(0) !== 0x55aa1234) throw new Error('not a VPK: ' + dirVpkPath);
  const headerSize = buf.readUInt32LE(4) === 2 ? 28 : 12;
  const treeSize = buf.readUInt32LE(8);
  let o = headerSize;
  const str = () => { const e = buf.indexOf(0, o); const s = buf.toString('latin1', o, e); o = e + 1; return s; };
  for (;;) {
    const ext = str(); if (!ext) break;
    for (;;) {
      const dir = str(); if (!dir) break;
      for (;;) {
        const name = str(); if (!name) break;
        const e = { pre: buf.readUInt16LE(o + 4), arc: buf.readUInt16LE(o + 6), off: buf.readUInt32LE(o + 8), len: buf.readUInt32LE(o + 12) };
        e.preData = buf.subarray(o + 18, o + 18 + e.pre);
        o += 18 + e.pre;
        const full = (dir === ' ' ? '' : dir + '/') + name + (ext === ' ' ? '' : '.' + ext);
        if (onEntry(full, e, buf, headerSize + treeSize) === false) return;
      }
    }
  }
}

function readVpkIndex(vpkPath) {
  const out = new Set();
  walkVpk(vpkPath, (p) => { out.add(p); });
  return out;
}

function extractVpkFile(dirVpkPath, entryPath) {
  const want = entryPath.toLowerCase();
  let result = null;
  walkVpk(dirVpkPath, (p, e, buf, dataStart) => {
    if (p !== want) return true;
    if (!e.len) result = Buffer.from(e.preData);
    else if (e.arc === 0x7fff) result = Buffer.concat([e.preData, buf.subarray(dataStart + e.off, dataStart + e.off + e.len)]);
    else {
      const archive = dirVpkPath.replace(/_dir\.vpk$/i, '_' + String(e.arc).padStart(3, '0') + '.vpk');
      const fd = fs.openSync(archive, 'r');
      try { const data = Buffer.alloc(e.len); fs.readSync(fd, data, 0, e.len, e.off); result = Buffer.concat([e.preData, data]); }
      finally { fs.closeSync(fd); }
    }
    return false;
  });
  if (!result) throw new Error(`${entryPath} not found in ${dirVpkPath}`);
  return result;
}

module.exports = { ROOT, OUT, CACHE, CONFIG_PATH, DEFAULT_CONFIG, loadConfig, findGamePath, readVpkIndex, extractVpkFile };
