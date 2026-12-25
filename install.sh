#!/bin/bash
# Installs the KWin script and (unless --no-panel) the panel helper for the current user.
set -euo pipefail
cd "$(dirname "$0")"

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

qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.unloadScript screen-desktops >/dev/null 2>&1 || true
qdbus6 org.kde.KWin /KWin reconfigure
for _ in $(seq 20); do
  [ "$(qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded screen-desktops 2>/dev/null)" = true ] && break
  sleep 0.5
done
[ "$(qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded screen-desktops 2>/dev/null)" = true ] \
  || echo "Warning: KWin hasn't loaded the script yet; check System Settings > Window Management > KWin Scripts."
desktops=$(kreadconfig6 --file kwinrc --group Desktops --key Number --default 1)
screens=$(kscreen-doctor -o 2>/dev/null | sed 's/\x1b\[[0-9;]*m//g' | grep -c '^Output:' || true)
echo "Installed."
if [ "${screens:-0}" -gt "$desktops" ]; then
  echo "Warning: $screens screens but only $desktops virtual desktop(s). Add more in System Settings > Virtual Desktops."
fi
echo "Choose which screen gets which desktop (names from kscreen-doctor -o), then re-run this script:"
echo "  kwriteconfig6 --file kwinrc --group Script-screen-desktops --key Map \"eDP-1=1,HDMI-A-1=2\""
echo "If screens don't get separate desktops yet, log out and back in once."
