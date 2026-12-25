// Screen Desktops: pins each screen to its own virtual desktop when KWin's per-output virtual desktops are on.
//
// Mapping of output name -> virtual desktop number (1-based, by position), read from kwinrc so it survives
// upgrades:  kwriteconfig6 --file kwinrc --group Script-screen-desktops --key Map "eDP-1=1,HDMI-A-1=2"
// Find output names with `kscreen-doctor -o`. Screens not listed get the lowest desktops the map doesn't use,
// left to right (then top to bottom) by position.
const MAP = {};
for (const pair of String(readConfig("Map", "")).split(",")) {
  const m = pair.trim().match(/^(.+?)\s*=\s*(\d+)$/);
  if (m && +m[2] > 0) MAP[m[1]] = +m[2];
}

// Every screen is set again whenever a screen appears or goes away (login, dock, unplug): KWin reshuffles the
// other screens' desktops on any plug/unplug, and restores its own idea of a new screen's desktop a moment after it
// appears, so the mapping is applied a few times after the change. Switching by hand in between is left alone.
const DELAYS = [0, 400, 1200, 2500];
let seen = new Set();

// Desktop number for each present screen: MAP first, then unmapped screens fill the lowest unused numbers.
function assignments() {
  const used = new Set(Object.values(MAP));
  const out = new Map();
  let next = 1;
  const screens = [...workspace.screens].sort((a, b) => a.geometry.x - b.geometry.x || a.geometry.y - b.geometry.y);
  for (const o of screens) {
    let n = MAP[o.name];
    if (!n) { while (used.has(next)) next++; n = next; used.add(n); }
    out.set(o, n);
  }
  return out;
}

function pin() {
  const screenOf = new Map();  // desktop -> the screen pinned to it
  for (const [o, n] of assignments()) {
    const d = workspace.desktops[n - 1];
    if (!d) continue;
    screenOf.set(d, o);
    if (workspace.currentDesktopForScreen(o) !== d) workspace.setCurrentDesktopForScreen(d, o);
  }
  // KWin doesn't always send windows back to their monitor on reconnect, which leaves them on a screen that
  // shows another desktop (invisible). Move each single-desktop window to the screen pinned to its desktop.
  for (const w of workspace.windowList()) {
    if (!w.normalWindow || w.onAllDesktops || w.desktops.length !== 1) continue;
    const to = screenOf.get(w.desktops[0]);
    if (to && w.output !== to) moveWindow(w, to);
  }
}

// KWin won't move a window whose desktop isn't showing on its screen, and won't move a tiled window, so show
// that desktop for a moment, untile, move (keeping the tile's place as a floating window), then switch back.
function moveWindow(w, to) {
  const from = w.output, desk = w.desktops[0], back = workspace.currentDesktopForScreen(from);
  const rel = w.tile ? w.tile.relativeGeometry : null;
  workspace.setCurrentDesktopForScreen(desk, from);
  w.tile = null;
  workspace.sendClientToScreen(w, to);
  if (rel) {
    const a = workspace.clientArea(KWin.MaximizeArea, to, desk);
    w.frameGeometry = { x: a.x + rel.x * a.width, y: a.y + rel.y * a.height,
                        width: rel.width * a.width, height: rel.height * a.height };
  }
  workspace.setCurrentDesktopForScreen(back, from);
}

// One reusable timer per delay; a new screen change restarts them, so bursts don't pile up.
const timers = DELAYS.filter(ms => ms > 0).map(ms => {
  const t = new QTimer();
  t.singleShot = true;
  t.interval = ms;
  t.timeout.connect(pin);
  return t;
});

function schedule() {
  pin();
  for (const t of timers) { t.stop(); t.start(); }
}

function onScreens() {
  const present = new Set(workspace.screens.map(o => o.name));
  const changed = present.size !== seen.size || [...present].some(n => !seen.has(n));
  seen = present;
  if (!changed) return;
  schedule();
  // Optional helper (bin/panel-pager-toggle): adjusts the primary panel for docked vs. laptop-only.
  // Does nothing if the user unit is not installed.
  callDBus("org.freedesktop.systemd1", "/org/freedesktop/systemd1", "org.freedesktop.systemd1.Manager",
           "StartUnit", "panel-pager-toggle.service", "replace");
}

workspace.screensChanged.connect(onScreens);
workspace.desktopsChanged.connect(() => { seen = new Set(); onScreens(); });
onScreens();
