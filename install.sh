#!/bin/bash
# Installs the KWin script and (unless --no-panel) the panel helper for the current user.
set -euo pipefail
cd "$(dirname "$0")"

if ! qdbus6 org.kde.KWin /KWin >/dev/null 2>&1; then
  echo "KWin isn't reachable on D-Bus. Run this from inside your Plasma session (not a TTY or SSH session)." >&2
  exit 1
fi

kwriteconfig6 --file kwinrc --group Windows --key PerOutputVirtualDesktops true
if kpackagetool6 --type KWin/Script --show screen-desktops >/dev/null 2>&1; then
  kpackagetool6 --type KWin/Script --upgrade kwin-script
else
  kpackagetool6 --type KWin/Script --install kwin-script
fi
kwriteconfig6 --file kwinrc --group Plugins --key screen-desktopsEnabled true

if [ "${1:-}" != "--no-panel" ]; then
  install -Dm755 bin/panel-pager-toggle "$HOME/.local/bin/panel-pager-toggle"
  install -Dm644 systemd/panel-pager-toggle.service "$HOME/.config/systemd/user/panel-pager-toggle.service"
  systemctl --user daemon-reload
fi

# Every screen needs a desktop of its own: add desktops at the end if there are fewer than the number of
# connected screens, or than the highest desktop number in the mapping.
screens=$({ kscreen-doctor -j 2>/dev/null || true; } | python3 -c 'import json,sys
try: print(sum(1 for o in json.load(sys.stdin).get("outputs", []) if o.get("connected") and o.get("enabled")))
except Exception: print(0)')
need=${screens:-0}
map=$(kreadconfig6 --file kwinrc --group Script-screen-desktops --key Map || true)
for n in $(grep -oP '=\s*\K[0-9]+' <<<"$map" || true); do if [ "$n" -gt "$need" ]; then need=$n; fi; done
have=$(qdbus6 org.kde.KWin /VirtualDesktopManager org.kde.KWin.VirtualDesktopManager.count 2>/dev/null || echo 0)
if [[ "$have" =~ ^[0-9]+$ ]] && [ "$have" -gt 0 ] && [ "$need" -gt "$have" ]; then
  for ((i = have + 1; i <= need; i++)); do
    qdbus6 org.kde.KWin /VirtualDesktopManager org.kde.KWin.VirtualDesktopManager.createDesktop "$((i - 1))" "Desktop $i" >/dev/null
  done
  echo "Added $((need - have)) virtual desktop(s): now $need, one per screen."
fi

qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript screen-desktops >/dev/null 2>&1 || true
qdbus6 org.kde.KWin /KWin reconfigure
for _ in $(seq 20); do
  [ "$(qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded screen-desktops 2>/dev/null)" = true ] && break
  sleep 0.5
done
[ "$(qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded screen-desktops 2>/dev/null)" = true ] \
  || echo "Warning: KWin hasn't loaded the script yet; check System Settings > Window Management > KWin Scripts."
echo "Installed."
echo "Choose which screen gets which desktop (names from kscreen-doctor -o), then re-run this script:"
echo "  kwriteconfig6 --file kwinrc --group Script-screen-desktops --key Map \"eDP-1=1,HDMI-A-1=2\""
echo "If screens don't get separate desktops yet, log out and back in once."
