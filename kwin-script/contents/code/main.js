// Screen Desktops: pins each screen to its own virtual desktop when KWin's per-output virtual desktops are on,
// and remembers where every window was for each set of screens, so docking and undocking put them back.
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

// After a screen change KWin reshuffles the screens' desktops and moves windows around for a while, so:
// screen desktops are set again at each of PIN_DELAYS, and the saved window layout is restored at RESTORE_DELAY.
// Until then window changes aren't recorded, so KWin's shuffling never overwrites the saved layout.
const PIN_DELAYS = [0, 400, 1200, 2500];
const RESTORE_DELAY = 1500;
const CAPTURE_DEBOUNCE = 1000;

let seen = new Set();
let settling = false;
const layouts = {};  // screen set ("DVI-I-1,eDP-1") -> { window internalId -> saved state }

function timer(ms, fn) {
  const t = new QTimer();
  t.singleShot = true;
  t.interval = ms;
  t.timeout.connect(fn);
  return t;
}

function screenKey() { return workspace.screens.map(o => o.name).sort().join(","); }
function screenNamed(name) { return workspace.screens.find(o => o.name === name) || null; }
function managed(w) { return w.normalWindow && !w.skipTaskbar; }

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

// desktop -> the screen pinned to it; also sets each screen to its desktop.
function pinScreens() {
  const screenOf = new Map();
  for (const [o, n] of assignments()) {
    const d = workspace.desktops[n - 1];
    if (!d) continue;
    screenOf.set(d, o);
    if (workspace.currentDesktopForScreen(o) !== d) workspace.setCurrentDesktopForScreen(d, o);
  }
  return screenOf;
}

// ---- Saving the layout ------------------------------------------------------------------------------------

function rect(r) { return { x: r.x, y: r.y, width: r.width, height: r.height }; }

function capture() {
  if (settling) return;
  const saved = {};
  for (const w of workspace.windowList()) {
    if (!managed(w) || !w.output) continue;
    const g = w.frameGeometry;
    saved[w.internalId] = {
      desktops: w.onAllDesktops ? null : w.desktops.map(d => d.id),
      output: w.output.name,
      geometry: { x: g.x, y: g.y, width: g.width, height: g.height },
      tile: w.tile ? rect(w.tile.relativeGeometry) : null,  // plain copy: the tile object dies with its screen
      maximize: w.maximizeMode,
      fullScreen: w.fullScreen,
    };
  }
  layouts[screenKey()] = saved;
}

const captureTimer = timer(CAPTURE_DEBOUNCE, capture);
function captureSoon() { if (!settling) { captureTimer.stop(); captureTimer.start(); } }

function watch(w) {
  for (const sig of ["frameGeometryChanged", "desktopsChanged", "outputChanged", "tileChanged", "quickTileModeChanged",
                     "maximizedChanged", "fullScreenChanged"]) {
    if (w[sig]) w[sig].connect(captureSoon);
  }
}

// Tiling: Tile.manage()/unmanage() where available (KWin 6.4+), else the older window.tile property.
function untile(w) {
  const t = w.tile;
  if (!t) return;
  if (typeof t.unmanage === "function") t.unmanage(w); else w.tile = null;
}
function setTile(w, t) {
  if (typeof t.manage === "function") t.manage(w); else w.tile = t;
}
function tileAt(o, desk, x, y) {
  const tiling = typeof workspace.rootTile === "function" ? null : workspace.tilingForScreen(o);
  if (tiling) return tiling.bestTileForPosition(x, y);
  // Newer API: walk the screen's custom layout for the deepest tile containing the point.
  let t = workspace.rootTile(o, desk), found = null;
  while (t) {
    const g = t.absoluteGeometry;
    if (x < g.x || x >= g.x + g.width || y < g.y || y >= g.y + g.height) break;
    if (!t.isLayout) found = t;
    t = (t.tiles || []).find(c => { const a = c.absoluteGeometry; return x >= a.x && x < a.x + a.width && y >= a.y && y < a.y + a.height; });
  }
  return found;
}

// ---- Moving windows ---------------------------------------------------------------------------------------

// KWin ignores moves and resizes of a window that isn't visible (its desktop isn't showing on the screen it's
// on, or it's off every screen), and of a tiled, maximized or fullscreen one. So: make it visible on all
// desktops for the moment, drop those states, move it, put the states back, then set its desktops.
function place(w, to, opts) {
  const desktops = opts.desktops || (w.onAllDesktops ? null : [...w.desktops]);
  const full = opts.fullScreen !== undefined ? opts.fullScreen : w.fullScreen;
  const max = opts.maximize !== undefined ? opts.maximize : w.maximizeMode;
  w.onAllDesktops = true;
  untile(w);
  if (w.fullScreen) w.fullScreen = false;
  if (w.maximizeMode) w.setMaximize(false, false);
  const moving = w.output !== to;
  if (moving) workspace.sendClientToScreen(w, to);
  if (opts.geometry) w.frameGeometry = opts.geometry;
  if (opts.tile) { if (!moving) retile(w, opts.tile, to); }  // after a screen change: second pass (restore)
  else if (max) setMaximize(w, max);
  if (full) w.fullScreen = true;
  if (desktops) w.desktops = desktops;
}

function setMaximize(w, mode) { w.setMaximize(mode === 1 || mode === 3, mode === 2 || mode === 3); }

function near(a, b) { return Math.abs(a - b) < 0.02; }

// Put a window back in its saved tile: a custom tile at the same place if there is one, else a quick tile.
function retile(w, rel, to) {
  const a = to.geometry;
  const desk = w.onAllDesktops ? workspace.currentDesktopForScreen(to) : w.desktops[0];
  const t = tileAt(to, desk, a.x + (rel.x + rel.width / 2) * a.width, a.y + (rel.y + rel.height / 2) * a.height);
  if (t) {
    const r = t.relativeGeometry;
    if (near(r.x, rel.x) && near(r.y, rel.y) && near(r.width, rel.width) && near(r.height, rel.height)) {
      setTile(w, t);
      return;
    }
  }
  const left = near(rel.x, 0), right = near(rel.x + rel.width, 1), top = near(rel.y, 0), bottom = near(rel.y + rel.height, 1);
  const fullW = left && right, fullH = top && bottom;
  let slot = null;
  if (fullH && left && !right) slot = "slotWindowQuickTileLeft";
  else if (fullH && right && !left) slot = "slotWindowQuickTileRight";
  else if (fullW && top && !bottom) slot = "slotWindowQuickTileTop";
  else if (fullW && bottom && !top) slot = "slotWindowQuickTileBottom";
  else if (top && left) slot = "slotWindowQuickTileTopLeft";
  else if (top && right) slot = "slotWindowQuickTileTopRight";
  else if (bottom && left) slot = "slotWindowQuickTileBottomLeft";
  else if (bottom && right) slot = "slotWindowQuickTileBottomRight";
  if (!slot || typeof workspace[slot] !== "function") return;
  const active = workspace.activeWindow;
  workspace.activeWindow = w;
  workspace[slot]();
  if (active) workspace.activeWindow = active;
}

// Tiling needs the window's desktop showing on its screen (and not on all desktops): show it for the moment.
function withShown(o, desk, fn) {
  const back = workspace.currentDesktopForScreen(o);
  if (back !== desk) workspace.setCurrentDesktopForScreen(desk, o);
  fn();
  if (back !== desk) workspace.setCurrentDesktopForScreen(back, o);
}

// Snapping right after a move to another screen can land on the old screen, so windows that should be
// tiled are tiled again in a second pass once the moves have gone through.
let pendingTiles = [];
const retileTimer = timer(500, () => {
  for (const [w, rel, to] of pendingTiles) {
    if (w.deleted || (w.tile && w.output === to)) continue;
    withShown(to, w.onAllDesktops ? workspace.currentDesktopForScreen(to) : w.desktops[0], () => retile(w, rel, to));
  }
  pendingTiles = [];
});

function restore(saved) {
  pendingTiles = [];
  for (const w of workspace.windowList()) {
    const s = saved[w.internalId];
    if (!s || !managed(w)) continue;
    const to = screenNamed(s.output);
    if (!to) continue;
    const desktops = s.desktops ? s.desktops.map(id => workspace.desktops.find(d => d.id === id)).filter(Boolean) : [];
    place(w, to, { geometry: s.geometry, tile: s.tile, maximize: s.maximize, fullScreen: s.fullScreen,
                   desktops: desktops.length ? desktops : null });
    if (!s.desktops) w.onAllDesktops = true;
    if (s.tile) pendingTiles.push([w, s.tile, to]);
  }
  if (pendingTiles.length) { retileTimer.stop(); retileTimer.start(); }
}

// No saved layout for this set of screens: at least move windows that ended up on a screen showing another
// desktop (invisible) to the screen pinned to their desktop.
function rescueStranded(screenOf) {
  for (const w of workspace.windowList()) {
    if (!managed(w) || w.onAllDesktops || w.desktops.length !== 1) continue;
    const to = screenOf.get(w.desktops[0]);
    if (to && w.output !== to) place(w, to, {});
  }
}

// ---- Screen changes ---------------------------------------------------------------------------------------

const pinTimers = PIN_DELAYS.filter(ms => ms > 0).map(ms => timer(ms, pinScreens));
const restoreTimer = timer(RESTORE_DELAY, () => {
  const saved = layouts[screenKey()];
  if (saved) restore(saved);
  rescueStranded(pinScreens());
  settling = false;
  capture();
});

function onScreens() {
  const present = new Set(workspace.screens.map(o => o.name));
  const changed = present.size !== seen.size || [...present].some(n => !seen.has(n));
  seen = present;
  if (!changed) return;
  settling = true;
  captureTimer.stop();
  pinScreens();
  for (const t of pinTimers) { t.stop(); t.start(); }
  restoreTimer.stop();
  restoreTimer.start();
  // Optional helper (bin/panel-pager-toggle): adjusts the primary panel for docked vs. laptop-only.
  // Does nothing if the user unit is not installed.
  callDBus("org.freedesktop.systemd1", "/org/freedesktop/systemd1", "org.freedesktop.systemd1.Manager",
           "StartUnit", "panel-pager-toggle.service", "replace");
}

workspace.windowList().forEach(watch);
workspace.windowAdded.connect(w => { watch(w); captureSoon(); });
workspace.windowRemoved.connect(captureSoon);
workspace.screensChanged.connect(onScreens);
workspace.desktopsChanged.connect(() => { seen = new Set(); onScreens(); });
onScreens();
