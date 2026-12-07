// Remember Active Item Slot
// Puts each active item on the key you chose for it, every match.
//
// Loaded by the active item bar's layout (citadel_hud_active_mods.xml). The game uses that layout for
// a few bars; only the one with id "ActiveAbilitiesMenu" holds the four active item slots.
//
// RAIS_DATA is prepended by tools/build.js:
//   { version, items: [{ id, name, cat, tier, icon }], icons: { iconPath: id }, storeUrl }
/* global RAIS_DATA, $ */
(function () {
  "use strict";

  var TAG = "[RAIS] ";
  var SLOT_BASE = 4;          // swapactiveability takes ability slot numbers: active items are 4-7
  var STRIP_GRACE = 0.15;     // seconds the hover strip stays after the mouse leaves an item
  var STORE_TIMEOUT = 15;

  var D = RAIS_DATA;
  var ITEM = {}, BY_NAME = {};
  D.items.forEach(function (it) { ITEM[it.id] = it; BY_NAME[it.name.toLowerCase()] = it.id; });

  var root = $.GetContextPanel();
  var S = {
    started: false,
    prefs: {},                          // item id -> slot 0-3
    strip: 1,                           // hover strip on/off
    conflict: "keep",
    notices: 1,                         // on-screen notices on/off
    intro: 0,                           // 1 once SLOTS has opened itself the first time                   // key held by the item saved to it: "keep" it, or "replace" with the newer one
    keys: ["Z", "X", "C", "V"],         // replaced by the player's binds, read from the HUD
    prev: null, pending: null, attempts: {}, queue: [],
    store: { panel: null, state: "off", why: "", seq: 0, inflight: null, dirty: false, seen: {}, session: String(Date.now()) },
    ui: { shown: false, open: false, confirmClear: -99, rows: {} },
    quick: { panel: null, btns: [], item: null, card: null, seenAt: -99, cards: [], cardsAt: -99, shown: false },
    toast: null, toastTimer: null
  };

  // ---------- helpers ----------
  function log(m) { $.Msg(TAG + m); }
  function now() { return Date.now() / 1000; }
  function valid(p) { try { return !!p && (typeof p.IsValid !== "function" || p.IsValid()); } catch (e) { return false; } }
  function kids(p) {
    if (!valid(p)) return [];
    try { var c = p.Children(); if (c && c.length !== undefined) return Array.prototype.slice.call(c); } catch (e) {}
    try { var out = [], n = p.GetChildCount(); for (var i = 0; i < n; i++) out.push(p.GetChild(i)); return out; } catch (e2) { return []; }
  }
  function find(p, id) { try { return valid(p) ? p.FindChildTraverse(id) : null; } catch (e) { return null; } }
  function has(p, c) { try { return valid(p) && p.BHasClass(c); } catch (e) { return false; } }
  function upHas(p, c) { try { return valid(p) && (p.BHasClass(c) || p.BAscendantHasClass(c)); } catch (e) { return false; } }
  function hovered(p) { try { return valid(p) && p.BHasHoverStyle(); } catch (e) { return false; } }
  function create(type, parent, id) { try { return $.CreatePanel(type, parent, id || ""); } catch (e) { return null; } }
  function css(p, o) { if (p) for (var k in o) { try { p.style[k] = o[k]; } catch (e) {} } return p; }
  function on(p, ev, fn) { try { p.SetPanelEvent(ev, fn); } catch (e) {} }
  function keyName(slot) { return S.keys[slot]; }
  // Short form for the small key buttons: SHIFT+K -> S+K, MOUSE4 -> M4, SPACE -> SPC.
  var SHORT = { SHIFT: "S", CTRL: "C", CONTROL: "C", ALT: "A", SPACE: "SPC", MOUSE: "M", ENTER: "ENT", TAB: "TAB", CAPSLOCK: "CAPS", BACKSPACE: "BKSP" };
  function keyShort(slot) {
    var k = String(S.keys[slot] || "");
    var parts = k.split("+").map(function (p) {
      var m = /^MOUSE ?(\d)$/.exec(p);
      return m ? "M" + m[1] : SHORT[p] || p;
    });
    var t = parts.join("+");
    return t.length > 4 ? t.slice(0, 4) : t;
  }
  function itemName(id) { return ITEM[id] ? ITEM[id].name : id; }

  // "s2r://panorama/images/items/vitality/debuff_remover_psd.vtex" -> "items/vitality/debuff_remover"
  function iconKey(src) {
    var s = String(src || "").toLowerCase().replace(/\\/g, "/");
    var i = s.indexOf("images}/");
    if (i >= 0) s = s.slice(i + 8);
    else { i = s.indexOf("images/"); if (i < 0) return ""; s = s.slice(i + 7); }
    return s.replace(/["')\s].*$/, "").replace(/\.(vtex_c|vtex|psd|png|svg|vsvg_c|vsvg)$/, "").replace(/_(psd|png|svg)$/, "");
  }
  function imageSrc(img) {
    var s = "";
    try { s = img.src || ""; } catch (e) {}
    if (!s) { try { s = img.GetImage() || ""; } catch (e2) {} }
    if (!s) { try { s = img.GetAttributeString("src", "") || ""; } catch (e3) {} }
    if (!s) { try { s = img.style.backgroundImage || ""; } catch (e4) {} }
    if (!s) { try { s = img.style["background-image"] || ""; } catch (e5) {} }
    if (!s) { try { s = img.GetAttributeString("background-image", "") || ""; } catch (e6) {} }
    return String(s || "");
  }
  // Active item shown inside a panel: an icon we know, or else its name label.
  function itemIn(p, depth) {
    if (!valid(p) || depth > 7) return null;
    var t = ""; try { t = p.paneltype; } catch (e) {}
    if (t === "Image") { var k = iconKey(imageSrc(p)); if (D.icons[k]) return D.icons[k]; }
    if (t === "Label") { var x = ""; try { x = String(p.text || "").trim().toLowerCase(); } catch (e2) {} if (BY_NAME[x]) return BY_NAME[x]; }
    var c = kids(p);
    for (var i = 0; i < c.length; i++) { var r = itemIn(c[i], depth + 1); if (r) return r; }
    return null;
  }

  var topCache = null, shopCache = { p: null, at: -99 };
  function topRoot() {
    if (valid(topCache)) return topCache;
    var t = root;
    try { while (t.GetParent()) t = t.GetParent(); } catch (e) {}
    return (topCache = t);
  }
  function shop() {
    if (valid(shopCache.p) || now() - shopCache.at < 2) return shopCache.p;
    shopCache.at = now();
    return (shopCache.p = find(topRoot(), "CitadelHudHeroShop"));
  }
  function shopOpen() { return upHas(root, "gShopOpen") || has(topRoot(), "gShopOpen"); }

  // ---------- the active item bar ----------
  function barButtons() { return kids(find(root, "abilitiesContainer")); }

  // [id x4]: item id or "" for an empty slot; null if the bar can't be read right now.
  function readSlots() {
    var btns = barButtons();
    if (btns.length < 4) return null;
    var out = [];
    for (var i = 0; i < 4; i++) {
      var img = find(btns[i], "ability_image");
      var id = img ? D.icons[iconKey(imageSrc(img))] : null;
      out.push(id || itemIn(btns[i], 0) || "");
    }
    return out;
  }

  // Key shown on a slot's key hint: #MainBind > #MainGlyph holds a Label#KeyboardLetter, or an image
  // for keys drawn as glyphs (mouse buttons, Space...). #ModifierGlyph holds Shift/Ctrl/Alt if any.
  function glyphText(g) {
    if (!valid(g)) return "";
    var letter = find(g, "KeyboardLetter"), t = "";
    try { t = letter ? String(letter.text || "").trim() : ""; } catch (e) {}
    if (t) return t.toUpperCase();
    var img = find(g, "KeyboardButtonImage") || find(g, "MouseButtonImage");
    var name = (img ? imageSrc(img) : "").replace(/\\/g, "/").split("/").pop()
      .replace(/["')].*$/, "").replace(/\.(vsvg|vtex|svg|png|psd)(_c)?$/i, "").replace(/_(psd|png|svg)$/i, "")
      .replace(/^(icon_|glyph_|key_|keyboard_|kb_)/i, "");
    if (!name) return find(g, "MouseButtonImage") ? "MOUSE" : "";
    var m = /mouse_?(\d)/i.exec(name);
    if (m) return "MOUSE" + m[1];
    if (/wheel_?up/i.test(name)) return "MWUP";
    if (/wheel_?down/i.test(name)) return "MWDN";
    return name.replace(/_/g, " ").toUpperCase().slice(0, 6);
  }
  function keyLabel(btn) {
    var hint = find(btn, "ability_binding_component");
    var main = find(hint, "MainBind");
    var t = glyphText(find(main, "MainGlyph") || main);
    if (t) {
      var mod = glyphText(find(main, "ModifierGlyph"));
      return mod && mod !== t ? mod + "+" + t : t;
    }
    var found = ""; // layout changed in an update: first text in the hint
    (function walk(p, depth) {
      if (found || !valid(p) || depth > 10) return;
      var x = ""; try { x = p.paneltype === "Label" ? String(p.text || "").trim() : ""; } catch (e) {}
      if (x && x !== "/" && x !== "+") { found = x.toUpperCase(); return; }
      kids(p).forEach(function (c) { walk(c, depth + 1); });
    })(hint, 0);
    return found;
  }
  function readKeys() {
    var btns = barButtons();
    if (btns.length < 4) return;
    var changed = false;
    for (var i = 0; i < 4; i++) {
      var t = keyLabel(btns[i]);
      if (t && t.length <= 12 && t !== S.keys[i]) { S.keys[i] = t; changed = true; }
    }
    if (changed) { refreshList(); paintStrip(); }
  }

  function slotOf(slots, id) { for (var i = 0; i < 4; i++) if (slots[i] === id) return i; return -1; }

  // ---------- moving items ----------
  // Same command the game sends when you drag an item to another slot.
  function requestMove(item, from, to, say) {
    if (S.pending || from < 0 || from === to || (S.attempts[item] || 0) >= 2) return;
    S.attempts[item] = (S.attempts[item] || 0) + 1;
    S.pending = { item: item, to: to, at: now(), say: say };
    try { $.DispatchEvent("CitadelConCommand", "swapactiveability " + (from + SLOT_BASE) + " " + (to + SLOT_BASE)); } catch (e) { log("command failed: " + e); }
  }
  // A saved key belongs to the item saved to it. Purchases and sales are queued and handled one at a
  // time, each against the bar as it is at that moment.
  function moveTick(slots) {
    var p = S.pending;
    if (p) {
      var at = slotOf(slots, p.item);
      if (at === p.to) { S.pending = null; if (p.say) toast(itemName(p.item) + "  \u2192  " + keyName(p.to)); }
      else if (at < 0 || now() - p.at > 2) S.pending = null;
    }
    var prev = S.prev;
    S.prev = slots;
    if (!prev) return; // first read after the HUD loads: leave things as they are
    for (var i = 0; i < 4; i++) {
      if (slots[i] && slotOf(prev, slots[i]) < 0) S.queue.push({ bought: slots[i] });
      if (prev[i] && slotOf(slots, prev[i]) < 0) { S.queue.push({ freed: i }); delete S.attempts[prev[i]]; }
    }
    while (!S.pending && S.queue.length) handle(S.queue.shift(), slots);
  }
  function owns(id, slot) { return !!id && S.prefs[id] === slot; }
  function handle(ev, slots) {
    if (ev.bought) {
      var id = ev.bought, from = slotOf(slots, id), to = S.prefs[id];
      if (from < 0 || !S.prefs.hasOwnProperty(id) || to === from) return;
      var holder = slots[to];
      if (owns(holder, to) && S.conflict === "keep") { toast(itemName(id) + ": " + keyName(to) + " is kept by " + itemName(holder)); return; }
      requestMove(id, from, to, true);
    } else {
      // A key was freed (item sold): an item saved to it that's waiting elsewhere moves in.
      var slot = ev.freed;
      if (slots[slot]) return;
      for (var k = 0; k < 4; k++) if (k !== slot && owns(slots[k], slot)) { requestMove(slots[k], k, slot, true); return; }
    }
  }

  // ---------- saved keys ----------
  // Same key again clears it; another key replaces it. Moves the item now if you already own it.
  function togglePref(id, slot) {
    if (!ITEM[id]) return;
    if (S.store.state === "loading") { toast("Loading your saved slots\u2026"); return; }
    if (S.prefs[id] === slot) {
      delete S.prefs[id];
      toast(itemName(id) + ": " + keyName(slot) + " cleared");
    } else {
      S.prefs[id] = slot;
      toast(itemName(id) + "  \u2192  " + keyName(slot));
      var slots = readSlots(), at = slots ? slotOf(slots, id) : -1;
      if (at >= 0 && at !== slot) { delete S.attempts[id]; requestMove(id, at, slot); }
    }
    save(); refreshList(); paintStrip();
  }
  function clearAll() { S.prefs = {}; storeSend("clear", null); refreshList(); paintStrip(); toast("All saved slots cleared"); }

  // ---------- storage ----------
  // UI scripts can't write files, so preferences live in the localStorage of a small HTTPS page
  // (docs/index.html) in a hidden browser panel: requests go in through the URL hash, replies come
  // back through the page title.
  function snapshot() { return { v: 1, p: S.prefs, g: S.strip, c: S.conflict, n: S.notices, i: S.intro }; }
  function apply(d) {
    var p = d && typeof d.p === "object" && d.p ? d.p : {};
    S.prefs = {};
    Object.keys(p).forEach(function (id) { var s = +p[id]; if (ITEM[id] && s >= 0 && s <= 3) S.prefs[id] = s; });
    if (d && (d.g === 0 || d.g === 1)) S.strip = d.g;
    if (d && (d.c === "keep" || d.c === "replace")) S.conflict = d.c;
    if (d && (d.n === 0 || d.n === 1)) S.notices = d.n;
    if (d && d.i === 1) S.intro = 1;
  }
  function storeStart() {
    if (!D.storeUrl) { S.store.why = "no save page configured"; return; }
    var p = create("CitadelHTMLPanel", topRoot(), "RAISStore");
    if (!p) { storeFail("browser panel unavailable"); return; }
    S.store.panel = p;
    css(p, { width: "2px", height: "2px", opacity: "0.01" });
    try { p.SetAttributeString("hittest", "false"); } catch (e) {}
    // A CitadelHTMLPanel with keyboard focus swallows Esc and Enter, which can leave the player stuck in
    // the shop. Never accept focus, release it after every page load, and if it somehow has focus
    // anyway, let Esc / Enter hand it straight back.
    try { p.SetAcceptsFocus(false); } catch (e2) {}
    try { p.SetAttributeString("acceptsfocus", "false"); } catch (e3) {}
    ["key_escape", "key_enter", "key_pad_enter"].forEach(function (k) { try { $.RegisterKeyBind(p, k, releaseFocus); } catch (e4) {} });
    $.RegisterEventHandler("HTMLTitle", p, function (a, b) { releaseFocus(); storeReply(typeof b === "string" ? b : a); });
    S.store.state = "loading";
    storeSend("get", null);
  }
  function storeSend(op, data) {
    var st = S.store;
    if (!st.panel || st.state === "fail") return;
    if (st.inflight) { if (op !== "get") st.dirty = op; return; }
    st.inflight = { n: ++st.seq, op: op, at: now() };
    try { st.panel.SetURL(D.storeUrl + "#" + encodeURIComponent(JSON.stringify({ s: st.session, n: st.seq, op: op, d: data }))); }
    catch (e) { storeFail("SetURL failed"); }
    releaseFocus();
    $.Schedule(0.3, releaseFocus); // page loads are asynchronous: release again once it has run
    $.Schedule(1.5, releaseFocus);
  }
  function releaseFocus() {
    var p = S.store.panel;
    if (!valid(p)) return;
    try { $.DispatchEvent("DropInputFocus", p); } catch (e) {}
  }
  function storeFail(why) {
    if (S.store.state === "fail") return;
    S.store.state = "fail"; S.store.why = why; S.store.inflight = null;
    log("saving unavailable (" + why + "); slots are kept for this session only");
    setStatus();
  }
  // Title: "RAIS|<seq>|<1 ok / 0 error>|<json>". The game fires HTMLTitle twice per change.
  function storeReply(title) {
    var t = String(title || "");
    if (t.indexOf("RAIS|") !== 0) return;
    var parts = t.split("|"), n = parseInt(parts[1], 10), fl = S.store.inflight;
    if (S.store.seen[n] || !fl || fl.n !== n) return;
    S.store.seen[n] = true;
    S.store.inflight = null;
    if (parts[2] !== "1") { storeFail("save page error"); return; }
    if (fl.op === "get") {
      try { apply(JSON.parse(parts.slice(3).join("|") || "{}")); } catch (e) { apply({}); }
      log("loaded " + Object.keys(S.prefs).length + " saved slot(s)");
    }
    S.store.state = "ok";
    if (S.store.dirty) { var op = S.store.dirty; S.store.dirty = false; storeSend(op, op === "clear" ? null : snapshot()); }
    setStatus(); refreshList();
  }
  function save() { if (S.store.state === "loading") S.store.dirty = "set"; else storeSend("set", snapshot()); setStatus(); }
  function storeTick() { var fl = S.store.inflight; if (fl && now() - fl.at > STORE_TIMEOUT) storeFail("no answer from the save page"); }

  // ---------- UI ----------
  var COLORS = { bg: "#14110ef2", line: "#ffffff1f", text: "#e8dcc8", dim: "#9a8f7e", gold: "#e3b35a", btn: "#2a2520", on: "#6b4f1d" };
  function label(parent, text, style) { var l = create("Label", parent); if (l) { l.text = text; css(l, style || {}); } return l; }
  function button(parent, text, fn, style) {
    var b = create("Panel", parent);
    css(b, { backgroundColor: COLORS.btn, borderRadius: "3px", padding: "3px 8px", margin: "2px" });
    css(b, style || {});
    label(b, text, { color: COLORS.text, fontSize: "14px", horizontalAlign: "center" });
    on(b, "onactivate", fn);
    return b;
  }
  var FOOT_BTN = { width: "194px" };      // fixed width: changing labels never reflow the buttons
  var TIP_IDLE = "Hover a setting for details.";
  function tip(p, text) {
    on(p, "onmouseover", function () { S.ui.tip.text = text; });
    on(p, "onmouseout", function () { S.ui.tip.text = TIP_IDLE; });
  }
  function setText(b, t) { var l = kids(b)[0]; if (l) l.text = t; }

  // Key buttons show the game's own key glyph when possible: a CitadelBinding for a slot's input action
  // draws whatever that slot is bound to (letters, mouse buttons, modifiers) and follows rebinds. The
  // action name isn't documented, so a few candidates are probed on visible (transparent) panels
  // after start; the first that builds a glyph is used. Otherwise buttons keep short text labels.
  var GLYPH_ACTIONS = ["Item", "ActiveItem", "UseItem", "ItemSlot", "Item_"];
  var glyph = { action: null, done: false, probes: [] };
  var keyButtons = [];
  function keyButton(parent, slot, fn, style) {
    var b = button(parent, keyShort(slot), fn, style);
    keyButtons.push({ b: b, slot: slot });
    if (glyph.action) addGlyph(b, slot);
    return b;
  }
  function makeBinding(parent, action) {
    var g = null;
    try { g = $.CreatePanel("CitadelBinding", parent, "", { action: action, show_single_bind: "true", compact: "true" }); } catch (e) {}
    if (g) { try { g.SetAttributeString("hittest", "false"); } catch (e2) {} }
    return g;
  }
  function addGlyph(b, slot) {
    var g = makeBinding(b, glyph.action + (slot + 1));
    if (!g) return;
    css(g, { horizontalAlign: "center", verticalAlign: "center" });
    css(kids(b)[0], { visibility: "collapse" });
  }
  function glyphBuilt(g) {
    var m = find(g, "MainGlyph");
    if (valid(m) && kids(m).length > 0) return true;
    var l = find(g, "KeyboardLetter"); var t = ""; try { t = l ? String(l.text || "") : ""; } catch (e) {}
    return !!t;
  }
  function startGlyphProbe() {
    var box = create("Panel", topRoot(), "RAISGlyphProbe");
    css(box, { opacity: "0.01", flowChildren: "right", horizontalAlign: "left", verticalAlign: "top" });
    try { box.SetAttributeString("hittest", "false"); } catch (e) {}
    GLYPH_ACTIONS.forEach(function (a) { var g = makeBinding(box, a + "1"); if (g) glyph.probes.push({ action: a, g: g }); });
    $.Schedule(1.5, function () { checkGlyphProbe(false); });
    $.Schedule(4, function () { checkGlyphProbe(true); });
    glyph.box = box;
  }
  function checkGlyphProbe(final) {
    if (glyph.done) return;
    for (var i = 0; i < glyph.probes.length; i++) {
      if (glyphBuilt(glyph.probes[i].g)) { glyph.action = glyph.probes[i].action; break; }
    }
    if (!glyph.action && !final) return;
    glyph.done = true;
    try { glyph.box.DeleteAsync(0); } catch (e) {}
    if (glyph.action) { keyButtons.forEach(function (x) { addGlyph(x.b, x.slot); }); log("key glyphs: action " + glyph.action + "1-4"); }
    else log("key glyphs unavailable; showing key names as text");
  }

  function buildUi() {
    var top = topRoot();
    // Load the item icons up front so the list opens without a delay.
    var pre = create("Panel", top, "RAISPreload");
    css(pre, { width: "1px", height: "1px", opacity: "0.01", overflow: "clip", flowChildren: "right" });
    try { pre.SetAttributeString("hittest", "false"); } catch (e) {}
    D.items.forEach(function (it) { var im = create("Image", pre); if (im) { try { im.SetImage(iconPath(it)); } catch (e2) {} css(im, { width: "1px", height: "1px" }); } });

    S.ui.button = button(top, "SLOTS", function () { S.ui.open = !S.ui.open; showUi(); },
      { horizontalAlign: "right", verticalAlign: "top", marginTop: "86px", marginRight: "24px", zIndex: "50", padding: "6px 12px", visibility: "collapse" });
    var list = S.ui.list = create("Panel", top, "RAISList");
    css(list, { width: "420px", height: "640px", horizontalAlign: "right", verticalAlign: "top", marginTop: "124px", marginRight: "24px",
      backgroundColor: COLORS.bg, border: "1px solid " + COLORS.line, borderRadius: "6px", flowChildren: "down", padding: "10px", zIndex: "50", visibility: "collapse" });
    var head = create("Panel", list); css(head, { width: "100%", flowChildren: "right" });
    label(head, "Remember Active Item Slot (RAIS)", { color: COLORS.gold, fontSize: "17px", fontWeight: "bold", width: "fill-parent-flow(1)" });
    S.ui.close = button(head, "\u2715", function () { S.ui.open = false; showUi(); });
    label(list, "Hover an active item in the shop and click a key in the strip under it, or use the buttons here. Click the same key again to clear it.",
      { color: COLORS.dim, fontSize: "13px", margin: "4px 0px 6px 0px", width: "100%" });
    S.ui.status = label(list, "", { color: COLORS.dim, fontSize: "13px", marginBottom: "6px", width: "100%" });
    var scroll = create("Panel", list); css(scroll, { width: "100%", height: "fill-parent-flow(1)", flowChildren: "down", overflow: "squish scroll" });
    ["Weapon", "Vitality", "Spirit"].forEach(function (cat) {
      label(scroll, cat.toUpperCase(), { color: COLORS.gold, fontSize: "13px", margin: "8px 0px 2px 0px" });
      D.items.filter(function (i) { return i.cat === cat; }).forEach(function (it) {
        var row = create("Panel", scroll); css(row, { width: "100%", flowChildren: "right", padding: "2px 0px" });
        var img = create("Image", row); if (img) { try { img.SetImage(iconPath(it)); } catch (e) {} css(img, { width: "26px", height: "26px", marginRight: "6px" }); }
        label(row, it.name, { color: COLORS.text, fontSize: "14px", width: "fill-parent-flow(1)", verticalAlign: "center" });
        S.ui.rows[it.id] = [0, 1, 2, 3].map(function (slot) { return keyButton(row, slot, function () { togglePref(it.id, slot); }, { width: "34px", height: "26px" }); });
      });
    });
    var foot = create("Panel", list); css(foot, { width: "100%", flowChildren: "right-wrap", marginTop: "8px" });
    S.ui.clearBtn = button(foot, "", function () {
      if (now() - S.ui.confirmClear < 3) { S.ui.confirmClear = -99; clearAll(); } else { S.ui.confirmClear = now(); refreshList(); }
    }, FOOT_BTN);
    S.ui.stripBtn = button(foot, "", function () { S.strip = S.strip ? 0 : 1; save(); refreshList(); }, FOOT_BTN);
    S.ui.conflictBtn = button(foot, "", function () { S.conflict = S.conflict === "keep" ? "replace" : "keep"; save(); refreshList(); }, FOOT_BTN);
    S.ui.noticeBtn = button(foot, "", function () { S.notices = S.notices ? 0 : 1; save(); refreshList(); }, FOOT_BTN);
    // Explanations show inside the panel (the game's tooltips draw underneath it), in a space that is
    // always reserved, so nothing moves when one appears.
    S.ui.tip = label(list, TIP_IDLE, { color: COLORS.dim, fontSize: "13px", width: "100%", height: "72px", marginTop: "6px" });
    try { S.ui.tip.html = true; } catch (e) {}
    tip(S.ui.clearBtn, "Delete every saved slot.");
    tip(S.ui.stripBtn, "Show the key strip when you hover an active item in the shop.");
    tip(S.ui.conflictBtn, "Two items saved to the same key:<br><b>Keep first</b>: the item already on its key stays; the new one goes to a free slot.<br><b>Replace</b>: the newest item takes the key.<br>Items not on their own saved key always make way.");
    tip(S.ui.noticeBtn, "Show a short message when an item is moved or a slot is saved.");
    refreshList();
  }
  function iconPath(it) { return "s2r://panorama/images/" + it.icon + "_psd.vtex"; }
  // First time the shop opens with the mod (once saved slots have loaded): open SLOTS and pulse the
  // close button so it's clear how to dismiss it. Remembered, so it happens once per player.
  function intro() {
    S.intro = 1; save();
    S.ui.open = true;
    var n = 0;
    (function pulse() {
      var on = n % 2 === 0;
      css(S.ui.close, { backgroundColor: on && S.ui.open ? COLORS.gold : COLORS.btn });
      if (S.ui.open && ++n < 16) $.Schedule(0.45, pulse); else css(S.ui.close, { backgroundColor: COLORS.btn });
    })();
  }
  function showUi() {
    var open = shopOpen();
    if (open && !S.intro && S.store.state === "ok") intro();
    var shown = open && S.ui.open;
    css(S.ui.button, { visibility: open ? "visible" : "collapse" });
    if (S.ui.shown !== shown) { S.ui.shown = shown; css(S.ui.list, { visibility: shown ? "visible" : "collapse" }); }
  }
  function setStatus() {
    if (!S.ui.status) return;
    var st = S.store;
    S.ui.status.text = st.state === "ok" ? (st.inflight || st.dirty ? "Saving\u2026" : "Saved. Your slots carry over to every match.")
      : st.state === "loading" ? "Loading your saved slots\u2026"
      : "Not saving between matches (" + st.why + "). Slots work for this session.";
  }
  function refreshList() {
    if (!S.ui.list) return;
    Object.keys(S.ui.rows).forEach(function (id) {
      S.ui.rows[id].forEach(function (b, slot) { setText(b, keyShort(slot)); css(b, { backgroundColor: S.prefs[id] === slot ? COLORS.on : COLORS.btn }); });
    });
    setText(S.ui.clearBtn, now() - S.ui.confirmClear < 3 ? "Click again to clear" : "Clear all");
    setText(S.ui.stripBtn, "Hover strip: " + (S.strip ? "on" : "off"));
    setText(S.ui.conflictBtn, "Conflicts: " + (S.conflict === "keep" ? "Keep first" : "Replace"));
    setText(S.ui.noticeBtn, "Notices: " + (S.notices ? "Enabled" : "Hidden"));
    setStatus();
  }

  function toast(text) {
    if (!S.notices) return;
    if (!valid(S.toast)) {
      S.toast = create("Label", topRoot(), "RAISToast");
      css(S.toast, { horizontalAlign: "center", verticalAlign: "bottom", marginBottom: "190px", fontSize: "18px", color: "#ffffff",
        backgroundColor: "#000000aa", padding: "6px 14px", borderRadius: "6px", transitionProperty: "opacity", transitionDuration: "0.4s", zIndex: "60" });
      try { S.toast.SetAttributeString("hittest", "false"); } catch (e) {}
    }
    if (!S.toast) return;
    S.toast.text = text;
    css(S.toast, { opacity: "1" });
    if (S.toastTimer) { try { $.CancelScheduled(S.toastTimer); } catch (e) {} }
    S.toastTimer = $.Schedule(2.5, function () { S.toastTimer = null; if (valid(S.toast)) css(S.toast, { opacity: "0" }); });
  }

  // ---------- hover strip ----------
  // Shop cards and item bar slots under the mouse (BHasHoverStyle). The card list is refreshed every
  // 0.75 s while the shop is open; each check then only tests those cards.
  var CARD_TYPES = { CitadelShopMod: 1, DraggableAbilityIcon: 1 };
  function collectCards(p, depth, out) {
    if (!valid(p) || depth > 40) return out;
    var t = ""; try { t = p.paneltype; } catch (e) {}
    if (CARD_TYPES[t]) { out.push({ p: p, parts: [p, find(p, "ModCard"), find(p, "button_container")].filter(valid) }); return out; }
    kids(p).forEach(function (c) { collectCards(c, depth + 1, out); });
    return out;
  }
  function hoveredCard() {
    var q = S.quick;
    if (now() - q.cardsAt > 0.75) { q.cardsAt = now(); q.cards = collectCards(shop(), 0, collectCards(root, 0, [])); }
    for (var i = 0; i < q.cards.length; i++) {
      var e = q.cards[i];
      if (!valid(e.p) || !e.parts.some(hovered)) continue;
      var id = itemIn(e.p, 0);
      return id ? { panel: e.p, item: id } : { other: true };
    }
    return null;
  }
  function buildStrip() {
    var q = S.quick;
    q.panel = create("Panel", topRoot(), "RAISStrip");
    css(q.panel, { flowChildren: "right", backgroundColor: COLORS.bg, border: "1px solid #e3b35a88", borderRadius: "4px", padding: "3px", zIndex: "100", visibility: "collapse" });
    q.btns = [0, 1, 2, 3].map(function (slot) {
      return keyButton(q.panel, slot, function () { if (q.item) togglePref(q.item, slot); }, { width: "30px", height: "26px", margin: "0px 1px", padding: "3px 0px" });
    });
  }
  function paintStrip() {
    var q = S.quick;
    q.btns.forEach(function (b, slot) { setText(b, keyShort(slot)); css(b, { backgroundColor: q.item && S.prefs[q.item] === slot ? COLORS.on : COLORS.btn }); });
  }
  function placeStrip(card) {
    try {
      var pos = card.GetPositionWithinWindow(), sc = card.actualuiscale_x || 1;
      var x = Math.round(pos.x / sc + card.actuallayoutwidth / sc / 2 - 64), y = Math.round(pos.y / sc + card.actuallayoutheight / sc - 6);
      S.quick.panel.style.position = Math.max(0, x) + "px " + Math.max(0, y) + "px 0px";
    } catch (e) {}
  }
  function quickTick() {
    var q = S.quick;
    var show = S.strip && shopOpen(), other = false;
    var onStrip = hovered(q.panel) || q.btns.some(hovered);
    if (show && !onStrip) {
      var c = hoveredCard();
      if (c && c.other) other = true; // another item: hide at once
      else if (c) {
        if (q.item !== c.item || q.card !== c.panel) { q.item = c.item; q.card = c.panel; placeStrip(c.panel); paintStrip(); }
        q.seenAt = now();
      }
    } else if (show) q.seenAt = now();
    var visible = !!(show && !other && q.item && now() - q.seenAt < STRIP_GRACE);
    if (!visible) { q.item = null; q.card = null; }
    if (q.shown !== visible) { q.shown = visible; css(q.panel, { visibility: visible ? "visible" : "collapse" }); }
  }

  // ---------- loops ----------
  var ticks = 0;
  function tick() {
    $.Schedule(0.1, tick);
    if (!valid(root)) return;
    if (!S.started) {
      if (root.id !== "ActiveAbilitiesMenu") return;
      S.started = true;
      log("v" + D.version + " running");
      storeStart(); buildUi(); buildStrip(); startGlyphProbe();
    }
    storeTick();
    if (++ticks % 3 === 0) { readKeys(); showUi(); }
    var slots = readSlots();
    if (slots) moveTick(slots); else S.prev = null;
  }
  function stripLoop() {
    var fast = S.started && S.strip && shopOpen();
    $.Schedule(fast ? 0.03 : 0.2, stripLoop);
    if (S.started) quickTick();
  }
  $.Schedule(0.1, tick);
  $.Schedule(0.1, stripLoop);
})();
