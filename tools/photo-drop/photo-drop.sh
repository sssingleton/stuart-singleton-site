#!/bin/zsh
# photo-drop.sh: sends new photos to stuartsingleton.com as HIDDEN drafts.
#
# Sources:
#   Print masters: /Volumes/Photography/01_Masters_Print on the Synology (since 2026-12-13; override with
#       $PHOTO_DROP_MASTER_DIR), falling back to Master Photo Files For Print on the Toshiba. READ-ONLY: files are never moved, renamed or touched. What has
#       been sent is tracked in ~/Library/Application Support/photo-drop/sent.tsv, so only new files go.
#       Subfolders included. Lands as a hidden draft, not for sale.
#   Photo Dump/Web/    (MacBook) -> hidden draft; sent files move to Web/Sent to site/<date>/
#   Photo Dump/Print/  (MacBook) -> hidden draft, not for sale; same move
#
# Per file: sips makes a 2048px JPEG preview; the full export goes along as the private print master
# (HEIC/TIFF converted to a q95 JPEG first). The site skips exact duplicates (SHA-256) and near
# duplicates of photos already on it (perceptual hash), and logs them instead.
# Location, camera and date are taken out of the public preview; the private master keeps them.
# Nothing is deleted, nothing goes public. Log: Photo Dump/_drop-log.txt
#
#   zsh photo-drop.sh             send everything new
#   zsh photo-drop.sh --dry-run   list what would be sent, send nothing
#   zsh photo-drop.sh --match-names   one-off: for every file in Master Photo Files For Print, tell
#       the site its filename + capture time IF it matches a photo already there (same bytes or
#       perceptual hash). Creates nothing, uploads no masters, ignores the ledger.
#       Log: Photo Dump/_name-match-log.txt
#
# How it runs (Stuart, 2026-11-28): ON REQUEST. Stuart says "I dropped photos"; Claude runs this on
# the MacBook in a Remote Control session. Token: $PHOTO_DROP_TOKEN or Keychain service photo-drop-token.
# Optional: install.sh sets up a launchd watcher instead.

set -u
DUMP="$HOME/Downloads/AI Projects/Photo Dump"
URL="https://zbcdeglxwrappriwpxwt.supabase.co/functions/v1/photo-drop-intake"
LOG="$DUMP/_drop-log.txt"
LOCK="/tmp/photo-drop.lock"
STATE="$HOME/Library/Application Support/photo-drop"
LEDGER="$STATE/sent.tsv"   # path <tab> size <tab> mtime <tab> result
DRY=0; [[ "${1:-}" == "--dry-run" ]] && DRY=1
MATCH=0; [[ "${1:-}" == "--match-names" ]] && MATCH=1
mkdir -p "$STATE"; touch "$LEDGER"
TOKEN=${PHOTO_DROP_TOKEN:-$(security find-generic-password -s photo-drop-token -w 2>/dev/null)}

log() { print -r -- "$(date '+%Y-%m-%d %H:%M:%S')  $*" >> "$LOG"; }

(( DRY == 0 )) && [[ -z "$TOKEN" ]] && { log "ERROR no photo-drop-token in the Keychain; run install.sh again"; exit 1; }
# one run at a time (launchd can fire again while a big batch uploads)
if ! mkdir "$LOCK" 2>/dev/null; then
  # stale lock older than 30 min? take it over
  if [[ -n $(find "$LOCK" -maxdepth 0 -mmin +30 2>/dev/null) ]]; then rmdir "$LOCK"; mkdir "$LOCK" || exit 0; else exit 0; fi
fi
trap 'rm -rf "$TMP"; rmdir "$LOCK" 2>/dev/null' EXIT
TMP=$(mktemp -d /tmp/photo-drop.XXXXXX)
setopt null_glob nocaseglob

dim() { sips -g "$1" "$2" 2>/dev/null | awk -v k="$1:" '$1==k{print $2}'; }

# the print masters folder: $PHOTO_DROP_MASTER_DIR if set, else the Synology share (Stuart, 2026-12-13),
# else the old Toshiba folder on whichever external drive is plugged in
MASTER_DIR=""
[[ -n "${PHOTO_DROP_MASTER_DIR:-}" && -d "$PHOTO_DROP_MASTER_DIR" ]] && MASTER_DIR="$PHOTO_DROP_MASTER_DIR"
[[ -z "$MASTER_DIR" ]] && for d in /Volumes/Photography/01_Masters_Print(N/) /Volumes/*/"Master Photo Files For Print"(N/) /Volumes/*/*/"Master Photo Files For Print"(N/); do MASTER_DIR="$d"; break; done
[[ -z "$MASTER_DIR" ]] && log "NOTE no print masters folder found (Synology /Volumes/Photography not mounted, Toshiba not plugged in?)"

typeset -A SENT
# keyed by file name + size, not path: the same export copied to another drive (Toshiba -> Synology)
# keeps its name and bytes but gets a new path and mtime, and must not be sent again
while IFS=$'\t' read -r lp ls lm lr; do k="${lp:t}|$ls"; SENT[$k]=1; done < "$LEDGER"
newcount=0

queue=()   # entries: kind<TAB>mode<TAB>path   mode = move | keep
[[ -d "$DUMP/Web" ]] && for f in "$DUMP/Web"/*.(jpg|jpeg|png|heic|tif|tiff)(N.); do queue+=("web	move	$f"); done
[[ -d "$DUMP/Print" ]] && for f in "$DUMP/Print"/*.(jpg|jpeg|png|heic|tif|tiff)(N.); do queue+=("print	move	$f"); done
[[ -n "$MASTER_DIR" ]] && for f in "$MASTER_DIR"/**/*.(jpg|jpeg|png|heic|tif|tiff)(N.); do
  [[ "$f" == */.* ]] && continue   # skip ._ AppleDouble files and hidden folders
  queue+=("print	keep	$f")
done

for entry in "${queue[@]}"; do
  kind=${entry%%	*}; rest=${entry#*	}; mode=${rest%%	*}; f=${rest#*	}
  [[ -f "$f" ]] || continue
  fsize=$(stat -f %z "$f"); fmtime=$(stat -f %m "$f")
  k="${f:t}|$fsize"   # build the key first: a bare | inside the subscript is not a literal
  (( MATCH )) && [[ $mode != keep ]] && continue   # name matching only looks at the master folder
  (( MATCH == 0 )) && [[ $mode == keep && -n "${SENT[$k]:-}" ]] && continue
  # still being written?
  (( $(date +%s) - fmtime < 30 )) && continue
  newcount=$((newcount + 1))
  if (( DRY )); then print -r -- "would send ($kind): $f"; continue; fi
  folder=${${f:h}:t}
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

  # sips fills the missing part of a cut-off JPEG with gray and carries on, so check the file is whole first
  [[ $ext != jpg && $ext != jpeg ]] || python3 "${0:A:h}/exif_helper.py" --strip "$master" /dev/null 2>/dev/null || { log "SKIP $folder/$name: the file is cut off or not a real JPEG"; continue; }

  # 2048px web preview
  preview="$TMP/preview.jpg"
  rm -f "$preview"
  if (( mw > 2048 || mh > 2048 )) || [[ $ext != jpg && $ext != jpeg ]]; then
    sips -s format jpeg -s formatOptions 85 -Z 2048 "$master" --out "$preview" >/dev/null 2>&1
  else
    cp "$master" "$preview"
  fi
  # the preview lands in a public folder, even for a hidden draft: take out location and camera data, or don't send it
  clean="$TMP/clean.jpg"
  rm -f "$clean"
  python3 "${0:A:h}/exif_helper.py" --strip "$preview" "$clean" 2>/dev/null && [[ -s "$clean" ]] || { log "SKIP $folder/$name: could not remove its location data"; continue; }
  preview="$clean"
  pw=$(dim pixelWidth "$preview"); ph=$(dim pixelHeight "$preview")

  sha=$(shasum -a 256 "$master" | awk '{print $1}')
  model=$(mdls -raw -name kMDItemAcquisitionModel "$f" 2>/dev/null); [[ $model == "(null)" ]] && model=""
  taken=$(mdls -raw -name kMDItemContentCreationDate "$f" 2>/dev/null); [[ $taken == "(null)" ]] && taken=""
  taken=${taken/ +0000/Z}; taken=${taken/ /T}
  [[ $taken == 1970-* ]] && taken=""   # the epoch means "unknown"
  # network shares have no Spotlight metadata: read the EXIF ourselves
  if [[ -z "$taken" || -z "$model" ]]; then
    if ex=$(python3 "${0:A:h}/exif_helper.py" "$master" 2>/dev/null); then
      [[ -z "$model" ]] && model=${ex%%	*}
      [[ -z "$taken" ]] && taken=${ex#*	}
    else
      log "NOTE $folder/$name: exif_helper.py is missing or failed"
    fi
    [[ -z "$taken" ]] && log "NOTE $folder/$name: no capture date, so a repeat can only be caught by its bytes or its look"
  fi

  # Nomo saves the phone's name as the camera, and the site has no plain iPhone group: file those under Nomo
  [[ ${model:l} == *iphone* ]] && model="NOMO ($model)"

  args=(-sS --max-time 600 -H "x-drop-token: $TOKEN"
    -F "preview=@$preview;type=image/jpeg"
    --form-string "folder=$kind" --form-string "filename=$name" --form-string "sha256=$sha"
    --form-string "w=$pw" --form-string "h=$ph" --form-string "mw=$mw" --form-string "mh=$mh"
    --form-string "camera_model=$model" --form-string "taken_at=$taken")
  if (( MATCH )); then
    args+=(--form-string "match_only=1")
  else
    (( mw >= 2400 || mh >= 2400 )) && args+=(-F "master=@$master;type=image/jpeg")
  fi

  resp=$(curl "${args[@]}" -w '\n%{http_code}' "$URL" 2>&1)
  code=${resp##*$'\n'}; body=${resp%$'\n'*}
  # Count server errors in a row. A photo that is too big or unreadable isn't server trouble.
  if [[ $code == 2* || $body == *"exceeded the maximum"* || $body == *"could not fingerprint"* ]]; then errs=0; else errs=$(( ${errs:-0} + 1 )); fi
  if (( MATCH )); then
    print -r -- "$(date '+%Y-%m-%d %H:%M:%S')  $code  $name  $taken  ${body[1,120]}" >> "$DUMP/_name-match-log.txt"
  elif [[ $code == 200 ]]; then
    if [[ $mode == move ]]; then
      dest="${f:h}/Sent to site/$(date +%Y-%m-%d)"
      mkdir -p "$dest"
      mv -n "$f" "$dest/"
    else
      # read-only source: remember it instead of moving it
      print -r -- "$f	$fsize	$fmtime	${body//	/ }" >> "$LEDGER"
    fi
    if [[ $body == *duplicate* ]]; then log "DUPLICATE $folder/$name already on the site ($body)"; else log "SENT $folder/$name -> draft $body"; fi
  else
    log "FAILED $folder/$name (HTTP $code) ${body[1,200]}; will retry next run"
  fi
  # Stop after 3, and pause between photos if asked, so a big batch can't stall the site's database.
  if (( ${errs:-0} >= 3 )); then log "STOPPED after 3 server errors in a row"; break; fi
  sleep ${PHOTO_DROP_PAUSE:-0}
done
(( DRY )) && print -r -- "$newcount new file(s) would be sent."
(( DRY )) || { (( newcount )) && log "RUN done, $newcount file(s) looked at"; }
