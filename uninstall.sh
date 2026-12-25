#!/bin/bash
set -uo pipefail
kwriteconfig6 --file kwinrc --group Plugins --key screen-desktopsEnabled false
kpackagetool6 --type KWin/Script --remove screen-desktops
rm -f "$HOME/.local/bin/panel-pager-toggle" "$HOME/.config/systemd/user/panel-pager-toggle.service"
systemctl --user daemon-reload
qdbus6 org.kde.KWin /KWin reconfigure
echo "Removed. If the desktop switcher is missing from your panel, add it back: right-click the panel > Add Widgets > Pager."
echo "Per-output virtual desktops are still on; turn off with:"
echo "  kwriteconfig6 --file kwinrc --group Windows --key PerOutputVirtualDesktops false && qdbus6 org.kde.KWin /KWin reconfigure"
