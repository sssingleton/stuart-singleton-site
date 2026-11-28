#!/bin/zsh
# photo-drop.sh: sends new photos from the MacBook Photo Dump to stuartsingleton.com as HIDDEN drafts.
#
#   Photo Dump/Web/    -> hidden draft on the site
#   Photo Dump/Print/  -> hidden draft on the site, marked for sale (print sizes still follow resolution)
#
# For each JPG/PNG/HEIC/TIFF sitting directly in those folders (and not touched for 30 s, so a
# Lightroom export in progress is left alone):
#   1. sips makes a 2048px JPEG web preview (same size the Bulk Upload makes)
#   2. the full-size export goes along as the print master (HEIC/TIFF converted to a q95 JPEG first)
#   3. both go to the photo-drop-intake edge function with the drop token from the Keychain
#   4. on success the file moves to "<folder>/Sent to site/<date>/" and a line goes in Photo Dump/_drop-log.txt
# Nothing is deleted, nothing goes public. Title, description, place and smart tags fill in on the
# site within a few minutes; Stuart publishes from the Drop inbox in /mr.manager.
#
# How it runs (Stuart's choice, 2026-11-28): ON REQUEST. Stuart tells Claude "I dropped photos";
# Claude runs this once on the MacBook (Remote Control session):  zsh tools/photo-drop/photo-drop.sh
# Token comes from $PHOTO_DROP_TOKEN or the Keychain (service photo-drop-token).
# Optional: install.sh sets up a launchd watcher that runs it automatically instead.

set -u
DUMP="$HOME/Downloads/AI Projects/Photo Dump"
URL="https://zbcdeglxwrappriwpxwt.supabase.co/functions/v1/photo-drop-intake"
LOG="$DUMP/_drop-log.txt"
LOCK="/tmp/photo-drop.lock"
TOKEN=${PHOTO_DROP_TOKEN:-$(security find-generic-password -s photo-drop-token -w 2>/dev/null)}

log() { print -r -- "$(date '+%Y-%m-%d %H:%M:%S')  $*" >> "$LOG"; }

[[ -z "$TOKEN" ]] && { log "ERROR no photo-drop-token in the Keychain; run install.sh again"; exit 1; }
# one run at a time (launchd can fire again while a big batch uploads)
if ! mkdir "$LOCK" 2>/dev/null; then
  # stale lock older than 30 min? take it over
  if [[ -n $(find "$LOCK" -maxdepth 0 -mmin +30 2>/dev/null) ]]; then rmdir "$LOCK"; mkdir "$LOCK" || exit 0; else exit 0; fi
fi
trap 'rm -rf "$TMP"; rmdir "$LOCK" 2>/dev/null' EXIT
TMP=$(mktemp -d /tmp/photo-drop.XXXXXX)
setopt null_glob nocaseglob

dim() { sips -g "$1" "$2" 2>/dev/null | awk -v k="$1:" '$1==k{print $2}'; }

for folder in Web Print; do
  dir="$DUMP/$folder"
  [[ -d "$dir" ]] || continue
  kind=${folder:l}
  for f in "$dir"/*.(jpg|jpeg|png|heic|tif|tiff); do
    [[ -f "$f" ]] || continue
    # still being written?
    age=$(( $(date +%s) - $(stat -f %m "$f") ))
    (( age < 30 )) && continue
    name=${f:t}
    ext=${name:e:l}

    # print master: the export itself, or a q95 JPEG of it for HEIC/TIFF
    master="$f"
    if [[ $ext == heic || $ext == tif || $ext == tiff ]]; then
      master="$TMP/${name:r}.jpg"
      sips -s format jpeg -s formatOptions 95 "$f" --out "$master" >/dev/null 2>&1 || { log "SKIP $folder/$name: could not convert"; continue; }
    fi
    mw=$(dim pixelWidth "$master"); mh=$(dim pixelHeight "$master")
    [[ -z "$mw" || -z "$mh" ]] && { log "SKIP $folder/$name: not an image sips can read"; continue; }

    # 2048px web preview
    preview="$TMP/preview.jpg"
    rm -f "$preview"
    if (( mw > 2048 || mh > 2048 )) || [[ $ext != jpg && $ext != jpeg ]]; then
      sips -s format jpeg -s formatOptions 85 -Z 2048 "$master" --out "$preview" >/dev/null 2>&1
    else
      cp "$master" "$preview"
    fi
    pw=$(dim pixelWidth "$preview"); ph=$(dim pixelHeight "$preview")

    sha=$(shasum -a 256 "$master" | awk '{print $1}')
    model=$(mdls -raw -name kMDItemAcquisitionModel "$f" 2>/dev/null); [[ $model == "(null)" ]] && model=""
    taken=$(mdls -raw -name kMDItemContentCreationDate "$f" 2>/dev/null); [[ $taken == "(null)" ]] && taken=""
    taken=${taken/ +0000/Z}; taken=${taken/ /T}

    args=(-sS --max-time 600 -H "x-drop-token: $TOKEN"
      -F "preview=@$preview;type=image/jpeg"
      --form-string "folder=$kind" --form-string "filename=$name" --form-string "sha256=$sha"
      --form-string "w=$pw" --form-string "h=$ph" --form-string "mw=$mw" --form-string "mh=$mh"
      --form-string "camera_model=$model" --form-string "taken_at=$taken")
    (( mw >= 2400 || mh >= 2400 )) && args+=(-F "master=@$master;type=image/jpeg")

    resp=$(curl "${args[@]}" -w '\n%{http_code}' "$URL" 2>&1)
    code=${resp##*$'\n'}; body=${resp%$'\n'*}
    if [[ $code == 200 ]]; then
      dest="$dir/Sent to site/$(date +%Y-%m-%d)"
      mkdir -p "$dest"
      mv -n "$f" "$dest/"
      if [[ $body == *duplicate* ]]; then log "DUPLICATE $folder/$name already on the site ($body)"; else log "SENT $folder/$name -> draft $body"; fi
    else
      log "FAILED $folder/$name (HTTP $code) ${body[1,200]}; will retry next run"
    fi
  done
done
