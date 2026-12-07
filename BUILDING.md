# Building

Needs [Node.js](https://nodejs.org) 22.2+ and Deadlock installed. The build uses two of the game's own compiled files as templates, so it runs on a PC with the game. The resulting `.vpk` works for everyone.

## Save page (once)

The mod stores saved slots through `docs/index.html`, served over HTTPS by GitHub Pages:

1. Push this repository to GitHub, public.
2. Go to Settings → Pages → Source: **Deploy from a branch**, Branch: `main`, folder: **/docs**.
3. Copy `config.example.json` to `config.json`. Set `storeUrl` to `https://YOUR-USERNAME.github.io/remember-active-item-slot/`.

Never change that address after release: players' saved slots belong to it.

## Build, install, release

| Command | Does |
|---|---|
| `node tools/build.js` | Builds `out/pak88_dir.vpk` and the release zip `out/RememberActiveItemSlot-<version>.zip` |
| `node tools/build.js --install` (`install.bat`) | Builds, then copies the VPK into `game/citadel/addons`. Adds the addons line to `gameinfo.gi` only if it's missing (SearchPaths only). |
| `node tools/build.js --uninstall` (`uninstall.bat`) | Removes what `--install` added, restoring `gameinfo.gi` byte-for-byte when no other addons need it |
| `node tools/update-items.js` | Refreshes `data/active_items.json` after item changes (source: SteamDatabase GameTracking-Deadlock) |
| `node tests/run.js` | Runs the script and save page against a mock HUD, shop, browser and server |

To release: bump `version` in `package.json`, build, and upload the zip.

Rebuild after game updates that change the active item bar layout. The build checks the layout and stops with a message if it has changed.

## Credits

`tools/s2res.js` and `tools/vpk.js` are from [deadlock-build-bubble](https://github.com/cheetohsum/deadlock-build-bubble) (Apache-2.0, see `THIRD_PARTY_LICENSE.txt`).
