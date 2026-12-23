#!/bin/zsh
# install.sh <drop-token>: sets up the Photo Dump watcher on this Mac (safe to run again).
#   - saves the drop token in the login Keychain (service "photo-drop-token")
#   - copies photo-drop.sh and exif_helper.py to ~/Library/Application Support/photo-drop/
#   - makes Photo Dump/Web and Photo Dump/Print if missing
#   - loads the launchd agent com.stuartsingleton.photo-drop
# Uninstall: launchctl bootout gui/$(id -u)/com.stuartsingleton.photo-drop; rm ~/Library/LaunchAgents/com.stuartsingleton.photo-drop.plist
set -e
here=${0:A:h}
[[ -n "${1:-}" ]] && security add-generic-password -a "$USER" -s photo-drop-token -w "$1" -U
security find-generic-password -s photo-drop-token -w >/dev/null || { echo "Pass the drop token: ./install.sh <token>"; exit 1; }
app="$HOME/Library/Application Support/photo-drop"
mkdir -p "$app" "$HOME/Downloads/AI Projects/Photo Dump/Web" "$HOME/Downloads/AI Projects/Photo Dump/Print"
cp "$here/photo-drop.sh" "$app/photo-drop.sh"; chmod +x "$app/photo-drop.sh"
cp "$here/exif_helper.py" "$app/"
# ~/Downloads is privacy-protected, so launchd can't let a bare shell script read it. A tiny
# background app runs the script instead; macOS asks once to let "Photo Drop" use Downloads (Allow).
rm -rf "$app/Photo Drop.app"
osacompile -o "$app/Photo Drop.app" -e 'do shell script "/bin/zsh \"$HOME/Library/Application Support/photo-drop/photo-drop.sh\""'
defaults write "$app/Photo Drop.app/Contents/Info" LSUIElement -bool true
defaults write "$app/Photo Drop.app/Contents/Info" CFBundleIdentifier com.stuartsingleton.photo-drop
codesign --force --sign - "$app/Photo Drop.app" 2>/dev/null || true
plist="$HOME/Library/LaunchAgents/com.stuartsingleton.photo-drop.plist"
sed "s|__HOME__|$HOME|g" "$here/com.stuartsingleton.photo-drop.plist" > "$plist"
launchctl bootout "gui/$(id -u)/com.stuartsingleton.photo-drop" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$plist"
echo "Photo drop watcher installed. Log: ~/Downloads/AI Projects/Photo Dump/_drop-log.txt"
