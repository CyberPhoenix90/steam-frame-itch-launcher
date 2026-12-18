# itch.io launcher for the Steam Frame

Browse [itch.io](https://itch.io) in the headset, download a game with itch's own button, and play it: browser games,
Windows, Linux, Android and VR, including games made for Quest. Unofficial; not made by itch.io or Valve.

![The library: WolfSharp and Open Saber, both Quest VR games, and the launcher's test programs](docs/images/library.webp)

<table>
<tr>
<td width="50%"><img src="docs/images/game.webp" alt="A game's page: Open Saber, its Play button, what it runs with and what was changed for the Frame"></td>
<td width="50%"><img src="docs/images/discover.webp" alt="Discover: search itch.io, or start from VR games, Quest games, browser games and more"></td>
</tr>
<tr>
<td>Every game has a page that says how it runs. Games made for Quest are changed where needed to run on the Frame.</td>
<td>Find games on itch.io itself, in the launcher, and download them with itch's own button. They install by themselves.</td>
</tr>
</table>

Installed games also show up in Steam's library, so they start without the launcher too. The pictures are at the size of
the launcher's window in the headset (1280x720), with the library of a real Frame.

## Install

Everything happens in the headset. No PC, no password, no Developer Mode.

1. Open **Desktop** from the Frame's list of apps. It opens as a window; Steam keeps running.
2. In its browser, open this page and download **[install-itch-launcher.desktop](https://github.com/CyberPhoenix90/steam-frame-itch-launcher/releases/latest/download/install-itch-launcher.desktop)**.
   If the browser warns about the file type, choose to keep it. If the name ends in `.download`, remove that part.
3. Open the Downloads folder and double-click the file. Confirm that you want to run it. It downloads about 100 MB.

When it says it is installed, **itch.io launcher** is in your Steam library, under Non-Steam. You can close the Desktop window.

If double-clicking does not work, paste this into Konsole, the desktop's terminal:

```bash
cd ~/.cache && curl -fLO https://github.com/CyberPhoenix90/steam-frame-itch-launcher/releases/latest/download/itch-frame-setup.sh && bash itch-frame-setup.sh
```

**Updating**: double-click the same file again; it always fetches the latest version. Games, saves and your itch.io sign-in stay.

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

<img src="docs/images/frame.webp" alt="This Frame: every kind of game and the Steam tool that runs it, all ready" width="640">

Seen working on SteamOS 0.5.11: a test program of every type, and Open Saber (Quest). Not tried: Windows VR games, and
Quest games that depend on Meta's accounts or on seeing the room.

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

- `npm run release` builds `dist/release`. Upload its files to a GitHub release as they are: the names must not change, since
  the install link asks for the latest release's. The repository's address is in `package.json`.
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
