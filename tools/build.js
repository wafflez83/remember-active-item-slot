// Builds, installs and uninstalls Remember Active Item Slot.
//   node tools/build.js              build out/pakNN_dir.vpk and the release zip
//   node tools/build.js --install    build, copy into game/citadel/addons, mount addons in gameinfo.gi if needed
//   node tools/build.js --uninstall  undo everything --install did
//   --offline                        use the bundled stock layout instead of fetching the latest
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { ROOT, OUT, CACHE, loadConfig, findGamePath, readVpkIndex, extractVpkFile } = require('./common');
const { compileJs, compileXml } = require('./s2res');
const { writeVpk } = require('./vpk');

const LAYOUT = 'panorama/layout/citadel_hud_active_mods.vxml_c';
const STOCK_XML_URL = 'https://raw.githubusercontent.com/SteamTracking/GameTracking-Deadlock/master/game/citadel/pak01_dir/panorama/layout/citadel_hud_active_mods.xml';
const BUNDLED_XML = path.join(ROOT, 'data', 'stock_citadel_hud_active_mods.xml');
const ITEMS = path.join(ROOT, 'data', 'active_items.json');
const INSTALL_RECORD = path.join(CACHE, 'installed.json');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

const log = (m) => console.log(m);
function loadItems() { return JSON.parse(fs.readFileSync(ITEMS, 'utf8')); }

// Data prepended to the script. Players choose their slots in game.
function scriptData(cfg, items) {
  if (cfg.storeUrl && !/^https:\/\/[^\s#]+$/.test(cfg.storeUrl)) throw new Error('"storeUrl" must be an https:// address with no #');
  const iconUse = {};
  for (const it of items) for (const k of it.icons) iconUse[k] = (iconUse[k] || 0) + 1;
  const icons = {};
  for (const it of items) it.icons.forEach((k, i) => { if (i === 0 || iconUse[k] === 1) icons[k] = it.id; });
  return {
    version: VERSION,
    items: items.map((it) => ({ id: it.id, name: it.name, cat: it.category, tier: it.tier, icon: it.icons[0] }))
      .sort((a, b) => a.tier - b.tier || a.name.localeCompare(b.name)),
    icons,
    storeUrl: cfg.storeUrl || '',
  };
}

function injectScript(xml, scriptResource) {
  xml = xml.replace(/^<!--.*?-->\s*/s, '');
  if (!/<ActiveAbilitiesMenu>/.test(xml) || !/id="abilitiesContainer"/.test(xml)) {
    throw new Error('the stock citadel_hud_active_mods layout changed shape; this build needs updating');
  }
  if (xml.includes('remember_active_item_slot')) throw new Error('layout already has the script');
  const inc = `\t\t<include src="s2r://${scriptResource}" />\n`;
  if (xml.includes('</scripts>')) return xml.replace('</scripts>', inc + '\t</scripts>');
  return xml.replace('</styles>', '</styles>\n\t<scripts>\n' + inc + '\t</scripts>');
}

async function stockXml(offline) {
  if (!offline) {
    try {
      const res = await fetch(STOCK_XML_URL);
      if (res.ok) { const t = await res.text(); if (t.includes('ActiveAbilitiesMenu')) return t; }
      log(`(could not fetch the latest stock layout: HTTP ${res.status}; using the bundled copy)`);
    } catch (e) { log(`(could not fetch the latest stock layout: ${e.message}; using the bundled copy)`); }
  }
  return fs.readFileSync(BUNDLED_XML, 'utf8');
}

// templates: { xml: Buffer (stock .vxml_c), js: Buffer (stock script), jsExt: 'vts_c' | 'vjs_c' }
function buildFiles(data, xmlSource, templates) {
  const scriptResource = 'panorama/scripts/remember_active_item_slot.' + templates.jsExt;
  const script = 'var RAIS_DATA = ' + JSON.stringify(data) + ';\n' + fs.readFileSync(path.join(ROOT, 'src', 'panorama', 'remember_active_item_slot.js'), 'utf8');
  const layout = injectScript(xmlSource, scriptResource);
  return {
    layout, script,
    files: [
      { path: LAYOUT, data: compileXml(layout, templates.xml) },
      { path: scriptResource, data: compileJs(script, templates.js) },
    ],
  };
}

function gameTemplates(pak01) {
  const index = readVpkIndex(pak01);
  if (!index.has(LAYOUT)) throw new Error(`${LAYOUT} is not in pak01_dir.vpk any more; the game changed and this mod needs updating`);
  const jsPath = ['panorama/scripts/async.vts_c', 'panorama/scripts/async.vjs_c'].find((p) => index.has(p))
    || [...index].find((p) => /^panorama\/scripts\/.*\.v(ts|js)_c$/.test(p));
  if (!jsPath) throw new Error('no stock Panorama script in pak01_dir.vpk to use as a template');
  return { xml: extractVpkFile(pak01, LAYOUT), js: extractVpkFile(pak01, jsPath), jsExt: jsPath.split('.').pop() };
}

// Minimal zip writer (deflate), for the GameBanana download.
function writeZip(outPath, entries) {
  const crcOf = (b) => zlib.crc32(b) >>> 0;
  const locals = [], centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const comp = zlib.deflateRawSync(e.data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(0, 10); h.writeUInt32LE(crcOf(e.data), 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(e.data.length, 22);
    h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
    locals.push(h, name, comp);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(0, 12); c.writeUInt32LE(crcOf(e.data), 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(e.data.length, 24);
    c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    centrals.push(c, name);
    offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  fs.writeFileSync(outPath, Buffer.concat([...locals, cd, end]));
}

// Game layouts the script reads by panel id. Another mod changing these is usually fine; a mod
// replacing LAYOUT itself means only one of the two can load.
const READS = {
  'panorama/layout/hud.vxml_c': 'main HUD',
  'panorama/layout/hud_ability_icon_active.vxml_c': 'active item slots',
  'panorama/layout/citadel_shop_mod_view.vxml_c': 'shop item cards',
  'panorama/layout/citadel_ui_binding.vxml_c': 'key hints',
  'panorama/layout/citadel_ui_keyboard_binding.vxml_c': 'key hints',
  'panorama/layout/citadel_ui_keyboard_glyph.vxml_c': 'key hints',
};
function otherMods(gamePath, ownTarget) {
  const dir = path.join(gamePath, 'game', 'citadel', 'addons');
  if (!fs.existsSync(dir)) return { clash: [], touches: [] };
  const clash = [], touches = [];
  for (const f of fs.readdirSync(dir)) {
    if (!/_dir\.vpk$/i.test(f) || path.join(dir, f) === ownTarget) continue;
    let index; try { index = readVpkIndex(path.join(dir, f)); } catch (e) { continue; }
    if (index.has(LAYOUT)) clash.push(f);
    const t = [...new Set(Object.keys(READS).filter((k) => index.has(k)).map((k) => READS[k]))];
    if (t.length) touches.push(`${f} (${t.join(', ')})`);
  }
  return { clash, touches };
}

const ADDON_SEARCH_PATHS = [
  ['Game', 'citadel/addons'], ['Mod', 'citadel'], ['Write', 'citadel'], ['Game', 'citadel'],
  ['Mod', 'core'], ['Write', 'core'], ['Game', 'core'],
];
// Same mount as Deadlock Mod Manager: only the SearchPaths block, never ConVars.
// Returns { original, inserted } when it changed the file, so uninstall can put it back exactly.
function patchGameinfo(gamePath) {
  const gi = path.join(gamePath, 'game', 'citadel', 'gameinfo.gi');
  const text = fs.readFileSync(gi, 'utf8');
  if (/^\s*Game\s+"?citadel[\/\\]addons"?\s*$/mi.test(text)) {
    return null; // mods already load (mod manager or a manual edit): leave it exactly as it is
  }
  const m = /^([ \t]*)Game[ \t]+citadel[ \t]*\r?\n[ \t]*Game[ \t]+core[ \t]*$/m.exec(text);
  if (!m) {
    const block = (/SearchPaths\s*\{[\s\S]*?\}/.exec(text) || ['(no SearchPaths block found)'])[0];
    throw new Error('gameinfo.gi looks different from what this tool knows, so it was not changed. ' +
      'Add the line  Game citadel/addons  above  Game citadel  in its SearchPaths block by hand (or let a mod manager do it), then run install again.\n' +
      'Your SearchPaths block:\n' + block);
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const inserted = ADDON_SEARCH_PATHS.map(([k, v]) => `${m[1]}${k.padEnd(20)}${v}`).join(eol);
  fs.mkdirSync(CACHE, { recursive: true });
  fs.copyFileSync(gi, path.join(CACHE, 'gameinfo.gi.bak'));
  fs.writeFileSync(gi, text.slice(0, m.index) + inserted + text.slice(m.index + m[0].length));
  log('mounted citadel/addons in gameinfo.gi');
  return { original: m[0], inserted };
}

function addonTarget(gamePath, n) { return path.join(gamePath, 'game', 'citadel', 'addons', `pak${String(n).padStart(2, '0')}_dir.vpk`); }
// A VPK that holds this mod's script is ours (an install that stopped halfway, or a pre-release build).
function isOurs(vpkPath) {
  try { return [...readVpkIndex(vpkPath)].some((p) => /^panorama\/scripts\/(remember_active_item_slot|active_item_slot_memory|active_slot_memory)\./.test(p)); } catch (e) { return false; }
}
function readRecord() { return fs.existsSync(INSTALL_RECORD) ? JSON.parse(fs.readFileSync(INSTALL_RECORD, 'utf8')) : null; }

function uninstall() {
  const rec = readRecord();
  if (!rec) {
    const gamePath = findGamePath(loadConfig());
    const dir = gamePath && path.join(gamePath, 'game', 'citadel', 'addons');
    const ours = dir && fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.vpk$/i.test(f) && isOurs(path.join(dir, f))) : [];
    ours.forEach((f) => { fs.unlinkSync(path.join(dir, f)); log(`removed ${path.join(dir, f)}`); });
    if (!ours.length) log('Remember Active Item Slot is not in the addons folder (if a mod manager installed it, remove it there).');
    return;
  }
  if (fs.existsSync(rec.target)) { fs.unlinkSync(rec.target); log(`removed ${rec.target}`); }
  const addons = path.dirname(rec.target);
  const others = fs.existsSync(addons) ? fs.readdirSync(addons).filter((f) => /\.vpk$/i.test(f)) : [];
  if (rec.gameinfo) {
    if (others.length) log(`left the addons line in gameinfo.gi: other mods still use it (${others.join(', ')})`);
    else {
      const gi = path.join(rec.gamePath, 'game', 'citadel', 'gameinfo.gi');
      const text = fs.readFileSync(gi, 'utf8');
      if (text.includes(rec.gameinfo.inserted)) { fs.writeFileSync(gi, text.replace(rec.gameinfo.inserted, rec.gameinfo.original)); log('restored gameinfo.gi'); }
      else log('gameinfo.gi changed since install (game update?); left as is. Steam > Deadlock > Properties > Installed Files > Verify restores it.');
    }
  }
  if (rec.createdAddons && fs.existsSync(addons) && fs.readdirSync(addons).length === 0) { fs.rmdirSync(addons); log('removed the empty addons folder'); }
  fs.unlinkSync(INSTALL_RECORD);
  log('uninstalled. Saved slots stay in the game\'s browser storage (a few hundred bytes) unless you used SLOTS > Clear all first.');
}

const PLAYER_README = (vpkName) => `Remember Active Item Slot (RAIS) ${VERSION} - Deadlock mod

Remembers which key each active item goes on. Buy the item and it moves to its key, every match.

INSTALL
  Deadlock Mod Manager: use the 1-click install on the GameBanana page.
  Manually: put ${vpkName} in  Deadlock\\game\\citadel\\addons\\  (any free pak number works).
  (gameinfo.gi must load the addons folder; mod managers and most mod installs set this up.)

USE
  In the shop, hover an active item and click a key in the strip that appears under it.
  Click the same key again to clear it. The SLOTS button in the shop lists every active item.

UNINSTALL
  Optional: SLOTS > Clear all (deletes your saved slots).
  Then delete the .vpk, or disable it in your mod manager. Nothing else on your PC is changed.
`;

async function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has('--uninstall')) return uninstall();
  const cfg = loadConfig();
  const items = loadItems();
  const data = scriptData(cfg, items);
  if (!data.storeUrl) log('note: no "storeUrl" in config.json, so slots are only kept until the game closes (see BUILDING.md)');

  const gamePath = findGamePath(cfg);
  if (!gamePath) throw new Error('Deadlock not found; set "gamePath" in config.json (the folder that contains game\\citadel)');
  const pak01 = path.join(gamePath, 'game', 'citadel', 'pak01_dir.vpk');
  const built = buildFiles(data, await stockXml(args.has('--offline')), gameTemplates(pak01));

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'citadel_hud_active_mods.xml'), built.layout);
  fs.writeFileSync(path.join(OUT, 'remember_active_item_slot.js'), built.script);
  const vpkName = `pak${String(cfg.pakNumber).padStart(2, '0')}_dir.vpk`;
  const vpk = path.join(OUT, vpkName);
  writeVpk(vpk, built.files);
  const zip = path.join(OUT, `RememberActiveItemSlot-${VERSION}.zip`);
  writeZip(zip, [{ name: vpkName, data: fs.readFileSync(vpk) }, { name: 'README.txt', data: Buffer.from(PLAYER_README(vpkName).replace(/\n/g, '\r\n')) }]);
  log(`built ${vpk}\nrelease zip: ${zip}`);

  const target = addonTarget(gamePath, cfg.pakNumber);
  const others = otherMods(gamePath, target);
  if (others.clash.length) log(`CONFLICT: ${others.clash.join(', ')} also replace the active item bar layout (citadel_hud_active_mods); only one of the two mods can load.`);
  if (others.touches.length) log(`compatible, but test once in game: these mods change UI this mod reads: ${others.touches.join('; ')}`);
  if (!others.clash.length && !others.touches.length) log('no other installed mod touches the files this mod uses.');

  if (args.has('--install')) {
    const rec = readRecord();
    if (fs.existsSync(target) && !(rec && rec.target === target) && !isOurs(target)) {
      throw new Error(`${target} belongs to another mod; set a different "pakNumber" in config.json (e.g. 89) and run again`);
    }
    // gameinfo first: if it can't be set up, nothing has been copied yet.
    const gameinfo = patchGameinfo(gamePath) || (rec ? rec.gameinfo : null);
    const createdAddons = !fs.existsSync(path.dirname(target));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(vpk, target);
    fs.mkdirSync(CACHE, { recursive: true });
    fs.writeFileSync(INSTALL_RECORD, JSON.stringify({ target, gamePath, gameinfo, createdAddons: rec ? rec.createdAddons : createdAddons, at: new Date().toISOString() }, null, 2));
    log(`installed -> ${target}\nrestart Deadlock fully for it to load. To remove everything: node tools/build.js --uninstall`);
  }
}

module.exports = { scriptData, injectScript, buildFiles, loadItems, writeZip, patchGameinfo, isOurs, otherMods };
if (require.main === module) main().catch((e) => { console.error('build failed: ' + e.message); process.exit(1); });
