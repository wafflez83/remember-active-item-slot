// Refreshes data/active_items.json from the latest game data tracked by SteamDatabase.
//   node tools/update-items.js
const fs = require('fs');
const path = require('path');

const BASE = 'https://raw.githubusercontent.com/SteamTracking/GameTracking-Deadlock/master/game/citadel/';
const VDATA = BASE + 'pak01_dir/scripts/abilities.vdata';
const NAMES = BASE + 'resource/localization/citadel_gc_mod_names/citadel_gc_mod_names_english.txt';
const OUT = path.join(__dirname, '..', 'data', 'active_items.json');
const CATS = { Armor: 'Vitality', Tech: 'Spirit', WeaponMod: 'Weapon' };

async function get(url) { const r = await fetch(url); if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`); return r.text(); }
const icon = (s) => s.replace('file://{images}/', '').replace(/\.[a-z]+$/, '');

async function main() {
  const [src, loc] = await Promise.all([get(VDATA), get(NAMES)]);
  const names = Object.fromEntries([...loc.matchAll(/^\s*"([^"]+)"\s+"([^"]*)"/gm)].map((m) => [m[1], m[2]]));
  const items = [];
  for (const m of src.matchAll(/^\t([a-z0-9_]+) =\s*\n\t\{\n([\s\S]*?)^\t\}/gm)) {
    const [, id, b] = m;
    if (!b.includes('m_eAbilityType = "EAbilityType_Item"')) continue;
    const act = /^\t\tm_eAbilityActivation = "([A-Z_]+)"/m.exec(b);
    if (!act || act[1] === 'CITADEL_ABILITY_ACTIVATION_PASSIVE') continue;
    if (/^\t\tm_bDisabled = true/m.test(b) || !names[id] || /disabled/i.test(names[id])) continue;
    const img = /^\t\tm_strAbilityImage = panorama:"([^"]+)"/m.exec(b);
    const shop = /^\t\tm_strShopIconLarge = panorama:"([^"]+)"/m.exec(b);
    const tier = /^\t\tm_iItemTier = "EModTier_(\d)"/m.exec(b);
    const cat = /^\t\tm_eItemSlotType = "EItemSlotType_(\w+)"/m.exec(b);
    const icons = [shop, img].filter(Boolean).map((x) => icon(x[1]));
    if (!icons.length) continue;
    items.push({ id, name: names[id], tier: tier ? +tier[1] : 0, category: CATS[cat && cat[1]] || '', icons });
  }
  if (items.length < 20) throw new Error(`only ${items.length} active items found; the data format probably changed`);
  items.sort((a, b) => a.name.localeCompare(b.name));
  fs.writeFileSync(OUT, JSON.stringify(items, null, 1) + '\n');
  console.log(`wrote ${items.length} active items to ${OUT}`);
}
main().catch((e) => { console.error('update failed: ' + e.message); process.exit(1); });
