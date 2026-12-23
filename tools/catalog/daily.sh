#!/bin/bash
# The catalog's daily run on the MacBook (launchd: com.stuartsingleton.catalog, 5:10 AM CT, or at the next wake).
# Reads Instagram, the reel queue, the feed folders, Bluesky and the site code; writes only to the private catalog.
# It never posts, rates, publishes or deletes. Nothing is sent when nothing changed, to go easy on the database.
# Stop: launchctl bootout gui/$(id -u)/com.stuartsingleton.catalog
cd "$(dirname "$0")" || exit 1
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
exec >> daily.log 2>&1
echo "=== $(date '+%F %T')"
bad=0
/bin/zsh "$HOME/Downloads/AI Projects/Photography/_instagram/posted_tracker/run.sh" > tracker.log 2>&1 || { echo "Instagram refresh failed: $(tail -1 tracker.log)"; bad=1; }
./venv/bin/python catalog.py sync || bad=1
./venv/bin/python learn.py || bad=1
./venv/bin/python catalog.py pairs || bad=1
tail -400 daily.log > daily.tmp && cat daily.tmp > daily.log && rm daily.tmp
[ $bad = 0 ] || /usr/bin/osascript -e 'display notification "See daily.log in claude-scratch/catalog" with title "Catalog update had a problem"'
echo "exit=$bad"
