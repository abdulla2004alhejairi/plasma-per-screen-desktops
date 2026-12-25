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

// After a screen change KWin reshuffles the screens' desktops and moves windows around for ~2.5 s, so screen
// desktops are set again at each of PIN_DELAYS, and the window layout is restored at each of RESTORE_DELAYS (the
// first for a quick result, the last after KWin is done). Window changes aren't recorded until the last restore
// has finished, so KWin's shuffling never overwrites a saved layout.
const PIN_DELAYS = [0, 400, 1200, 2500];
const RESTORE_DELAYS = [1500, 2700];
const RETILE_DELAY = 500;
const CAPTURE_DEBOUNCE = 1000;

let seen = new Set();
let settling = false;
let lastKey = null;     // screen set before the current change
let currentKey = null;  // screen set after it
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
  if (typeof t.unmanage === "function") t.unmanage(w);
  if (w.tile) w.tile = null;  // quick tiles (half/quarter snaps) only let go this way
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
// desktops, drop those states, move it, and put the states back. KWin applies the new geometry a moment later,
// and drops it if the window is hidden again before then, so its desktops and tile are set in a second pass
// (finishLater) once the move has gone through.
function place(w, to, opts) {
  const desktops = opts.desktops || (w.onAllDesktops ? null : [...w.desktops]);
  const full = opts.fullScreen !== undefined ? opts.fullScreen : w.fullScreen;
  const max = opts.maximize !== undefined ? opts.maximize : w.maximizeMode;
  w.onAllDesktops = true;
  untile(w);
  if (w.fullScreen) w.fullScreen = false;
  if (w.maximizeMode) w.setMaximize(false, false);
  if (w.output !== to) workspace.sendClientToScreen(w, to);
  if (opts.geometry) w.frameGeometry = opts.geometry;
  else if (!onScreen(w, to)) w.frameGeometry = fitInto(w.frameGeometry, to.geometry);
  if (!opts.tile && max) setMaximize(w, max);
  if (full) w.fullScreen = true;
  finishLater(w, to, desktops, opts.tile || null);
}

function onScreen(w, o) {
  const g = w.frameGeometry, a = o.geometry, cx = g.x + g.width / 2, cy = g.y + g.height / 2;
  return cx >= a.x && cx < a.x + a.width && cy >= a.y && cy < a.y + a.height;
}

// The same place relative to another screen (a window on the left half of one screen goes to the left half of
// the other).
function scaleInto(g, from, to) {
  const sx = to.width / from.width, sy = to.height / from.height;
  return { x: to.x + (g.x - from.x) * sx, y: to.y + (g.y - from.y) * sy, width: g.width * sx, height: g.height * sy };
}

// Moving a window to another screen without a saved layout: keep its relative place and its snap.
function moveKeeping(w, to, desktops) {
  const from = w.output;
  const opts = { desktops };
  if (w.tile) opts.tile = rect(w.tile.relativeGeometry);
  if (from && from !== to && onScreen(w, from)) opts.geometry = scaleInto(w.frameGeometry, from.geometry, to.geometry);
  place(w, to, opts);
}

// Same size (at most the screen's), moved inside the screen.
function fitInto(g, a) {
  const width = Math.min(g.width, a.width), height = Math.min(g.height, a.height);
  return { x: Math.min(Math.max(g.x, a.x), a.x + a.width - width), y: Math.min(Math.max(g.y, a.y), a.y + a.height - height),
           width, height };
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

// Second pass after moves: put windows back on their desktops, then snap the ones that should be tiled (snapping
// right after a move to another screen can land on the old screen, and needs the window off "all desktops").
let pending = [];
const finishTimer = timer(RETILE_DELAY, () => {
  const batch = pending;
  pending = [];
  for (const p of batch) {
    if (p.w.deleted) continue;
    if (p.desktops) p.w.desktops = p.desktops;
    if (p.tile && !(p.w.tile && p.w.output === p.to)) {
      withShown(p.to, p.w.onAllDesktops ? workspace.currentDesktopForScreen(p.to) : p.w.desktops[0],
                () => retile(p.w, p.tile, p.to));
    }
  }
});

function finishLater(w, to, desktops, tile) {
  pending = pending.filter(p => p.w !== w);
  pending.push({ w, to, desktops, tile });
  finishTimer.stop();
  finishTimer.start();
}

function sameDesktops(w, ids) {
  if (!ids) return w.onAllDesktops;
  return !w.onAllDesktops && w.desktops.length === ids.length && w.desktops.every(d => ids.includes(d.id));
}

function matches(w, s, to) {
  const g = w.frameGeometry, t = w.tile ? w.tile.relativeGeometry : null;
  const sameTile = s.tile ? !!t && near(t.x, s.tile.x) && near(t.y, s.tile.y) && near(t.width, s.tile.width) && near(t.height, s.tile.height)
                          : !t;
  return w.output === to && sameDesktops(w, s.desktops) && sameTile && w.maximizeMode === s.maximize &&
         w.fullScreen === s.fullScreen &&
         (s.tile || s.maximize || s.fullScreen ||
          (Math.abs(g.x - s.geometry.x) < 2 && Math.abs(g.y - s.geometry.y) < 2 &&
           Math.abs(g.width - s.geometry.width) < 2 && Math.abs(g.height - s.geometry.height) < 2));
}

function desktopsById(ids) {
  const ds = (ids || []).map(id => workspace.desktops.find(d => d.id === id)).filter(Boolean);
  return ds.length ? ds : null;
}

function restore(saved) {
  for (const w of workspace.windowList()) {
    const s = saved[w.internalId];
    if (!s || !managed(w)) continue;
    const to = screenNamed(s.output);
    if (!to || matches(w, s, to)) continue;
    const desktops = s.desktops ? s.desktops.map(id => workspace.desktops.find(d => d.id === id)).filter(Boolean) : [];
    place(w, to, { geometry: s.geometry, tile: s.tile, maximize: s.maximize, fullScreen: s.fullScreen,
                   desktops: desktops.length ? desktops : null });
  }
}

// First time with this set of screens: keep each window on the desktops it had before the change (KWin changes
// them when it moves windows off a screen that went away), on the screen pinned to that desktop if there is one.
function keepDesktops(prev, screenOf) {
  for (const w of workspace.windowList()) {
    const s = prev[w.internalId];
    if (!s || !managed(w) || !s.desktops || sameDesktops(w, s.desktops)) continue;
    const ds = desktopsById(s.desktops);
    if (!ds) continue;
    const to = (ds.length === 1 && screenOf.get(ds[0])) || w.output;
    moveKeeping(w, to, ds);
  }
}

// Windows the saved layout doesn't cover (or with no saved layout): move a window that ended up on a screen
// showing another desktop (invisible) to the screen pinned to its desktop, pull one left outside every screen
// back onto its screen, and re-maximize a maximized one that kept another screen's size (KWin doesn't resize
// hidden windows).
function rescueStranded(screenOf) {
  for (const w of workspace.windowList()) {
    if (!managed(w) || !w.output) continue;
    const to = (!w.onAllDesktops && w.desktops.length === 1 && screenOf.get(w.desktops[0])) || w.output;
    if (w.output !== to || !onScreen(w, to)) moveKeeping(w, to, null);
    else if (wrongMaximize(w)) place(w, to, {});
  }
}

function wrongMaximize(w) {
  if (w.maximizeMode !== 3 || w.fullScreen) return false;
  const desk = w.onAllDesktops ? workspace.currentDesktopForScreen(w.output) : w.desktops[0];
  const a = workspace.clientArea(KWin.MaximizeArea, w.output, desk), g = w.frameGeometry;
  return Math.abs(g.width - a.width) > 2 || Math.abs(g.height - a.height) > 2 ||
         Math.abs(g.x - a.x) > 2 || Math.abs(g.y - a.y) > 2;
}

// ---- Screen changes ---------------------------------------------------------------------------------------

const pinTimers = PIN_DELAYS.filter(ms => ms > 0).map(ms => timer(ms, pinScreens));
const restoreTimers = RESTORE_DELAYS.map(ms => timer(ms, () => {
  const screenOf = pinScreens();
  const saved = layouts[screenKey()];
  if (saved) restore(saved);
  else if (lastKey && layouts[lastKey]) keepDesktops(layouts[lastKey], screenOf);
  rescueStranded(screenOf);
}));
// Recording resumes once the last restore and its re-tiling have gone through.
const settleTimer = timer(RESTORE_DELAYS[RESTORE_DELAYS.length - 1] + RETILE_DELAY + 300, () => {
  settling = false;
  capture();
});

function onScreens() {
  const present = new Set(workspace.screens.map(o => o.name));
  const changed = present.size !== seen.size || [...present].some(n => !seen.has(n));
  seen = present;
  if (!changed) return;
  if (!settling) lastKey = currentKey;  // the screen set the saved layout belongs to, before this burst
  currentKey = screenKey();
  settling = true;
  captureTimer.stop();
  pinScreens();
  for (const t of [...pinTimers, ...restoreTimers, settleTimer]) { t.stop(); t.start(); }
  // Optional helper (bin/panel-pager-toggle): adjusts the primary panel for docked vs. laptop-only.
  // Does nothing if the user unit is not installed.
  callDBus("org.freedesktop.systemd1", "/org/freedesktop/systemd1", "org.freedesktop.systemd1.Manager",
           "StartUnit", "panel-pager-toggle.service", "replace");
}

if (typeof workspace.setCurrentDesktopForScreen !== "function" || typeof workspace.currentDesktopForScreen !== "function") {
  print("screen-desktops: this KWin has no per-output virtual desktops; the script does nothing.");
} else {
  workspace.windowList().forEach(watch);
  workspace.windowAdded.connect(w => { watch(w); captureSoon(); });
  workspace.windowRemoved.connect(captureSoon);
  workspace.screensChanged.connect(onScreens);
  workspace.desktopsChanged.connect(() => { seen = new Set(); onScreens(); });
  onScreens();
}
