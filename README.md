# plasma-per-screen-desktops

Make each monitor its own virtual desktop in KDE Plasma 6 (Wayland), and keep it that way when you dock and undock.

Plasma has per-output virtual desktops (`PerOutputVirtualDesktops`). This lets each screen show a different
desktop. On its own, though, it has some rough edges:

- When you connect a monitor, it doesn't go to "its" desktop. KWin picks one and often repeats a desktop another
  screen is already showing.
- Plugging or unplugging any screen also reshuffles the desktops on the **other** screens.
- New windows open on whatever desktop a screen happens to show, so windows pile up on one or two desktops.
- On unplug, KWin moves the monitors' windows onto the laptop and can change their desktops. On reconnect it
  doesn't put them back, and some end up on a screen showing another desktop, so they're invisible.
- The task bar and desktop switcher don't fit either setup well: docked you don't need a switcher, and laptop-only
  you need the task bar filtered by desktop.

This repo fixes those problems with two small pieces.

## What's inside

| Piece | What it does |
|---|---|
| `kwin-script/` — **Screen Desktops** KWin script | Pins every screen to a fixed desktop at login and on every plug or unplug. Remembers every window's screen, desktop, position, snap, maximized and fullscreen state for each set of screens (docked, laptop only, …), and restores that layout when you switch back. It applies the mapping again a few times in the first ~2.5 s, because KWin overrides it otherwise. If you switch desktops by hand, that stays until the next screen change. |
| `bin/panel-pager-toggle` + `systemd/panel-pager-toggle.service` (optional) | Adjusts the primary screen's panel. **Docked:** removes the desktop switcher, and the task bar shows only that screen's windows. **Laptop only:** puts the switcher back after the app launcher, and the task bar shows only the current desktop's windows. The KWin script starts it on every screen change. It takes over that task bar's "current desktop" and "current screen" filters. |

## Requirements

- KDE Plasma 6 with per-output virtual desktops (tested on Plasma 6.8.4, Wayland)
- `kpackagetool6`, `kwriteconfig6`, `kreadconfig6` and `qdbus6`, which come with Plasma, and `python3`
- At least as many virtual desktops as screens (`install.sh` adds any that are missing)

## Install

```bash
git clone https://github.com/abdulla2004alhejairi/plasma-per-screen-desktops
cd plasma-per-screen-desktops
./install.sh             # KWin script + panel helper (also use this to update)
./install.sh --no-panel  # KWin script only
```

Then choose which screen gets which desktop. List your output names:

```bash
kscreen-doctor -o
```

and save the mapping in KWin's config (it survives updates):

```bash
kwriteconfig6 --file kwinrc --group Script-screen-desktops --key Map "eDP-1=1,DVI-I-2=2,DVI-I-1=3,DVI-I-3=4"
./install.sh   # reloads the script so it picks up the new mapping
```

Screens not in the mapping get the lowest desktops it doesn't use, left to right by position. With no
mapping at all, screens are numbered left to right.

If screens don't get separate desktops right after the first install, log out and back in once.

## Panels on every screen

Plasma doesn't add panels to new screens by itself. Add one to each external screen by right-clicking its
desktop > **Add Panel**. Then in each task bar's settings, turn on **Show only tasks from the current screen**.
New panels come with Plasma's default pinned apps; change them in the task bar's settings if you want the same
pins as your main panel.

## Notes

- Logs: `journalctl --user -u panel-pager-toggle`
- Layouts are remembered in memory only, so they're lost when you log out or KWin restarts. A layout is saved
  about a second after you move, snap or resize a window, and nothing is recorded during the ~3.5 s after a screen
  change, so KWin's own shuffling never overwrites it.
- The first time you use a set of screens there's no saved layout yet. Windows keep the desktops they had
  before, and a window that ends up on a screen showing another desktop (invisible) is moved to the screen that
  shows its desktop, keeping its relative place and snap. Maximized windows are resized to their new screen.
- Windows briefly appear on every desktop while they're being put back. KWin won't move a window that's hidden,
  snapped, maximized or fullscreen, so the script lifts those states for a moment and then restores them.

## Uninstall

```bash
./uninstall.sh
```

## License

MIT
