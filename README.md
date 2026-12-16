# itch.io launcher for the Steam Frame

Browse [itch.io](https://itch.io) in the headset, download a game with itch's own button, and play it: browser games,
Windows, Linux, Android and VR, including games made for Quest. Unofficial; not made by itch.io or Valve.

## Install

You need a Steam Frame and the file `itch-frame-VERSION-setup.sh`. No root, no password, no Developer Mode.

1. Switch the Frame to desktop mode and get the file into Downloads.
2. Open Konsole (the terminal) and run:

   ```bash
   bash ~/Downloads/itch-frame-*-setup.sh
   ```
3. Return to the headset's normal mode. **itch.io launcher** is in your Steam library, under Non-Steam.

With SSH set up on the Frame, the same from a PC:

```bash
scp itch-frame-*-setup.sh steamos@FRAME_ADDRESS: && ssh steamos@FRAME_ADDRESS 'bash itch-frame-*-setup.sh'
```

**Updating**: run the newer file the same way. Games, saves and your itch.io sign-in stay.

**SteamOS updates** leave the launcher alone: they replace the system, and everything here is in your home folder. A
factory reset deletes it.

**Uninstalling**: "Uninstall itch.io launcher" in the desktop's menu, or `~/.local/lib/itch-frame/current/uninstall.sh`.
It asks whether the games should stay; they start from Steam without the launcher too.

| Where | What |
|---|---|
| `~/.local/lib/itch-frame` | the program |
| `~/.local/share/itch-frame` | games, downloads, covers, itch.io sign-in |
| `~/.local/bin/itch-frame` | the command line: `itch-frame doctor`, `list`, `install FILE`, `launch ID`, … |

Saves of Windows and Android games are where Steam keeps them, in `steamapps/compatdata`.

## What runs

| Type | With |
|---|---|
| Browser game | a window inside the launcher |
| Windows | Proton 11 (ARM64) |
| Linux x86-64 | FEX + Steam Linux Runtime 3.0 |
| Linux ARM64 | Steam Linux Runtime 4.0 |
| Android, Quest | Lepton; adapted at install where needed, see [findings](docs/frame-findings.md) |

These are Steam's own tools. "This Frame" in the launcher shows which are there and offers to install the others.

Seen working on SteamOS 0.5.11: a test program of every type, and Open Saber (Quest). Not tried: Windows VR games, and
Quest games that depend on Meta's accounts or on seeing the room. Games start only outside desktop mode.

Browser games have no download button on itch.io. "Add browser game" saves a link to itch's own player, which needs the
internet. With an itch.io API key in `~/.config/itch-frame/api-key` it downloads the game instead (not tried with a real key).

## Development

```bash
npm install
```
```bash
npm start
```
```bash
npm test
```

- `npm run release` builds the installer in `dist/release`. With `-- --url https://…/itch-frame-VERSION-setup.sh`, the
  address it will be published at, it also makes a `.desktop` file that downloads, checks and runs it.
- `npm run deploy` builds it and installs it on a Frame over SSH (`FRAME=steamos@ADDRESS`, or that address in a file `.frame`; `-- --fixtures` adds the test games
  made by `test/fixtures/build.sh`).
- `npx electron scripts/art/make.mjs` puts the name on the pictures in `scripts/art/pictures` for Steam's library. Those, the
  icon and `src/ui/images` were generated with GPT-6.3-Astra.
- `test/store-download.mjs` checks itch's download step against an imitation, so that checks do not load itch.io.

| | |
|---|---|
| `src/main.js`, `src/ui` | the window. itch.io and browser games are separate sandboxed views below the bar |
| `src/core/detect.js`, `apk*.js` | what a download is, and what an APK needs changed |
| `src/core/library.js`, `covers.js` | unpacking, records, pictures |
| `src/core/steam.js`, `launch.js`, `watch.js` | Steam entries, starting, following a start |
| `packaging` | installer, uninstaller, start script |

Fonts: Bricolage Grotesque and Atkinson Hyperlegible Next, both under the SIL Open Font License (`src/ui/fonts`).
