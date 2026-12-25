# plasma-per-screen-desktops

Make each monitor its own virtual desktop in KDE Plasma 6 (Wayland), and keep it that way when you dock and undock.

Plasma has per-output virtual desktops (`PerOutputVirtualDesktops`). This lets each screen show a different
desktop. On its own, though, it has some rough edges:

- When you connect a monitor, it doesn't go to "its" desktop. KWin picks one and often repeats a desktop another
  screen is already showing.
- Plugging or unplugging any screen also reshuffles the desktops on the **other** screens.
- New windows open on whatever desktop a screen happens to show, so windows pile up on one or two desktops.
- The task bar and desktop switcher don't fit either setup well: docked you don't need a switcher, and laptop-only
  you need the task bar filtered by desktop.

This repo fixes those problems with two small pieces.

## What's inside

| Piece | What it does |
|---|---|
| `kwin-script/` — **Screen Desktops** KWin script | Pins every screen to a fixed desktop at login and on every plug or unplug. It applies the mapping again a few times in the first ~2.5 s, because KWin overrides it otherwise. If you switch desktops by hand, that stays until the next screen change. |
| `bin/panel-pager-toggle` + `systemd/panel-pager-toggle.service` (optional) | Adjusts the primary screen's panel. **Docked:** removes the desktop switcher, and the task bar shows only that screen's windows. **Laptop only:** puts the switcher back after the app launcher, and the task bar shows only the current desktop's windows. The KWin script starts it on every screen change. |

## Requirements

- KDE Plasma 6 with per-output virtual desktops (tested on Plasma 6.8.4, Wayland)
- `kpackagetool6`, `kwriteconfig6`, `kreadconfig6` and `qdbus6`, which come with Plasma
- At least as many virtual desktops as screens

## Install

```bash
git clone https://github.com/abdulla2004alhejairi/plasma-per-screen-desktops
cd plasma-per-screen-desktops
./install.sh             # KWin script + panel helper
./install.sh --no-panel  # KWin script only
```

Then choose which screen gets which desktop. List your output names:

```bash
kscreen-doctor -o
```

and edit `MAP` at the top of `~/.local/share/kwin/scripts/screen-desktops/contents/code/main.js`:

```js
const MAP = {
  "eDP-1": 1,     // laptop
  "DVI-I-2": 2,
  "DVI-I-1": 3,
  "DVI-I-3": 4,
};
```

Screens that aren't listed get desktops in the order KWin lists them. To reload after editing:

```bash
qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript screen-desktops
qdbus6 org.kde.KWin /KWin reconfigure
```

## Panels on every screen

Plasma doesn't add panels to new screens by itself. Add one to each external screen by right-clicking its
desktop > **Add Panel**. Then in each task bar's settings, turn on **Show only tasks from the current screen**.

## Notes

- When you undock, the panel helper restarts `plasmashell` once (about 2 s) to put the desktop switcher back in place.
  Plasma can't insert a widget at a given position while it's running.
- Logs: `journalctl --user -u panel-pager-toggle`
- Windows that are already open stay on the desktop they're on. After first install, move them to the right
  desktops once (drag them in Overview, or right-click the title bar > Move to Desktop).

## Uninstall

```bash
./uninstall.sh
```

## License

MIT
