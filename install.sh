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
echo "Installed. Make sure you have at least as many virtual desktops as screens (System Settings > Virtual Desktops)."
echo "Edit MAP in ~/.local/share/kwin/scripts/screen-desktops/contents/code/main.js to choose which screen gets which desktop."
