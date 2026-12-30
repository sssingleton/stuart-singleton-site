# Photo Dump → stuartsingleton.com

Drop or export a photo into one of these folders on the MacBook and it shows up on the site as a
**hidden draft** within a minute or two, already titled, described, placed and smart tagged:

| Folder | What happens |
|---|---|
| `~/Downloads/AI Projects/Photo Dump/Web/` | hidden draft |
| `~/Downloads/AI Projects/Photo Dump/Print/` | hidden draft, not for sale (set sale by hand in /mr.manager) |
| `Master Photo Files For Print/` on the Toshiba external drive (found under `/Volumes`) | hidden draft, not for sale. **Read-only**: files are never moved; what's been sent is tracked in `~/Library/Application Support/photo-drop/sent.tsv` |

Then open `/mr.manager` → **Drop Inbox** and press Publish (or "Publish all titled").
Nothing goes public on its own.

Sent files move to `<folder>/Sent to site/<date>/`. Every send, duplicate and failure is a line in
`Photo Dump/_drop-log.txt`. Exports over 2400px on the long edge also go up as the private print
master, same as the Bulk Upload. The same file twice is caught by its SHA-256, and a re-export of a photo already on the site is caught by its
perceptual hash; both are logged as DUPLICATE with the matching photo id (and whether it has a print master yet).
`zsh photo-drop.sh --dry-run` lists what would go without sending anything.

## Pieces
- `photo-drop.sh` makes the 2048px preview with `sips`, takes the location data out of it, reads camera + date from Spotlight, and posts to the
  `photo-drop-intake` edge function with the token from the Keychain (service `photo-drop-token`).
  Photos whose camera reads as an iPhone are filed under Nomo.
- `com.stuartsingleton.photo-drop.plist` runs it when Web/ or Print/ changes and every 5 minutes, through a
  small background app ("Photo Drop") so macOS can grant it access to Downloads once.
- Edge function `photo-drop-intake` (snapshot in `_edge_fn_snapshots/`) saves the hidden photo + assets,
  logs `photo_drops`, then pokes `auto-title-photos` and `smart-tag-photos`.

## On request (the default)
Stuart says "I dropped photos" (or similar). Claude runs `zsh photo-drop.sh` once on the MacBook in a
Remote Control session, then reports what landed in the Drop Inbox. No watcher needed. The first run stores
the token: `security add-generic-password -a "$USER" -s photo-drop-token -w <token> -U`.

## Optional automatic watcher

```
cd tools/photo-drop && ./install.sh <drop token>
```
Token: `select token from app_job_tokens where name = 'photo-drop'` (SQL editor). The first run asks to let
"Photo Drop" access the Downloads folder: Allow.

Uninstall: `launchctl bootout gui/$(id -u)/com.stuartsingleton.photo-drop && rm ~/Library/LaunchAgents/com.stuartsingleton.photo-drop.plist`
