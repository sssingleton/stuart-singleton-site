#!/usr/bin/env python3
"""Read camera model and capture time from JPEG EXIF, and clean public copies. Standard library.

  exif_helper.py FILE            prints  model<TAB>capture time in UTC (what photo-drop.sh expects)
  exif_helper.py --list FOLDER   prints a TSV for every JPEG under FOLDER, to stdout only
  exif_helper.py --strip IN OUT  writes a copy of the JPEG with no location, camera, date or other private
                                 data. Keeps the pixels, the color profile and the rotation.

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


def rotation(exif):
    """The EXIF orientation (1 to 8), or 1 when there is none."""
    t = exif[6:]
    try:
        e = {b"II": "<", b"MM": ">"}[t[:2]]
        off = struct.unpack(e + "I", t[4:8])[0]
        for i in range(struct.unpack(e + "H", t[off:off + 2])[0]):
            p = off + 2 + i * 12
            if struct.unpack(e + "H", t[p:p + 2])[0] == 0x0112:
                value = struct.unpack(e + "H", t[p + 8:p + 10])[0]
                return value if 1 <= value <= 8 else 1
    except (struct.error, KeyError):
        pass
    return 1


def strip(data):
    """The JPEG with only what is needed to draw it. Raises ValueError if it can't be read to the end."""
    if data[:2] != b"\xff\xd8":
        raise ValueError("not a JPEG")
    out, turn, pos = [], 1, 2
    while True:
        if pos + 2 > len(data) or data[pos] != 0xFF:
            raise ValueError("broken JPEG")
        marker = data[pos + 1]
        if marker == 0xFF:
            pos += 1
            continue
        if marker == 0xD9:  # anything after the end (a phone's second picture) carries its own EXIF
            break
        if pos + 4 > len(data):
            raise ValueError("broken JPEG")
        end = pos + 2 + struct.unpack(">H", data[pos + 2:pos + 4])[0]
        body = data[pos + 4:end]
        if marker == 0xE1 and body[:6] == b"Exif\0\0" and turn == 1:
            turn = rotation(body)
        private = 0xE0 <= marker <= 0xEF or marker == 0xFE
        if marker in (0xE0, 0xEE) or (marker == 0xE2 and body[:12] == b"ICC_PROFILE\0"):
            private = False
        if marker == 0xDA:  # the picture itself runs to the next real marker
            while True:
                end = data.find(b"\xff", end)
                if end < 0 or end + 1 >= len(data):
                    raise ValueError("cut off JPEG")
                if data[end + 1] == 0 or 0xD0 <= data[end + 1] <= 0xD7:
                    end += 2
                else:
                    break
        if not private:
            out.append(data[pos:end])
        pos = end
    exif = b""
    if turn != 1:
        body = b"Exif\0\0MM\0\x2a\0\0\0\x08" + struct.pack(">HHHIHHI", 1, 0x0112, 3, 1, turn, 0, 0)
        exif = b"\xff\xe1" + struct.pack(">H", len(body) + 2) + body
    return b"\xff\xd8" + exif + b"".join(out) + b"\xff\xd9"


def main(argv):
    if len(argv) == 3 and argv[0] == "--strip":
        try:
            with open(argv[1], "rb") as f:
                clean = strip(f.read())
        except (OSError, ValueError, struct.error) as err:
            print("could not clean %s: %s" % (argv[1], err), file=sys.stderr)
            return 1
        with open(argv[2], "wb") as f:
            f.write(clean)
        return 0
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
