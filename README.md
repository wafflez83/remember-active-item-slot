# Remember Active Item Slot (RAIS)

A quality-of-life mod for Deadlock that remembers which key each active item goes on. Buy the item and it moves to its key, every match.

## Use

- **In the shop:** hover an active item. A strip with your four active item keys appears under it. Click a key to save it, click it again to clear it, or click another key to move it.
- **SLOTS panel:** the SLOTS button in the shop lists every active item in the game with its saved key. It also has the settings: Conflicts, Hover strip, Notices (Enabled / Hidden) and Clear all.
- **Your own binds:** the keys shown are the ones you use, including rebinds, mouse buttons and modifiers.
- **Buying:** a saved item moves to its key as soon as you buy it. If you move it yourself afterwards, the mod leaves it there.
- **Two items on one key (Conflicts):** with **Keep first** (default), the item already on its key keeps it, and the newer one stays in a free slot. With **Replace**, the newest item takes the key. Either way, an item sitting on a key it isn't saved to makes way for the item saved to it. When you sell the item holding a key, an item waiting for that key moves in.

## Install

Download it from GameBanana and install with Deadlock Mod Manager, or put the `.vpk` in `Deadlock/game/citadel/addons/`.

## Uninstall

Delete the `.vpk`, or disable it in your mod manager. The mod changes no game files, settings, binds or config.

Your saved slots (a few hundred bytes in the game's built-in browser storage) stay behind unless you click **SLOTS → Clear all** first.

## How it works

- Adds one script to the active item bar's layout (`citadel_hud_active_mods`). It doesn't replace `hud.xml` or `hud_data_feed.xml`, so it works alongside other HUD mods.
- Moves items with `swapactiveability`, the same command the game sends when you drag an item between slots.
- Saves your slots through [a small page](docs/index.html) loaded in a hidden in-game browser panel, because Deadlock's UI scripting can't write files. The page stores your slots on your own PC and sends nothing anywhere.

Building from source: see [BUILDING.md](BUILDING.md).
