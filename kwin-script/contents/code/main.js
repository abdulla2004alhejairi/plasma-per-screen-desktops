// Screen Desktops: pins each screen to its own virtual desktop when KWin's per-output virtual desktops are on.
//
// MAP: output name -> virtual desktop number (1-based, by position). Find your output names with
// `kscreen-doctor -o`. Screens not listed get desktops in the order KWin lists them (1, 2, 3, ...).
const MAP = {
  // "eDP-1": 1,
  // "HDMI-A-1": 2,
  // "DP-1": 3,
};

// Every screen is set again whenever a screen appears or goes away (login, dock, unplug): KWin reshuffles the
// other screens' desktops on any plug/unplug, and restores its own idea of a new screen's desktop a moment after it
// appears, so the mapping is applied a few times after the change. Switching by hand in between is left alone.
const DELAYS = [0, 400, 1200, 2500];
let seen = new Set();

function desktopFor(output, index) {
  const n = MAP[output.name] || index + 1;
  return workspace.desktops[n - 1] || null;
}

function pin(names) {
  workspace.screens.forEach((o, i) => {
    if (!names.has(o.name)) return;
    const d = desktopFor(o, i);
    if (d && workspace.currentDesktopForScreen(o) !== d) workspace.setCurrentDesktopForScreen(d, o);
  });
}

function schedule(names) {
  for (const ms of DELAYS) {
    if (ms === 0) { pin(names); continue; }
    const t = new QTimer();
    t.singleShot = true;
    t.interval = ms;
    t.timeout.connect(() => pin(names));
    t.start();
  }
}

function onScreens() {
  const present = new Set(workspace.screens.map(o => o.name));
  const changed = present.size !== seen.size || [...present].some(n => !seen.has(n));
  seen = present;
  if (!changed) return;
  schedule(present);
  // Optional helper (bin/panel-pager-toggle): adjusts the primary panel for docked vs. laptop-only.
  // Does nothing if the user unit is not installed.
  callDBus("org.freedesktop.systemd1", "/org/freedesktop/systemd1", "org.freedesktop.systemd1.Manager",
           "StartUnit", "panel-pager-toggle.service", "replace");
}

workspace.screensChanged.connect(onScreens);
workspace.desktopsChanged.connect(() => { seen = new Set(); onScreens(); });
onScreens();
