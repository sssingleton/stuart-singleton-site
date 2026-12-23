#!/usr/bin/env python3
"""Read camera model and capture time from JPEG EXIF. Read-only, standard library.

  exif_helper.py FILE            prints  model<TAB>capture time in UTC (what photo-drop.sh expects)
  exif_helper.py --list FOLDER   prints a TSV for every JPEG under FOLDER, to stdout only

DateTimeOriginal is the capture time. DateTime (0x0132) is the export time, so it is never used.
With no offset in the file, the time is read in this computer's time zone, as Spotlight does.
"""
import datetime
import os
import struct
import sys

HEAD = 1 << 20  # EXIF and the size marker sit near the start; never load a whole master


def parse(data):
    out = {"model": "", "taken": "", "offset": "", "w": "", "h": ""}
    if data[:2] != b"\xff\xd8":
        return out
    pos = 2
    while pos + 4 <= len(data):
        if data[pos] != 0xFF:
            break
        marker = data[pos + 1]
        if marker == 0xFF:
            pos += 1
            continue
        if marker in (0xDA, 0xD9):
            break
        size = struct.unpack(">H", data[pos + 2:pos + 4])[0]
        body = data[pos + 4:pos + 2 + size]
        if marker == 0xE1 and body[:6] == b"Exif\0\0" and not out["taken"]:
            try:
                tiff(body[6:], out)
            except (struct.error, KeyError, IndexError):
                pass
        elif 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC) and len(body) >= 5:
            out["h"], out["w"] = struct.unpack(">HH", body[1:5])
            break
        pos += 2 + size
    return out


def tiff(t, out):
    e = {b"II": "<", b"MM": ">"}[t[:2]]

    def ifd(off):
        tags = {}
        for i in range(struct.unpack(e + "H", t[off:off + 2])[0]):
            p = off + 2 + i * 12
            tag, kind, count = struct.unpack(e + "HHI", t[p:p + 8])
            if kind == 2:
                start = p + 8 if count <= 4 else struct.unpack(e + "I", t[p + 8:p + 12])[0]
                tags[tag] = t[start:start + count].split(b"\0")[0].decode("ascii", "replace").strip()
            elif kind == 4:
                tags[tag] = struct.unpack(e + "I", t[p + 8:p + 12])[0]
        return tags

    first = ifd(struct.unpack(e + "I", t[4:8])[0])
    out["model"] = " ".join(str(first.get(0x0110, "")).split())
    if 0x8769 in first:
        exif = ifd(first[0x8769])
        out["taken"], out["offset"] = exif.get(0x9003, ""), exif.get(0x9011, "")


def utc(taken, offset):
    try:
        when = datetime.datetime.strptime(taken[:19], "%Y:%m:%d %H:%M:%S")
        if offset:
            when = datetime.datetime.strptime(taken[:19] + offset.replace(":", ""), "%Y:%m:%d %H:%M:%S%z")
        return when.astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except (ValueError, OverflowError, OSError):
        return ""


def read(path):
    with open(path, "rb") as f:
        return parse(f.read(HEAD))


def main(argv):
    if len(argv) == 2 and argv[0] == "--list":
        print("path\tbytes\twidth\theight\tmodel\ttaken_local\toffset\ttaken_utc")
        for folder, dirs, names in os.walk(argv[1]):
            dirs.sort()
            for name in sorted(names):
                if name.startswith(".") or not name.lower().endswith((".jpg", ".jpeg")):
                    continue
                path = os.path.join(folder, name)
                try:
                    x, size = read(path), os.path.getsize(path)
                except OSError as err:
                    print("could not read %s: %s" % (path, err), file=sys.stderr)
                    continue
                print("\t".join(str(v) for v in (os.path.relpath(path, argv[1]), size, x["w"], x["h"], x["model"],
                                                 x["taken"], x["offset"], utc(x["taken"], x["offset"]))))
        return 0
    if len(argv) != 1:
        print(__doc__, file=sys.stderr)
        return 2
    x = read(argv[0])
    print("%s\t%s" % (x["model"], utc(x["taken"], x["offset"])))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
