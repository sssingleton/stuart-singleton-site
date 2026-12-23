#!/bin/bash
# launchd (com.stuartsingleton.catalog) runs this when a queue, feed folder or photo drop log changes, and once a day at
# 5:10 AM CT for Instagram and the site, which can't announce anything. See update.py. It never posts, rates, publishes or deletes.
# Stop: launchctl bootout gui/$(id -u)/com.stuartsingleton.catalog
cd "$(dirname "$0")" || exit 1
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin
exec >> update.log 2>&1
echo "=== $(date '+%F %T')"
./venv/bin/python update.py; bad=$?
tail -400 update.log > update.tmp && cat update.tmp > update.log && rm update.tmp
[ $bad = 0 ] || /usr/bin/osascript -e 'display notification "See update.log in claude-scratch/catalog" with title "Catalog update had a problem"'
echo "exit=$bad"
