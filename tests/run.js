// Runs the real mod script, and the real save page, against a mock Panorama HUD, shop, embedded
// browser and server.   node tests/run.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const { execFileSync } = require('child_process');
const { scriptData, injectScript, buildFiles, loadItems, writeZip, patchGameinfo, isOurs, otherMods } = require('../tools/build');
const { readBlocks, writeResource } = require('../tools/s2res');
const { writeVpk } = require('../tools/vpk');
const { readVpkIndex, extractVpkFile } = require('../tools/common');

const ROOT = path.resolve(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'src', 'panorama', 'remember_active_item_slot.js'), 'utf8');
const PAGE = /<script>([\s\S]*?)<\/script>/.exec(fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8'))[1];
const items = loadItems();
const iconOf = (name) => items.find((i) => i.name === name).icons[0];
const idOf = (name) => items.find((i) => i.name === name).id;
const STORE = 'https://example.github.io/asm/';

class Panel {
  constructor(id, parent, type) { this.id = id || ''; this.paneltype = type || 'Panel'; this.kids = []; this.parent = null; this.cls = new Set(); this.style = {}; this.text = ''; this.src = ''; this.alive = true; this.events = {}; if (parent) parent.add(this); }
  add(c) { c.parent = this; this.kids.push(c); return c; }
  Children() { return this.kids.slice(); }
  GetParent() { return this.parent; }
  IsValid() { return this.alive; }
  AddClass(c) { this.cls.add(c); }
  BHasClass(c) { return this.cls.has(c); }
  BAscendantHasClass(c) { for (let p = this.parent; p; p = p.parent) if (p.cls.has(c)) return true; return false; }
  SetPanelEvent(ev, fn) { this.events[ev] = fn; }
  SetAttributeString(k, v) { (this.attrs = this.attrs || {})[k] = v; }
  SetAcceptsFocus(v) { this.acceptsFocus = v; }
  SetImage(s) { this.src = s; }
  DeleteAsync() { this.alive = false; if (this.parent) this.parent.kids = this.parent.kids.filter((k) => k !== this); }
  BHasHoverStyle() { return !!this.hoverMark; }
  GetPositionWithinWindow() { return { x: 300, y: 200 }; }
  get actualuiscale_x() { return 1; }
  get actuallayoutwidth() { return 90; }
  get actuallayoutheight() { return 120; }
  FindChildTraverse(id) { for (const k of this.kids) { if (k.id === id) return k; const f = k.FindChildTraverse(id); if (f) return f; } return null; }
  FindChildrenWithClassTraverse(c) { const out = []; const walk = (p) => p.kids.forEach((k) => { if (k.cls.has(c)) out.push(k); walk(k); }); walk(this); return out; }
  all() { const out = [this]; this.kids.forEach((k) => out.push(...k.all())); return out; }
}

// One "game session". Pass the same `disk` to simulate restarting the game.
function makeWorld({ nativeGlyphs = false, serverBase = 4, accept = true, latency = 0.1, storeUrl = STORE, pageUp = true, disk = {}, keys = ['Z', 'X', 'C', 'V'], menuId = 'ActiveAbilitiesMenu' } = {}) {
  const top = new Panel('CitadelHudRoot');
  const abil = new Panel('AbilitiesContainer', top);
  const menu = new Panel(menuId, abil);
  const bar = new Panel('abilitiesContainer', menu);
  // Real structure (hud_ability_icon_active.xml): DraggableAbilityIcon > ... > Image#ability_image
  const btns = [0, 1, 2, 3].map((i) => {
    const b = new Panel('', bar, 'DraggableAbilityIcon');
    const ic = new Panel('', new Panel('button_container', b), 'Panel');
    const keyc = new Panel('', ic);
    // Real key hint: CitadelBinding > .Contents > #KeyboardBindingComponent > #MainBind > #MainGlyph > #KeyboardKey > Label#KeyboardLetter
    const bindc = new Panel('ability_binding_component', keyc, 'CitadelBinding');
    new Panel('HoldProgressBG', bindc);
    const kb = new Panel('KeyboardBindingComponent', new Panel('', bindc), 'CitadelKeyboardBinding');
    const main = new Panel('MainBind', kb, 'CitadelKeyboardGlyph');
    new Panel('ModifierGlyph', main);
    new Panel('ModifierCombinerLabel', new Panel('ModifierCombiner', main), 'Label');
    new Panel('MainGlyph', main);
    new Panel('SecondaryBindSeparator', kb, 'Label');
    new Panel('ability_image', new Panel('', ic), 'Image');
    return b;
  });
  const shop = new Panel('CitadelHudHeroShop', top);
  const shopIcons = {};
  // Real structure (citadel_shop_mod_view.xml): CitadelShopMod > #background > #ModCard > ... > Image#ModIconImage,
  // plus decoration images (recommended star etc.) that must be ignored.
  const grid = new Panel('ShopGrid', new Panel('', shop));
  for (const it of items) {
    const card = new Panel('', grid, 'CitadelShopMod');
    const mc = new Panel('ModCard', new Panel('background', card));
    new Panel('', mc, 'Image').src = 's2r://panorama/images/upgrades/recommended_star_psd.vtex';
    new Panel('ModIconImage', new Panel('', mc), 'Image').src = `s2r://panorama/images/${it.icons[0]}_psd.vtex`;
    shopIcons[it.name] = card;
  }
  const w = {
    focusDrops: [],
    keyLabels: keys,
    t: 0, timers: [], logs: [], cmds: [], binds: [], titleHandlers: [], top, menu, btns, shop, shopIcons, disk,
    slots: ['', '', '', ''],
    // Rebind slot i: a letter, or { image } for keys drawn as glyph images, or { mod, key }.
    bindKey(i, k) {
      const main = btns[i].FindChildTraverse('MainBind');
      const mg = main.FindChildTraverse('MainGlyph'); mg.kids = [];
      const modg = main.FindChildTraverse('ModifierGlyph'); modg.kids = [];
      const key = typeof k === 'string' ? k : k.key;
      if (k.image) new Panel('MouseButtonImage', new Panel('MouseButton', mg)).style.backgroundImage = `url("s2r://panorama/images/glyphs/${k.image}.vsvg")`;
      else if (k.mouseUnreadable) new Panel('MouseButtonImage', new Panel('MouseButton', mg));
      else new Panel('KeyboardLetter', new Panel('KeyboardKey', mg), 'Label').text = key.toLowerCase() === key ? key : key;
      if (k.mod) new Panel('KeyboardLetter', new Panel('KeyboardKey', modg), 'Label').text = k.mod;
    },
    setSlot(i, name) { w.slots[i] = name; btns[i].FindChildTraverse('ability_image').src = name ? `s2r://panorama/images/${iconOf(name)}_psd.vtex` : ''; },
    buy(name, slot) { w.setSlot(slot, name); },
    openShop(v = true) { if (v) abil.AddClass('gShopOpen'); else abil.cls.delete('gShopOpen'); },
    // Hover: the card and all its ancestors report hover style, like the real UI.
    hover(name) { w.unhoverAll(); for (let p = shopIcons[name]; p; p = p.parent) p.hoverMark = true; },
    unhover(name) { w.unhoverAll(); },
    unhoverAll() { top.all().forEach((p) => { p.hoverMark = false; }); },
    strip() { return top.FindChildTraverse('RAISStrip'); },
    stripVisible() { return w.strip().style.visibility === 'visible'; },
    // Click key `label` in the hover strip, moving the mouse onto it like a player would.
    clickStrip(label) {
      const st = w.strip();
      const b = st.kids.find((k) => k.kids[0].text === label);
      w.unhoverAll(); st.hoverMark = true; b.hoverMark = true; w.run(0.2);
      b.events.onactivate(); w.run(0.3);
    },
    list() { return top.FindChildTraverse('RAISList'); },
    status() { return w.list().all().map((p) => p.text).find((t) => /^(Saved|Not saving|Loading|Saving)/.test(t)) || ''; },
    rowButtons(name) { // the four key buttons in the SLOTS row of an item
      const row = w.list().all().find((p) => p.kids.some((k) => k.text === name));
      return row.kids.slice(-4);
    },
    run(seconds) {
      const end = w.t + seconds;
      for (;;) {
        w.timers.sort((a, b) => a.at - b.at);
        const next = w.timers[0];
        if (!next || next.at > end) break;
        w.timers.shift(); w.t = next.at; next.fn();
      }
      w.t = end;
    },
  };
  // The embedded browser: runs the real store page in its own context, with localStorage on `disk`.
  function htmlPanel(p) {
    let page = null;
    p.SetURL = (url) => {
      const i = url.indexOf('#');
      const base = url.slice(0, i < 0 ? url.length : i), hash = i < 0 ? '' : url.slice(i);
      if (!pageUp) return;
      if (!page || page.base !== base) {
        const listeners = [];
        const doc = {}; let title = '';
        Object.defineProperty(doc, 'title', { get: () => title, set: (v) => { title = v; w.timers.push({ at: w.t + latency, fn: () => { for (let k = 0; k < 2; k++) w.titleHandlers.filter((h) => h.panel === p).forEach((h) => h.fn(p, v)); } }); } });
        const ls = { getItem: (k) => (k in disk ? disk[k] : null), setItem: (k, v) => { disk[k] = String(v); }, removeItem: (k) => { delete disk[k]; } };
        page = { base, loc: { hash }, listeners };
        page.ctx = vm.createContext({ location: page.loc, document: doc, localStorage: ls, window: { addEventListener: (ev, fn) => listeners.push(fn) }, JSON, decodeURIComponent, String });
        vm.runInContext(PAGE, page.ctx);
      } else { page.loc.hash = hash; page.listeners.forEach((fn) => fn()); }
    };
  }
  keys.forEach((k, i) => w.bindKey(i, k));
  const $ = {
    GetContextPanel: () => menu,
    Msg: (m) => w.logs.push(m),
    Schedule: (s, fn) => { const h = { at: w.t + (s || 1 / 60), fn }; w.timers.push(h); return h; },
    CancelScheduled: (h) => { w.timers = w.timers.filter((x) => x !== h); },
    CreatePanel: (type, parent, id, props) => {
      const p = new Panel(id, parent, type);
      p.props = props || {};
      if (type === 'CitadelHTMLPanel') htmlPanel(p);
      // The real CitadelBinding builds its glyph tree for a known action; simulate that when asked.
      if (type === 'CitadelBinding' && nativeGlyphs && /^Item[1-4]$/.test(p.props.action)) {
        new Panel('KeyboardLetter', new Panel('', new Panel('MainGlyph', new Panel('MainBind', new Panel('KeyboardBindingComponent', p)))), 'Label');
      }
      return p;
    },
    RegisterEventHandler: (ev, panel, fn) => { if (ev === 'HTMLTitle') w.titleHandlers.push({ panel, fn }); },
    RegisterKeyBind: (scope, code, fn) => w.binds.push({ scope, code, fn }),
    DispatchEvent: (ev, cmd) => {
      if (ev === 'DropInputFocus') { w.focusDrops.push(cmd); return; }
      if (ev !== 'CitadelConCommand') return;
      w.cmds.push(cmd);
      const m = /^swapactiveability (\d+) (\d+)$/.exec(cmd);
      if (!m || !accept) return;
      const a = +m[1] - serverBase, b = +m[2] - serverBase;
      if (a < 0 || a > 3 || b < 0 || b > 3) return;
      w.timers.push({ at: w.t + latency, fn: () => { const sa = w.slots[a], sb = w.slots[b]; w.setSlot(a, sb); w.setSlot(b, sa); } });
    },
  };
  w.start = () => {
    const data = scriptData({ storeUrl }, items);
    const ctx = vm.createContext({ $, RAIS_DATA: data, Date: { now: () => Math.round(w.t * 1000) }, JSON, encodeURIComponent, decodeURIComponent, String, Object, Array, Math, parseInt });
    vm.runInContext(SRC, ctx);
    w.run(1.5); // started, saved keys loaded
  };
  return w;
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('hover an item in the shop, click X in the strip; next game it moves to X on purchase', () => {
  const disk = {};
  const w = makeWorld({ disk });
  w.start();
  w.openShop(); w.run(1.2);
  w.hover('Dispel Magic'); w.run(0.3);
  assert(w.stripVisible(), 'strip shows under the hovered item');
  assert.strictEqual(w.strip().style.position, '281px 314px 0px');
  w.clickStrip('X');
  assert.deepStrictEqual(JSON.parse(disk.remember_active_item_slot).p, { [idOf('Dispel Magic')]: 1 });
  assert(/Saved\. Your slots/.test(w.status()), w.status());
  const w2 = makeWorld({ disk }); // restart the game
  w2.start();
  assert(w2.logs.some((l) => /loaded 1 saved slot/.test(l)));
  w2.buy('Dispel Magic', 0); w2.run(2);
  assert.deepStrictEqual(w2.slots, ['', 'Dispel Magic', '', '']);
  assert.deepStrictEqual(w2.cmds, ['swapactiveability 4 5']);
});
test('same key again clears; another key moves the saved slot; strip highlights it', () => {
  const disk = {};
  const w = makeWorld({ disk });
  w.start(); w.openShop(); w.run(1.2);
  const id = idOf('Dispel Magic');
  w.hover('Dispel Magic'); w.run(0.3);
  w.clickStrip('X'); assert.strictEqual(JSON.parse(disk.remember_active_item_slot).p[id], 1);
  const bx = w.strip().kids[1], bc = w.strip().kids[2];
  assert.notStrictEqual(bx.style.backgroundColor, bc.style.backgroundColor);
  w.clickStrip('C'); assert.strictEqual(JSON.parse(disk.remember_active_item_slot).p[id], 2);
  w.clickStrip('C'); assert.strictEqual(JSON.parse(disk.remember_active_item_slot).p[id], undefined);
  
});
test('strip shows the keys the player actually bound: letters, mouse buttons, modifiers (read from the HUD)', () => {
  const disk = {};
  const w = makeWorld({ disk, keys: ['1', 'q', { mod: 'SHIFT', key: 'F' }, { image: 'mouse_4' }] });
  w.start(); w.openShop(); w.run(1.2);
  w.hover('Warp Stone'); w.run(0.3);
  assert.deepStrictEqual(w.strip().kids.map((b) => b.kids[0].text), ['1', 'Q', 'S+F', 'M4'], 'short labels on buttons');
  w.clickStrip('M4');
  assert.strictEqual(JSON.parse(disk.remember_active_item_slot).p[idOf('Warp Stone')], 3);
  assert(w.rowButtons('Warp Stone').map((b) => b.kids[0].text).join() === '1,Q,S+F,M4');
  w.hover('Warp Stone'); w.run(0.2); w.clickStrip('S+F');
  assert(w.top.FindChildTraverse('RAISToast').text.includes('SHIFT+F'), 'notices use the full name');
});

test('rebinding slot 4 from V to K mid-game updates the strip and SLOTS within a moment', () => {
  const w = makeWorld();
  w.start(); w.openShop(); w.run(1.2);
  w.hover('Dispel Magic'); w.run(0.2);
  assert.strictEqual(w.strip().kids[3].kids[0].text, 'V');
  w.bindKey(3, 'K'); w.run(0.5);
  assert.strictEqual(w.strip().kids[3].kids[0].text, 'K');
  assert.strictEqual(w.rowButtons('Dispel Magic')[3].kids[0].text, 'K');
});
test('strip: stays while the mouse is on it, hides when the mouse leaves, never shows with the shop closed', () => {
  const w = makeWorld();
  w.start(); w.openShop(); w.run(1.2);
  w.hover('Dispel Magic'); w.run(0.3);
  w.unhoverAll(); w.strip().hoverMark = true; w.run(2);
  assert(w.stripVisible(), 'stays while hovered');
  w.unhoverAll(); w.run(1);
  assert(!w.stripVisible(), 'hidden after leaving');
  w.hover('Rusted Barrel'); w.run(0.3);
  assert(w.stripVisible());
  w.openShop(false); w.run(0.3);
  assert(!w.stripVisible());
  w.hover('Dispel Magic'); w.run(0.5);
  assert(!w.stripVisible());
});
test('turning the hover strip off hides it', () => {
  const disk = {};
  const w = makeWorld({ disk });
  w.start(); w.openShop(); w.run(1.2);
  const off = w.list().all().find((p) => p.kids[0] && /Hover strip: on/.test(p.kids[0].text));
  off.events.onactivate(); w.run(0.5);
  w.hover('Dispel Magic'); w.run(0.5);
  assert(!w.stripVisible());
  assert.strictEqual(JSON.parse(disk.remember_active_item_slot).g, 0);
});
test('hovering an item on your own item bar shows the strip too', () => {
  const disk = {};
  const w = makeWorld({ disk });
  w.setSlot(0, 'Warp Stone');
  w.start(); w.openShop(); w.run(1.2);
  w.unhoverAll(); for (let p = w.btns[0]; p; p = p.parent) p.hoverMark = true; w.run(0.3);
  assert(w.stripVisible());
  w.clickStrip('C'); w.run(2);
  assert.strictEqual(JSON.parse(disk.remember_active_item_slot).p[idOf('Warp Stone')], 2);
  assert.deepStrictEqual(w.slots, ['', '', 'Warp Stone', '']);
});
test('SLOTS panel buttons toggle too, and highlight the saved key', () => {
  const disk = {};
  const w = makeWorld({ disk });
  w.start(); w.openShop(); w.run(1.2);
  const b = w.rowButtons('Metal Skin');
  b[3].events.onactivate(); w.run(0.5);
  assert.strictEqual(JSON.parse(disk.remember_active_item_slot).p[idOf('Metal Skin')], 3);
  assert.notStrictEqual(b[3].style.backgroundColor, b[0].style.backgroundColor);
  b[3].events.onactivate(); w.run(0.5);
  assert.deepStrictEqual(JSON.parse(disk.remember_active_item_slot).p, {});
});

test('saving a key for an item you already own moves it right away', () => {
  const w = makeWorld();
  w.setSlot(0, 'Dispel Magic');
  w.start(); w.openShop(); w.run(1.2);
  w.hover('Dispel Magic'); w.run(0.3); w.clickStrip('V'); w.run(2);
  assert.deepStrictEqual(w.slots, ['', '', '', 'Dispel Magic']);
});
test('Clear all needs a second click, then wipes the saved data', () => {
  const disk = {};
  const w = makeWorld({ disk });
  w.start(); w.openShop(); w.run(1.2);
  w.hover('Dispel Magic'); w.run(0.3); w.clickStrip('X');
  const clear = w.list().all().find((p) => p.kids[0] && p.kids[0].text === 'Clear all');
  clear.events.onactivate(); w.run(0.3);
  assert(disk.remember_active_item_slot, 'first click only asks');
  clear.events.onactivate(); w.run(0.5);
  assert.strictEqual(disk.remember_active_item_slot, undefined);
  const w2 = makeWorld({ disk }); w2.start();
  assert(w2.logs.some((l) => /loaded 0 saved slot/.test(l)));
});

test('without a save page it still works for the session and says so', () => {
  const w = makeWorld({ storeUrl: '' });
  w.start(); w.openShop(); w.run(1.2);
  assert(/Not saving between matches \(no save page configured\)/.test(w.status()));
  w.hover('Dispel Magic'); w.run(0.3); w.clickStrip('X');
  w.buy('Dispel Magic', 0); w.run(2);
  assert.deepStrictEqual(w.slots, ['', 'Dispel Magic', '', '']);
});

test('save page unreachable: times out to session-only mode', () => {
  const w = makeWorld({ pageUp: false });
  w.start(); w.openShop(); w.run(16);
  assert(/Not saving between matches \(no answer from the save page/.test(w.status()), w.status());
  w.hover('Dispel Magic'); w.run(0.3); w.clickStrip('X');
  w.buy('Dispel Magic', 0); w.run(2);
  assert.strictEqual(w.slots[1], 'Dispel Magic');
});

test('leaves items alone that were already there when the HUD loaded; ignores other bars', () => {
  const disk = { remember_active_item_slot: JSON.stringify({ v: 1, p: { [idOf('Dispel Magic')]: 1 } }) };
  const w = makeWorld({ disk });
  w.setSlot(0, 'Dispel Magic');
  w.start(); w.run(2);
  assert.deepStrictEqual(w.cmds, []);
  const w2 = makeWorld({ disk, menuId: 'CosmeticAbilitiesMenu' });
  w2.start(); w2.buy('Dispel Magic', 0); w2.run(2);
  assert.deepStrictEqual(w2.cmds, []);
  assert(!w2.list(), 'no UI from the cosmetic bar');
});

test('items sharing an old ability image are told apart by shop icon', () => {
  const d = scriptData({}, items);
  assert.strictEqual(d.icons['items/vitality/divine_barrier'], 'upgrade_divine_barrier');
  assert.strictEqual(d.icons['items/vitality/guardian_ward'], 'upgrade_guardian_ward');
  assert.strictEqual(d.icons['upgrades/mods_armor/savior'], undefined);
  assert.throws(() => scriptData({ storeUrl: 'http://x' }, items), /https/);
});

test('build: layout, resources, VPK and release zip read back', () => {
  const xmlT = writeResource(3, [['RERL', Buffer.from('rerl')], ['RED2', Buffer.from('red2')], ['DATA', Buffer.from('x')]]);
  const jsT = writeResource(0, [['RED2', Buffer.from('red2js')], ['DATA', Buffer.from('js')]]);
  const xml = fs.readFileSync(path.join(ROOT, 'data', 'stock_citadel_hud_active_mods.xml'), 'utf8');
  const b = buildFiles(scriptData({ storeUrl: STORE }, items), xml, { xml: xmlT, js: jsT, jsExt: 'vts_c' });
  assert(b.layout.includes('<Panel id="abilitiesContainer" />') && b.layout.includes('remember_active_item_slot.vts_c'));
  const js = readBlocks(b.files[1].data);
  new vm.Script(js.blocks.DATA.toString('utf8'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asm-'));
  const vpk = path.join(dir, 'pak88_dir.vpk');
  writeVpk(vpk, b.files);
  assert(readVpkIndex(vpk).has('panorama/layout/citadel_hud_active_mods.vxml_c'));
  assert(extractVpkFile(vpk, 'panorama/scripts/remember_active_item_slot.vts_c').equals(b.files[1].data));
  const zip = path.join(dir, 'r.zip');
  writeZip(zip, [{ name: 'pak88_dir.vpk', data: fs.readFileSync(vpk) }, { name: 'README.txt', data: Buffer.from('hi') }]);
  const t = execFileSync('unzip', ['-t', zip]).toString();
  assert(/No errors detected/.test(t), t);
});

test('install then uninstall leaves gameinfo.gi byte-identical', () => {
  const g = fs.mkdtempSync(path.join(os.tmpdir(), 'asmgame-'));
  fs.mkdirSync(path.join(g, 'game', 'citadel'), { recursive: true });
  const gi = path.join(g, 'game', 'citadel', 'gameinfo.gi');
  const original = '"GameInfo"\r\n{\r\n\tFileSystem\r\n\t{\r\n\t\tSearchPaths\r\n\t\t{\r\n\t\t\tGame\t\t\t\tcitadel\r\n\t\t\tGame\t\t\t\tcore\r\n\t\t}\r\n\t}\r\n}\r\n';
  fs.writeFileSync(gi, original);
  const rec = patchGameinfo(g);
  const patched = fs.readFileSync(gi, 'utf8');
  assert(/Game\s+citadel\/addons/.test(patched) && /\r\n/.test(patched));
  assert.strictEqual(patchGameinfo(g), null, 'second install does not patch twice');
  fs.writeFileSync(gi, patched.replace(rec.inserted, rec.original)); // what --uninstall does
  assert.strictEqual(fs.readFileSync(gi, 'utf8'), original);
});

test('gameinfo already edited by hand (only "Game citadel/addons"): left untouched, install continues', () => {
  const g = fs.mkdtempSync(path.join(os.tmpdir(), 'asmgame-'));
  fs.mkdirSync(path.join(g, 'game', 'citadel'), { recursive: true });
  const gi = path.join(g, 'game', 'citadel', 'gameinfo.gi');
  const manual = 'SearchPaths\r\n{\r\n\tGame\tcitadel/addons\r\n\tGame\tcitadel\r\n\tGame\tcore\r\n}\r\n';
  fs.writeFileSync(gi, manual);
  assert.strictEqual(patchGameinfo(g), null);
  assert.strictEqual(fs.readFileSync(gi, 'utf8'), manual);
});

test('unfamiliar gameinfo: clear message, file not changed', () => {
  const g = fs.mkdtempSync(path.join(os.tmpdir(), 'asmgame-'));
  fs.mkdirSync(path.join(g, 'game', 'citadel'), { recursive: true });
  const gi = path.join(g, 'game', 'citadel', 'gameinfo.gi');
  const odd = 'SearchPaths\n{\n\tGame\tcitadel\n\tGame_LowViolence\tcitadel_lv\n\tGame\tcore\n}\n';
  fs.writeFileSync(gi, odd);
  assert.throws(() => patchGameinfo(g), /Add the line  Game citadel\/addons/);
  assert.strictEqual(fs.readFileSync(gi, 'utf8'), odd);
});

test('a VPK left by a half-finished install is recognised as ours; other mods are not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asmvpk-'));
  writeVpk(path.join(dir, 'ours_dir.vpk'), [{ path: 'panorama/scripts/remember_active_item_slot.vts_c', data: Buffer.from('x') }]);
  writeVpk(path.join(dir, 'other_dir.vpk'), [{ path: 'models/heroes/skin.vmdl_c', data: Buffer.from('x') }]);
  assert(isOurs(path.join(dir, 'ours_dir.vpk')));
  assert(!isOurs(path.join(dir, 'other_dir.vpk')));
  writeVpk(path.join(dir, 'old_dir.vpk'), [{ path: 'panorama/scripts/active_item_slot_memory.vts_c', data: Buffer.from('x') }]);
  assert(isOurs(path.join(dir, 'old_dir.vpk')), 'pre-release builds count as ours');
});

test('strip hides fast: within 0.2 s of leaving, and at once on a passive item', () => {
  const w = makeWorld();
  w.start(); w.openShop(); w.run(1.2);
  w.hover('Dispel Magic'); w.run(0.1);
  assert(w.stripVisible());
  w.unhoverAll(); w.run(0.2);
  assert(!w.stripVisible(), 'gone within 0.2 s of leaving');
  w.hover('Dispel Magic'); w.run(0.1);
  assert(w.stripVisible());
  // passive item card (not in the active item list)
  const passive = new (w.shopIcons['Dispel Magic'].constructor)('', w.shopIcons['Dispel Magic'].parent, 'CitadelShopMod');
  passive.add(new (passive.constructor)('ModIconImage', null, 'Image')).src = 's2r://panorama/images/items/weapon/headshot_booster_psd.vtex';
  w.run(1); // card list refresh
  w.hover('Dispel Magic'); w.run(0.1);
  w.unhoverAll(); for (let p = passive; p; p = p.parent) p.hoverMark = true; w.run(0.05);
  assert(!w.stripVisible(), 'hidden at once on a passive item');
});

test('crossing from the item onto the strip keeps it (short grace)', () => {
  const w = makeWorld();
  w.start(); w.openShop(); w.run(1.2);
  w.hover('Dispel Magic'); w.run(0.1);
  w.unhoverAll(); w.run(0.06);            // mouse between item and strip for a moment
  w.strip().hoverMark = true; w.run(1);
  assert(w.stripVisible());
});

test('the game ignoring the swap command is harmless: two tries, then it stops asking', () => {
  const w = makeWorld({ accept: false });
  w.start(); w.openShop(); w.run(1.2);
  w.hover('Dispel Magic'); w.run(0.3); w.clickStrip('X');
  w.buy('Dispel Magic', 0); w.run(8);
  assert(w.cmds.length <= 2, String(w.cmds.length));
});

test('other installed mods: skins are ignored, HUD mods are listed, a real clash is called out', () => {
  const g = fs.mkdtempSync(path.join(os.tmpdir(), 'asmgame-'));
  const add = path.join(g, 'game', 'citadel', 'addons');
  fs.mkdirSync(add, { recursive: true });
  const f = (p) => ({ path: p, data: Buffer.from('x') });
  writeVpk(path.join(add, 'pak01_dir.vpk'), [f('models/heroes_staging/yamato/yamato.vmdl_c'), f('panorama/images/hud/abilities/yamato/power_slash_psd.vtex_c')]); // skin
  writeVpk(path.join(add, 'pak03_dir.vpk'), [f('panorama/layout/hud.vxml_c'), f('panorama/scripts/core/ql_app.vjs_c')]);                                       // QOL-Lock-like
  writeVpk(path.join(add, 'pak05_dir.vpk'), [f('panorama/layout/citadel_hud_active_mods.vxml_c')]);                                                                // same layout
  const r = otherMods(g, path.join(add, 'pak88_dir.vpk'));
  assert.deepStrictEqual(r.clash, ['pak05_dir.vpk']);
  assert.deepStrictEqual(r.touches, ['pak03_dir.vpk (main HUD)']);
});

// Saved slots, ready before the game starts: { 'Dispel Magic': 'Z', ... } with keys Z X C V.
function withSaved(map, extra = {}) {
  const p = {};
  for (const [name, key] of Object.entries(map)) p[idOf(name)] = 'ZXCV'.indexOf(key);
  return { remember_active_item_slot: JSON.stringify({ v: 1, p, ...extra }) };
}

test('Keep first (default): the item already on its key stays; the later one waits in its landing slot', () => {
  const w = makeWorld({ disk: withSaved({ 'Dispel Magic': 'Z', 'Refresher': 'Z' }) });
  w.start();
  w.buy('Dispel Magic', 1); w.run(1.5);
  assert.deepStrictEqual(w.slots, ['Dispel Magic', '', '', '']);
  w.buy('Refresher', 1); w.run(1.5);
  assert.deepStrictEqual(w.slots, ['Dispel Magic', 'Refresher', '', '']);
  assert(w.top.FindChildTraverse('RAISToast').text.includes('Z is kept by Dispel Magic'));
});

test('Keep first: an item squatting on a key makes way for the item saved to it (Refresher / Colossus)', () => {
  const w = makeWorld({ disk: withSaved({ 'Dispel Magic': 'Z', 'Refresher': 'Z', 'Colossus': 'X' }) });
  w.start();
  w.buy('Dispel Magic', 0); w.run(1);
  w.buy('Refresher', 1); w.run(1);           // lands on X, Z is kept
  w.buy('Colossus', 2); w.run(1.5);          // X is Colossus's key: Refresher moves to the free slot
  assert.deepStrictEqual(w.slots, ['Dispel Magic', 'Colossus', 'Refresher', '']);
});

test('Replace: the newest item takes the key; the old one goes to the newcomer\'s slot', () => {
  const w = makeWorld({ disk: withSaved({ 'Dispel Magic': 'Z', 'Refresher': 'Z' }, { c: 'replace' }) });
  w.start();
  w.buy('Dispel Magic', 0); w.run(1);
  w.buy('Refresher', 1); w.run(1.5);
  assert.deepStrictEqual(w.slots, ['Refresher', 'Dispel Magic', '', '']);
});

test('a dragged item with no saved key makes way for the item saved to that key', () => {
  const w = makeWorld({ disk: withSaved({ 'Warp Stone': 'X' }) });
  w.start();
  w.buy('Healing Rite', 1); w.run(1);        // no saved key, sits on X
  w.buy('Warp Stone', 0); w.run(1.5);
  assert.deepStrictEqual(w.slots, ['Healing Rite', 'Warp Stone', '', '']);
});

test('selling the item on a key lets a waiting item saved to that key move in', () => {
  const w = makeWorld({ disk: withSaved({ 'Dispel Magic': 'Z', 'Refresher': 'Z' }) });
  w.start();
  w.buy('Dispel Magic', 0); w.run(1);
  w.buy('Refresher', 2); w.run(1);
  assert.deepStrictEqual(w.slots, ['Dispel Magic', '', 'Refresher', '']);
  w.setSlot(0, ''); w.run(1.5);              // sell Dispel Magic
  assert.deepStrictEqual(w.slots, ['Refresher', '', '', '']);
});

test('two purchases in the same instant are both handled', () => {
  const w = makeWorld({ disk: withSaved({ 'Dispel Magic': 'V', 'Warp Stone': 'C' }) });
  w.start();
  w.setSlot(0, 'Dispel Magic'); w.setSlot(1, 'Warp Stone'); w.run(3);
  assert.deepStrictEqual(w.slots, ['', '', 'Warp Stone', 'Dispel Magic']);
});

test('Conflicts setting is saved and its button switches', () => {
  const disk = {};
  const w = makeWorld({ disk });
  w.start(); w.openShop(); w.run(1.2);
  const b = w.list().all().find((p) => p.kids[0] && /Conflicts: Keep first/.test(p.kids[0].text));
  b.events.onactivate(); w.run(0.5);
  assert.strictEqual(b.kids[0].text, 'Conflicts: Replace');
  assert.strictEqual(JSON.parse(disk.remember_active_item_slot).c, 'replace');
});

test('Notices: Hidden stops every notice, and is saved', () => {
  const disk = {};
  const w = makeWorld({ disk });
  w.start(); w.openShop(); w.run(1.2);
  const b = w.list().all().find((p) => p.kids[0] && /Notices: Enabled/.test(p.kids[0].text));
  b.events.onactivate(); w.run(0.5);
  assert.strictEqual(b.kids[0].text, 'Notices: Hidden');
  assert.strictEqual(JSON.parse(disk.remember_active_item_slot).n, 0);
  w.hover('Dispel Magic'); w.run(0.3); w.clickStrip('X');
  w.buy('Dispel Magic', 0); w.run(2);
  assert.strictEqual(w.slots[1], 'Dispel Magic', 'still moves');
  assert(!w.top.FindChildTraverse('RAISToast'), 'no notice was ever created');
});

test('button explanations show inside the panel on hover, in a fixed space (nothing moves)', () => {
  const w = makeWorld();
  w.start(); w.openShop(); w.run(1.2);
  const b = w.list().all().find((p) => p.kids[0] && /Conflicts:/.test(p.kids[0].text));
  const tipLabel = w.list().all().find((p) => p.text === 'Hover a setting for details.');
  const before = JSON.stringify(tipLabel.style);
  b.events.onmouseover();
  assert(/Keep first/.test(tipLabel.text));
  assert.strictEqual(JSON.stringify(tipLabel.style), before, 'layout untouched while hovering');
  b.events.onmouseout();
  assert.strictEqual(tipLabel.text, 'Hover a setting for details.');
  assert.strictEqual(tipLabel.style.height, '72px');
});

test('first shop visit ever: SLOTS opens by itself with the close button pulsing; never again after', () => {
  const disk = {};
  const w = makeWorld({ disk });
  w.start(); w.openShop(); w.run(0.5);
  assert.strictEqual(w.list().style.visibility, 'visible', 'opened by itself');
  const close = w.list().all().find((p) => p.kids[0] && p.kids[0].text === '✕');
  const colors = new Set();
  for (let i = 0; i < 6; i++) { w.run(0.45); colors.add(close.style.backgroundColor); }
  assert(colors.size === 2, 'pulses');
  close.events.onactivate(); w.run(1);
  assert.strictEqual(w.list().style.visibility, 'collapse');
  assert.strictEqual(close.style.backgroundColor, '#2a2520', 'pulse stops when closed');
  assert.strictEqual(JSON.parse(disk.remember_active_item_slot).i, 1);
  w.openShop(false); w.run(0.5); w.openShop(); w.run(0.5);
  assert.strictEqual(w.list().style.visibility, 'collapse', 'not again this session');
  const w2 = makeWorld({ disk }); w2.start(); w2.openShop(); w2.run(0.5);
  assert.strictEqual(w2.list().style.visibility, 'collapse', 'not again next game');
});

test('without a save page the intro is skipped (it would otherwise repeat every match)', () => {
  const w = makeWorld({ storeUrl: '' });
  w.start(); w.openShop(); w.run(0.5);
  assert.strictEqual(w.list().style.visibility, 'collapse');
});

test('key buttons use the game\'s own key glyphs (actions Item1-Item4) when they render', () => {
  const w = makeWorld({ nativeGlyphs: true });
  w.start(); w.openShop(); w.run(1.5);
  w.hover('Dispel Magic'); w.run(0.2);
  const btns = w.strip().kids;
  const glyphs = btns.map((b) => b.kids.find((k) => k.paneltype === 'CitadelBinding'));
  assert.deepStrictEqual(glyphs.map((g) => g.props.action), ['Item1', 'Item2', 'Item3', 'Item4']);
  assert(btns.every((b) => b.kids[0].style.visibility === 'collapse'), 'text labels hidden');
  const row = w.rowButtons('Dispel Magic');
  assert(row.every((b) => b.kids.some((k) => k.paneltype === 'CitadelBinding')));
  assert(w.logs.some((l) => /key glyphs: action Item1-4/.test(l)));
  w.clickStrip('Z');
});

test('if glyphs don\'t render, buttons keep text; a mouse bind whose image can\'t be read shows M, not wrong text', () => {
  const w = makeWorld({ keys: ['Z', 'X', 'C', { mouseUnreadable: true }] });
  w.start(); w.openShop(); w.run(1.5);
  w.hover('Dispel Magic'); w.run(0.2);
  assert.deepStrictEqual(w.strip().kids.map((b) => b.kids[0].text), ['Z', 'X', 'C', 'M']);
  assert(w.strip().kids.every((b) => !b.kids.some((k) => k.paneltype === 'CitadelBinding')), 'failed glyphs removed');
  w.run(2);
  assert(w.logs.some((l) => /key glyphs unavailable/.test(l)));
});

test('the hidden save panel never keeps keyboard focus (it would swallow Esc and lock the shop)', () => {
  const w = makeWorld();
  w.start(); w.openShop(); w.run(1.2);
  const store = w.top.FindChildTraverse('RAISStore');
  assert.strictEqual(store.acceptsFocus, false, 'refuses focus');
  assert.strictEqual(store.attrs.acceptsfocus, 'false');
  const escBinds = w.binds.filter((b) => b.scope === store && b.code === 'key_escape');
  assert.strictEqual(escBinds.length, 1, 'Esc on the panel hands focus back');
  const before = w.focusDrops.length;
  w.hover('Dispel Magic'); w.run(0.3); w.clickStrip('X'); w.run(2);  // a save reloads the page
  assert(w.focusDrops.length - before >= 3, 'focus released after the save');
  assert(w.focusDrops.every((p) => p === store));
  escBinds[0].fn();
  assert.strictEqual(w.focusDrops[w.focusDrops.length - 1], store);
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + String(e.stack || e).split('\n').slice(0, 4).join('\n     ')); }
}
console.log(failed ? `${failed} failed` : `all ${tests.length} passed`);
process.exit(failed ? 1 : 0);
