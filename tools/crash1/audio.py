"""Crash 1 audio export: sound effects (ADIO), music (MIDI = SEQ + VAB) and instrument banks (INST).

Usage:
  python -I audio.py <level.NSF> list
  python -I audio.py <level.NSF> sfx <out dir> [rate]     every ADIO entry as a WAV (default 11025 Hz, see below)
  python -I audio.py <level.NSF> music <out dir>          per MIDI entry: .mid, raw .seq, .vh/.vb, one WAV per sample

Formats (see CRASH_RE_NOTES.md "Audio"):
  ADIO (type 12, in sound chunks = chunk type 3): one item of raw PS-ADPCM (16-byte blocks: shift | filter << 4,
       flags, 14 data bytes; the first block is silent). The play rate is set at play time through the SPU pitch
       (0x1000 = 44100 Hz by default; GOOL usually sets pitch 0x400 = 11025 Hz before playing), so 11025 is the
       usual rate.
  INST (type 14, in instrument chunks = chunk type 4): item 0 = u32 part number, u32 size; item 1 = that part of
       a VAB body (PS-ADPCM samples).
  MIDI (type 13, normal chunks): item 0 = u32 1, then EIDs: [0] itself, [1..] the INST parts (NULL = none);
       item 1 = VAB header ("pBAV"), item 2 = SEQ ("pQES", version, u16 ticks per beat, u24 tempo, u16 time
       signature, u32 event-data length, then SMF-style events). VB = the INST parts concatenated in order.
"""
import os
import struct
import sys
import wave

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nsf  # noqa: E402

FILTERS = [(0, 0), (60, 0), (115, -52), (98, -55), (122, -60)]


def load_audio(nsf_path):
    """Return {eid: (type, items)} for audio entries in normal, sound and instrument chunks."""
    out = {}
    for c in nsf.iter_chunks(nsf_path):
        magic, ctype = struct.unpack_from("<HH", c, 0)
        if magic != 0x1234 or ctype not in (0, 3, 4):
            continue
        n = struct.unpack_from("<I", c, 8)[0]
        if n > 400:
            continue
        offs = struct.unpack_from("<%dI" % (n + 1), c, 16)
        for i in range(n):
            e = c[offs[i]:offs[i + 1]]
            if len(e) < 16:
                continue
            em, eid, et, ni = struct.unpack_from("<IIII", e, 0)
            if em != 0x0100FFFF or et not in (12, 13, 14) or eid in out:
                continue
            io = struct.unpack_from("<%dI" % (ni + 1), e, 16)
            out[eid] = (et, [e[io[j]:io[j + 1]] for j in range(ni)])
    return out


def adpcm_decode(data, stop_at_end=True):
    """Decode PS-ADPCM to signed 16-bit samples."""
    pcm = []
    s1 = s2 = 0
    for o in range(0, len(data) - 15, 16):
        sf, flags = data[o], data[o + 1]
        shift, filt = sf & 0xF, min(sf >> 4, 4)
        f0, f1 = FILTERS[filt]
        for b in data[o + 2:o + 16]:
            for nib in (b & 0xF, b >> 4):
                v = (nib - 16 if nib >= 8 else nib) << 12
                v = (v >> shift) + ((s1 * f0 + s2 * f1 + 32) >> 6)
                v = max(-32768, min(32767, v))
                pcm.append(v)
                s2, s1 = s1, v
        if stop_at_end and flags & 1 and o > 0:   # end flag
            break
    return pcm


def write_wav(path, pcm, rate):
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(struct.pack("<%dh" % len(pcm), *pcm))


def seq_to_midi(seq):
    """Convert this game's SEQ (PsyQ SEQ + u32 length) to a format-0 standard MIDI file."""
    if seq[:4] != b"pQES":
        raise ValueError("not a SEQ")
    tpb = struct.unpack_from(">H", seq, 8)[0]
    tempo = seq[10:13]
    tsig = seq[13:15]
    length = struct.unpack_from(">I", seq, 15)[0]
    events = seq[19:19 + length]
    track = b"\x00\xff\x51\x03" + tempo + b"\x00\xff\x58\x04" + bytes([tsig[0], tsig[1], 24, 8]) + events
    if not track.endswith(b"\xff\x2f\x00"):
        track += b"\x00\xff\x2f\x00"
    return (b"MThd" + struct.pack(">IHHH", 6, 0, 1, tpb) + b"MTrk" + struct.pack(">I", len(track)) + track,
            {"ticks_per_beat": tpb, "bpm": round(60e6 / int.from_bytes(tempo, "big"), 1),
             "time_sig": "%d/%d" % (tsig[0], 1 << tsig[1])})


def vab_samples(vh, vb):
    """Split a VAB body into samples using the header's size table."""
    ps, ts, vs = struct.unpack_from("<HHH", vh, 0x12)
    table = 0x20 + 128 * 16 + ps * 16 * 32
    sizes = struct.unpack_from("<256H", vh, table)
    out, o = [], 0
    for i in range(1, vs + 1):
        n = sizes[i] * 8
        out.append(vb[o:o + n])
        o += n
    return {"programs": ps, "tones": ts, "samples": vs}, out


def main():
    path, cmd = sys.argv[1], sys.argv[2]
    ents = load_audio(path)
    if cmd == "list":
        for eid, (t, items) in sorted(ents.items(), key=lambda x: (x[1][0], nsf.ename(x[0]))):
            print("%s %s items=%s" % (nsf.TYPES[t], nsf.ename(eid), [len(i) for i in items]))
        return
    out = sys.argv[3]
    os.makedirs(out, exist_ok=True)
    if cmd == "sfx":
        rate = int(sys.argv[4]) if len(sys.argv) > 4 else 11025
        n = 0
        for eid, (t, items) in sorted(ents.items(), key=lambda x: nsf.ename(x[0])):
            if t == 12:
                write_wav(os.path.join(out, nsf.ename(eid) + ".wav"), adpcm_decode(items[0]), rate)
                n += 1
        print("wrote %d sound effects to %s at %d Hz" % (n, out, rate))
    elif cmd == "music":
        for eid, (t, items) in sorted(ents.items(), key=lambda x: nsf.ename(x[0])):
            if t != 13:
                continue
            name = nsf.ename(eid)
            refs = struct.unpack_from("<%dI" % ((len(items[0]) - 4) // 4), items[0], 4)
            parts = [ents[r][1] for r in refs[1:] if r in ents and ents[r][0] == 14]
            parts.sort(key=lambda it: struct.unpack_from("<I", it[0], 0)[0])
            vb = b"".join(p[1] for p in parts)
            vh = items[1]
            open(os.path.join(out, name + ".vh"), "wb").write(vh)
            open(os.path.join(out, name + ".vb"), "wb").write(vb)
            open(os.path.join(out, name + ".seq"), "wb").write(items[2])
            mid, info = seq_to_midi(items[2])
            open(os.path.join(out, name + ".mid"), "wb").write(mid)
            fsize = struct.unpack_from("<I", vh, 0xC)[0]
            hdr, samples = vab_samples(vh, vb)
            for i, s in enumerate(samples):
                write_wav(os.path.join(out, "%s_sample%02d.wav" % (name, i + 1)), adpcm_decode(s, False), 22050)
            print("%s: %s, VAB %s, size check %s (header %d = vh %d + vb %d), %d INST parts" % (
                name, info, hdr, "ok" if fsize == len(vh) + len(vb) else "MISMATCH", fsize, len(vh), len(vb),
                len(parts)))


if __name__ == "__main__":
    main()
